package database

import (
	"fmt"
	"net"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
	gormlogger "gorm.io/gorm/logger"
)

// Mirrors internal/handlers/search_postgres_test.go's gating pattern: skip
// entirely if no Postgres is reachable, so `go test ./...` stays green
// without a database.
func openDatabaseTestPostgres(t *testing.T) *gorm.DB {
	t.Helper()

	host := envOrDefault("DB_HOST", "localhost")
	port := envOrDefault("DB_PORT", "5432")

	conn, err := net.DialTimeout("tcp", net.JoinHostPort(host, port), 2*time.Second)
	if err != nil {
		t.Skipf("skipping: no Postgres reachable at %s:%s", host, port)
	}
	_ = conn.Close()

	user := envOrDefault("DB_USER", "postgres")
	password := envOrDefault("DB_PASSWORD", "postgres")
	dbname := envOrDefault("DB_NAME", "volunteer_media_test")
	sslmode := envOrDefault("DB_SSLMODE", "disable")

	dsn := "host=" + host + " port=" + port + " user=" + user + " password=" + password +
		" dbname=" + dbname + " sslmode=" + sslmode + " connect_timeout=5"

	db, err := gorm.Open(postgres.Open(dsn), &gorm.Config{
		Logger: gormlogger.Default.LogMode(gormlogger.Silent),
	})
	if err != nil {
		t.Skipf("skipping: could not connect to postgres database %q (%v)", dbname, err)
	}
	return db
}

func envOrDefault(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

func TestCreateCustomIndexes_CreatesEmbeddingColumnsAndIndexes(t *testing.T) {
	db := openDatabaseTestPostgres(t)

	if err := RunMigrations(db); err != nil {
		t.Fatalf("RunMigrations failed: %v", err)
	}

	var columnExists bool
	assert.NoError(t, db.Raw(`
		SELECT EXISTS (
			SELECT 1 FROM information_schema.columns
			WHERE table_name = 'animals' AND column_name = 'embedding'
		)
	`).Scan(&columnExists).Error)
	assert.True(t, columnExists, "animals.embedding column must exist after migration")

	var commentColumnExists bool
	assert.NoError(t, db.Raw(`
		SELECT EXISTS (
			SELECT 1 FROM information_schema.columns
			WHERE table_name = 'animal_comments' AND column_name = 'embedding'
		)
	`).Scan(&commentColumnExists).Error)
	assert.True(t, commentColumnExists, "animal_comments.embedding column must exist after migration")

	var animalsEmbeddingUpdatedAtExists bool
	assert.NoError(t, db.Raw(`
		SELECT EXISTS (
			SELECT 1 FROM information_schema.columns
			WHERE table_name = 'animals' AND column_name = 'embedding_updated_at'
		)
	`).Scan(&animalsEmbeddingUpdatedAtExists).Error)
	assert.True(t, animalsEmbeddingUpdatedAtExists, "animals.embedding_updated_at column must exist after migration")

	var commentEmbeddingUpdatedAtExists bool
	assert.NoError(t, db.Raw(`
		SELECT EXISTS (
			SELECT 1 FROM information_schema.columns
			WHERE table_name = 'animal_comments' AND column_name = 'embedding_updated_at'
		)
	`).Scan(&commentEmbeddingUpdatedAtExists).Error)
	assert.True(t, commentEmbeddingUpdatedAtExists, "animal_comments.embedding_updated_at column must exist after migration")

	var animalsIndexExists bool
	assert.NoError(t, db.Raw(`
		SELECT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'idx_animals_embedding')
	`).Scan(&animalsIndexExists).Error)
	assert.True(t, animalsIndexExists, "idx_animals_embedding HNSW index must exist")

	var commentsIndexExists bool
	assert.NoError(t, db.Raw(`
		SELECT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'idx_animal_comments_embedding')
	`).Scan(&commentsIndexExists).Error)
	assert.True(t, commentsIndexExists, "idx_animal_comments_embedding HNSW index must exist")

	var updatesSearchVectorExists bool
	assert.NoError(t, db.Raw(`
		SELECT EXISTS (
			SELECT 1 FROM information_schema.columns
			WHERE table_name = 'updates' AND column_name = 'search_vector'
		)
	`).Scan(&updatesSearchVectorExists).Error)
	assert.True(t, updatesSearchVectorExists, "updates.search_vector column must exist after migration")

	var updatesEmbeddingExists bool
	assert.NoError(t, db.Raw(`
		SELECT EXISTS (
			SELECT 1 FROM information_schema.columns
			WHERE table_name = 'updates' AND column_name = 'embedding'
		)
	`).Scan(&updatesEmbeddingExists).Error)
	assert.True(t, updatesEmbeddingExists, "updates.embedding column must exist after migration")

	var updatesEmbeddingIndexExists bool
	assert.NoError(t, db.Raw(`
		SELECT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'idx_updates_embedding')
	`).Scan(&updatesEmbeddingIndexExists).Error)
	assert.True(t, updatesEmbeddingIndexExists, "idx_updates_embedding HNSW index must exist")
}

// Migrations run on every start, while other replicas serve traffic. ALTER
// TABLE usually takes an exclusive lock, so one that repeats on each start can
// block every query on that table behind a long transaction. Re-running the
// migrations on an up-to-date database must therefore not alter any table.
func TestRunMigrations_SecondRunAltersNoTables(t *testing.T) {
	// Statements that already ran on every start when this test was added.
	// Don't add to this list: check whether the change is needed first.
	known := map[string][]string{
		// AutoMigrate drops NOT NULL, fixAndEnforceGroupIDConstraints puts it back.
		"public.animal_tags": {
			`ALTER TABLE "animal_tags" ALTER COLUMN "group_id" DROP NOT NULL`,
			`ALTER TABLE animal_tags ALTER COLUMN group_id SET NOT NULL`,
		},
		"public.comment_tags": {
			`ALTER TABLE "comment_tags" ALTER COLUMN "group_id" DROP NOT NULL`,
			`ALTER TABLE comment_tags ALTER COLUMN group_id SET NOT NULL`,
		},
	}

	// A database of its own: the event trigger below would otherwise record
	// what other packages' tests do to the shared one.
	admin := openDatabaseTestPostgres(t)
	name := fmt.Sprintf("repeat_migration_test_%d_%d", os.Getpid(), time.Now().UnixNano())
	require.NoError(t, admin.Exec("CREATE DATABASE "+name).Error)
	t.Setenv("DB_NAME", name)
	db := openDatabaseTestPostgres(t)
	t.Cleanup(func() {
		if sqlDB, err := db.DB(); err == nil {
			_ = sqlDB.Close()
		}
		assert.NoError(t, admin.Exec("DROP DATABASE "+name+" WITH (FORCE)").Error)
		if sqlDB, err := admin.DB(); err == nil {
			_ = sqlDB.Close()
		}
	})

	require.NoError(t, RunMigrations(db), "first run")

	// Postgres itself reports each ALTER TABLE, whether it came from GORM, raw
	// SQL or a DO block, and even if it changed nothing (it still locks).
	require.NoError(t, db.Exec("CREATE TABLE altered_tables (name text, statement text)").Error)
	require.NoError(t, db.Exec(`
		CREATE FUNCTION record_altered_table() RETURNS event_trigger LANGUAGE plpgsql AS $$
		BEGIN
			INSERT INTO altered_tables
			SELECT object_identity, current_query() FROM pg_event_trigger_ddl_commands();
		END $$`).Error)
	require.NoError(t, db.Exec(`
		CREATE EVENT TRIGGER record_altered_table ON ddl_command_end
		WHEN TAG IN ('ALTER TABLE') EXECUTE FUNCTION record_altered_table()`).Error)

	require.NoError(t, RunMigrations(db), "second run")

	var altered []struct{ Name, Statement string }
	require.NoError(t, db.Raw("SELECT name, statement FROM altered_tables").Scan(&altered).Error)
	// The known statements double as proof that the trigger records anything.
	// Once they are fixed, replace this with a deliberate ALTER TABLE.
	require.NotEmpty(t, altered, "the event trigger recorded nothing")
	for _, a := range altered {
		statement := strings.Join(strings.Fields(a.Statement), " ")
		if !slices.Contains(known[a.Name], statement) {
			t.Errorf("a repeat start altered %s, which locks it on every start: %s", a.Name, statement)
		}
	}
}
