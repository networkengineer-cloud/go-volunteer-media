package database

import (
	"fmt"
	"os"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// openScratchPostgres returns a new, empty database, dropped after the test.
// These tests change the users table's columns, which would break other
// packages' tests running against the shared database.
func openScratchPostgres(t *testing.T) *gorm.DB {
	t.Helper()
	admin := openDatabaseTestPostgres(t)
	name := fmt.Sprintf("public_id_test_%d_%d", os.Getpid(), time.Now().UnixNano())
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

func assertPublicIDEnforced(t *testing.T, db *gorm.DB) {
	t.Helper()
	var column struct {
		IsNullable    string
		ColumnDefault string
		DataType      string
	}
	require.NoError(t, db.Raw(`
		SELECT is_nullable, column_default, data_type FROM information_schema.columns
		WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'public_id'
	`).Scan(&column).Error)
	assert.Equal(t, "uuid", column.DataType)
	assert.Equal(t, "NO", column.IsNullable)
	assert.Equal(t, "gen_random_uuid()", column.ColumnDefault)
}

func TestMigrateUserPublicIDs_Postgres(t *testing.T) {
	db := openScratchPostgres(t)
	require.NoError(t, RunMigrations(db), "fresh database")
	assertPublicIDEnforced(t, db)

	dropPublicID(t, db)
	checkPublicIDBackfill(t, db, RunMigrations)

	// checkPublicIDBackfill migrated twice; the second run must keep these.
	assertPublicIDEnforced(t, db)

	// The previous app version, still running during a deploy.
	id := insertLegacyUser(t, db, "from_old_version", time.Now(), nil)
	assert.NotEqual(t, uuid.Nil, publicIDs(t, db)[id])

	assert.Error(t, db.Exec("UPDATE users SET public_id = NULL WHERE id = ?", id).Error)
}

// dropPublicID returns the users table to how the previous version left it.
func dropPublicID(t *testing.T, db *gorm.DB) {
	t.Helper()
	require.NoError(t, db.Exec("ALTER TABLE users DROP COLUMN public_id").Error)
}

// holdUsersRead opens a transaction that has read users, like a backup or a
// long report. The returned function ends it.
func holdUsersRead(t *testing.T, db *gorm.DB) func() {
	t.Helper()
	tx := db.Begin()
	require.NoError(t, tx.Error)
	var count int64
	require.NoError(t, tx.Raw("SELECT count(*) FROM users").Scan(&count).Error)
	var once sync.Once
	release := func() { once.Do(func() { tx.Rollback() }) }
	t.Cleanup(release)
	return release
}

// A restart must not need a lock that waits for readers of users.
func TestRunMigrations_PostgresRestartDuringLongRead(t *testing.T) {
	db := openScratchPostgres(t)
	require.NoError(t, RunMigrations(db))
	release := holdUsersRead(t, db)

	// A new connection pool, as in a new process: nothing cached.
	restarted := openDatabaseTestPostgres(t)
	done := make(chan error, 1)
	go func() { done <- RunMigrations(restarted) }()
	select {
	case err := <-done:
		require.NoError(t, err)
	case <-time.After(20 * time.Second):
		release()
		<-done
		t.Fatal("a restart waited for a transaction that had read users")
	}
	assertPublicIDEnforced(t, db)
}

// The first upgrade does need the lock. It must wait without failing, and
// without holding up other queries on users for long.
func TestRunMigrations_PostgresUpgradeDuringLongRead(t *testing.T) {
	db := openScratchPostgres(t)
	require.NoError(t, RunMigrations(db))
	dropPublicID(t, db)
	insertLegacyUser(t, db, "existing", time.Now(), nil)
	release := holdUsersRead(t, db)

	upgrading := openDatabaseTestPostgres(t)
	done := make(chan error, 1)
	go func() { done <- RunMigrations(upgrading) }()

	// Longer than one attempt, so that the upgrade has to retry.
	var slowest time.Duration
	for end := time.Now().Add(2*publicIDLockTimeout + publicIDLockPause); time.Now().Before(end); time.Sleep(20 * time.Millisecond) {
		start := time.Now()
		var count int64
		require.NoError(t, db.Raw("SELECT count(*) FROM users").Scan(&count).Error)
		slowest = max(slowest, time.Since(start))
	}
	assert.Less(t, slowest, publicIDLockTimeout+2*time.Second, "other reads must not queue for long")
	assert.Greater(t, slowest, publicIDLockTimeout/4, "the upgrade never waited for the lock, so this tested nothing")
	select {
	case err := <-done:
		t.Fatalf("the upgrade ended while the lock was held: %v", err)
	default:
	}

	release()
	require.NoError(t, <-done)
	require.Len(t, publicIDs(t, db), 1)
	assertPublicIDEnforced(t, db)
}

// If the upgrade fails partway, the table must be as it was before, not left
// with a column that the previous version fills with NULL.
func TestMigrateUserPublicIDs_PostgresFailureLeavesNoColumn(t *testing.T) {
	db := openScratchPostgres(t)
	require.NoError(t, RunMigrations(db))
	dropPublicID(t, db)
	insertLegacyUser(t, db, "existing", time.Now(), nil)
	// Makes the backfill fail, after the column and default were added.
	require.NoError(t, db.Exec("CREATE FUNCTION refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$").Error)
	require.NoError(t, db.Exec("CREATE TRIGGER refuse BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION refuse()").Error)

	require.Error(t, RunMigrations(db))
	assert.False(t, db.Migrator().HasColumn("users", "public_id"))

	require.NoError(t, db.Exec("DROP TRIGGER refuse ON users").Error)
	require.NoError(t, RunMigrations(db))
	require.Len(t, publicIDs(t, db), 1)
	assertPublicIDEnforced(t, db)
}

// Several replicas do the first upgrade at the same time.
func TestRunMigrations_PostgresConcurrentReplicas(t *testing.T) {
	db := openScratchPostgres(t)
	require.NoError(t, RunMigrations(db))
	dropPublicID(t, db)
	for i := range 50 {
		insertLegacyUser(t, db, fmt.Sprintf("user%d", i), time.Now(), nil)
	}

	const replicas = 6
	errs := make([]error, replicas)
	results := make([]map[uint]uuid.UUID, replicas)
	var wg sync.WaitGroup
	for i := range replicas {
		replica := openDatabaseTestPostgres(t) // its own connections, as in production
		t.Cleanup(func() {
			if sqlDB, err := replica.DB(); err == nil {
				_ = sqlDB.Close()
			}
		})
		wg.Go(func() {
			if errs[i] = RunMigrations(replica); errs[i] != nil {
				return
			}
			// What this replica would serve as soon as it is up.
			var users []models.User
			errs[i] = replica.Find(&users).Error
			results[i] = map[uint]uuid.UUID{}
			for _, u := range users {
				if u.PublicID != nil {
					results[i][u.ID] = *u.PublicID
				}
			}
		})
	}
	wg.Wait()

	final := publicIDs(t, db)
	require.Len(t, final, 50)
	for i := range replicas {
		require.NoError(t, errs[i])
		assert.Equal(t, final, results[i], "ids must not change once a replica has served them")
	}
	assertPublicIDEnforced(t, db)
}
