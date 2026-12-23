package database

import (
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	gormlogger "gorm.io/gorm/logger"
)

// insertLegacyUser inserts a user the way an app version that doesn't know
// about public_id does.
func insertLegacyUser(t *testing.T, db *gorm.DB, username string, updatedAt time.Time, deletedAt *time.Time) uint {
	t.Helper()
	require.NoError(t, db.Exec(
		"INSERT INTO users (username, email, password, created_at, updated_at, deleted_at) VALUES (?, ?, 'x', ?, ?, ?)",
		username, username+"@example.com", updatedAt, updatedAt, deletedAt).Error)
	var id uint
	require.NoError(t, db.Raw("SELECT id FROM users WHERE username = ?", username).Scan(&id).Error)
	return id
}

func publicIDs(t *testing.T, db *gorm.DB) map[uint]uuid.UUID {
	t.Helper()
	var users []models.User
	require.NoError(t, db.Unscoped().Find(&users).Error)
	ids := map[uint]uuid.UUID{}
	unique := map[uuid.UUID]bool{}
	for _, u := range users {
		require.NotNil(t, u.PublicID, "user %s has no public_id", u.Username)
		require.NotEqual(t, uuid.Nil, *u.PublicID)
		ids[u.ID] = *u.PublicID
		unique[*u.PublicID] = true
	}
	require.Len(t, unique, len(users), "public_ids must be unique")
	return ids
}

// checkPublicIDBackfill upgrades a database whose users predate public_id.
// Shared by the SQLite and Postgres tests.
func checkPublicIDBackfill(t *testing.T, db *gorm.DB, migrate func(*gorm.DB) error) {
	t.Helper()
	old := time.Date(2024, 3, 1, 12, 0, 0, 0, time.UTC)
	active := insertLegacyUser(t, db, "active", old, nil)
	insertLegacyUser(t, db, "second", old, nil)
	deleted := insertLegacyUser(t, db, "deleted", old, &old)

	// One user already has an id, as after an interrupted run.
	kept := uuid.New()
	require.NoError(t, db.Exec("ALTER TABLE users ADD COLUMN public_id uuid").Error)
	require.NoError(t, db.Exec("UPDATE users SET public_id = ? WHERE id = ?", kept, active).Error)

	// Enough users for a second, partly filled batch.
	require.NoError(t, db.Exec(`
		WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
		INSERT INTO users (username, email, password, created_at, updated_at)
		SELECT 'bulk' || i, 'bulk' || i || '@example.com', 'x', ?, ? FROM n
	`, publicIDBackfillBatch, old, old).Error)

	require.NoError(t, migrate(db))
	first := publicIDs(t, db)
	require.Len(t, first, publicIDBackfillBatch+3)
	assert.Equal(t, kept, first[active], "an existing id must be kept")

	var users []models.User
	require.NoError(t, db.Unscoped().Find(&users).Error)
	for _, u := range users {
		assert.True(t, u.UpdatedAt.Equal(old), "updated_at of %s changed to %s", u.Username, u.UpdatedAt)
	}

	require.NoError(t, migrate(db), "second run")
	assert.Equal(t, first, publicIDs(t, db), "a second run must not change ids")

	// Restoring a soft-deleted user, as RestoreUser does.
	require.NoError(t, db.Unscoped().Model(&models.User{}).Where("id = ?", deleted).Update("deleted_at", nil).Error)
	var restored models.User
	require.NoError(t, db.First(&restored, deleted).Error)
	require.NotNil(t, restored.PublicID)
	assert.Equal(t, first[deleted], *restored.PublicID)

	// The unique index rejects a duplicate.
	dup := first[active]
	assert.Error(t, db.Create(&models.User{Username: "dup", Email: "dup@example.com", Password: "x", PublicID: &dup}).Error)
}

func TestMigrateUserPublicIDs_SQLite(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{Logger: gormlogger.Default.LogMode(gormlogger.Silent)})
	require.NoError(t, err)
	sqlDB, err := db.DB()
	require.NoError(t, err)
	sqlDB.SetMaxOpenConns(1) // each connection has its own in-memory database
	t.Cleanup(func() { _ = sqlDB.Close() })

	migrate := func(db *gorm.DB) error {
		if err := db.AutoMigrate(&models.User{}); err != nil {
			return err
		}
		return migrateUserPublicIDs(db)
	}
	require.NoError(t, db.AutoMigrate(&models.User{}))
	require.NoError(t, db.Migrator().DropColumn(&models.User{}, "public_id"))
	checkPublicIDBackfill(t, db, migrate)
}

func TestMigrateUserPublicIDs_ReportsErrors(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{Logger: gormlogger.Default.LogMode(gormlogger.Silent)})
	require.NoError(t, err)
	assert.Error(t, migrateUserPublicIDs(db), "no users table")
}
