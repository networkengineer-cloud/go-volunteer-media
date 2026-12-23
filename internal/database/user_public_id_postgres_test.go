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

	require.NoError(t, db.Exec("ALTER TABLE users DROP COLUMN public_id").Error)
	checkPublicIDBackfill(t, db, RunMigrations)

	// checkPublicIDBackfill migrated twice, and AutoMigrate drops the default
	// and NOT NULL each time, so this checks that they were put back.
	assertPublicIDEnforced(t, db)

	// The previous app version, still running during a deploy.
	id := insertLegacyUser(t, db, "from_old_version", time.Now(), nil)
	assert.NotEqual(t, uuid.Nil, publicIDs(t, db)[id])

	assert.Error(t, db.Exec("UPDATE users SET public_id = NULL WHERE id = ?", id).Error)
}

func TestMigrateUserPublicIDs_PostgresConcurrentReplicas(t *testing.T) {
	db := openScratchPostgres(t)
	require.NoError(t, RunMigrations(db))
	require.NoError(t, db.Exec("ALTER TABLE users DROP COLUMN public_id").Error)
	for i := range 50 {
		insertLegacyUser(t, db, fmt.Sprintf("user%d", i), time.Now(), nil)
	}
	require.NoError(t, db.AutoMigrate(&models.User{}))

	const replicas = 4
	errs := make([]error, replicas)
	results := make([]map[uint]uuid.UUID, replicas)
	var wg sync.WaitGroup
	for i := range replicas {
		wg.Go(func() {
			if errs[i] = migrateUserPublicIDs(db); errs[i] != nil {
				return
			}
			// What this replica would serve as soon as it is up.
			var users []models.User
			errs[i] = db.Find(&users).Error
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
