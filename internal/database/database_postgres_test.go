package database

import (
	"fmt"
	"net"
	"os"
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
	db := openOwnTestDatabase(t)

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

// openOwnTestDatabase returns a new, empty database, dropped after the test,
// for tests that would disturb (or be disturbed by) others on the shared one.
func openOwnTestDatabase(t *testing.T) *gorm.DB {
	t.Helper()
	admin := openDatabaseTestPostgres(t)
	name := fmt.Sprintf("migration_test_%d_%d", os.Getpid(), time.Now().UnixNano())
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
	return db
}

type alteration struct{ Name, Statement string }

// recordAlterations returns a function that lists the ALTER TABLEs since.
func recordAlterations(t *testing.T, db *gorm.DB) func() []alteration {
	t.Helper()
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

	alterations := func() []alteration {
		var found []alteration
		require.NoError(t, db.Raw("SELECT name, statement FROM altered_tables").Scan(&found).Error)
		return found
	}

	// Prove that the trigger records an ALTER that changes nothing.
	require.NoError(t, db.Exec("ALTER TABLE users ADD COLUMN IF NOT EXISTS email text").Error)
	require.Len(t, alterations(), 1, "the event trigger must record ALTER TABLE")
	require.NoError(t, db.Exec("DELETE FROM altered_tables").Error)
	return alterations
}

// Migrations run on every start, while other replicas serve traffic. ALTER
// TABLE usually takes an exclusive lock, so one that repeats on each start can
// block every query on that table behind a long transaction. Re-running the
// migrations on an up-to-date database must therefore not alter any table.
func TestRunMigrations_SecondRunAltersNoTables(t *testing.T) {
	db := openOwnTestDatabase(t)
	require.NoError(t, RunMigrations(db), "first run")

	alterations := recordAlterations(t, db)
	require.NoError(t, RunMigrations(db), "second run")
	for _, a := range alterations() {
		t.Errorf("a repeat start altered %s, which locks it on every start: %s",
			a.Name, strings.Join(strings.Fields(a.Statement), " "))
	}
}

// A database from before tags belonged to a group can hold tags without one.
func TestRunMigrations_RepairsTagsWithoutGroup(t *testing.T) {
	db := openOwnTestDatabase(t)
	require.NoError(t, RunMigrations(db))

	for _, table := range []string{"animal_tags", "comment_tags"} {
		require.NoError(t, db.Exec("ALTER TABLE "+table+" ALTER COLUMN group_id DROP NOT NULL").Error)
	}
	require.NoError(t, db.Exec("INSERT INTO animal_tags (name, category) VALUES ('legacy', 'behavior')").Error)
	require.NoError(t, db.Exec("INSERT INTO comment_tags (name) VALUES ('legacy')").Error)

	require.NoError(t, RunMigrations(db))

	for _, table := range []string{"animal_tags", "comment_tags"} {
		var groupID uint
		require.NoError(t, db.Raw("SELECT coalesce(group_id, 0) FROM "+table+" WHERE name = 'legacy'").Scan(&groupID).Error)
		assert.NotZero(t, groupID, "%s: the tag must be given a group", table)

		var nullable string
		require.NoError(t, db.Raw(`
			SELECT is_nullable FROM information_schema.columns
			WHERE table_name = ? AND column_name = 'group_id'`, table).Scan(&nullable).Error)
		assert.Equal(t, "NO", nullable, "%s.group_id must be NOT NULL", table)
	}
}
