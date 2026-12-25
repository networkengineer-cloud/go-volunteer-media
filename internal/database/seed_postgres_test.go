package database

import (
	"slices"
	"testing"

	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func countRows(t *testing.T, db *gorm.DB, table string) (n int64) {
	t.Helper()
	require.NoError(t, db.Table(table).Count(&n).Error)
	return n
}

// A forced seed replaces a database in use, or leaves it exactly as it was.
func TestSeedData_PostgresForce(t *testing.T) {
	db := openOwnTestDatabase(t)
	require.NoError(t, RunMigrations(db))
	_, err := SeedData(db, false)
	require.NoError(t, err)

	// Data from every feature that refers to a user or an animal.
	var user models.User
	require.NoError(t, db.Where("username = ?", "alex").First(&user).Error)
	var animal models.Animal
	require.NoError(t, db.First(&animal).Error)
	for _, insert := range []string{
		"INSERT INTO shift_coverage_requests (group_id, requested_by_user_id, date, hour, status) VALUES (@g, @u, now(), 10, 'open')",
		"INSERT INTO shift_slots (group_id, user_id, day_of_week, hour) VALUES (@g, @u, 1, 10)",
		"INSERT INTO animal_videos (animal_id, user_id, video_url, thumbnail_url) VALUES (@a, @u, '/api/videos/x', '/api/images/x')",
		"INSERT INTO animal_bq_incidents (animal_id, start_date) VALUES (@a, now())",
		"INSERT INTO comment_histories (comment_id, content, edited_by) SELECT id, 'before', @u FROM animal_comments LIMIT 1",
	} {
		require.NoError(t, db.Exec(insert, map[string]any{"g": animal.GroupID, "u": user.ID, "a": animal.ID}).Error, insert)
	}

	t.Run("refused in production", func(t *testing.T) {
		t.Setenv("ENV", "production")
		_, err := SeedData(db, true)
		assert.ErrorContains(t, err, "production")
		assert.NoError(t, db.First(&models.Animal{}, animal.ID).Error)
	})

	t.Run("a failure changes nothing", func(t *testing.T) {
		require.NoError(t, db.Exec("CREATE TABLE unknown_feature (user_id bigint REFERENCES users(id))").Error)
		require.NoError(t, db.Exec("INSERT INTO unknown_feature VALUES (?)", user.ID).Error)
		_, err := SeedData(db, true)
		assert.ErrorContains(t, err, "failed to delete users")
		assert.NoError(t, db.First(&models.Animal{}, animal.ID).Error)
		assert.EqualValues(t, 1, countRows(t, db, "shift_coverage_requests"))
		require.NoError(t, db.Exec("DROP TABLE unknown_feature").Error)
	})

	t.Run("replaces everything", func(t *testing.T) {
		_, err := SeedData(db, true)
		require.NoError(t, err)
		assert.ErrorIs(t, db.First(&models.Animal{}, animal.ID).Error, gorm.ErrRecordNotFound)
		assert.EqualValues(t, 8, countRows(t, db, "users"))
		assert.Zero(t, countRows(t, db, "shift_coverage_requests"))
	})

	// A feature added later must be added to the list too.
	t.Run("the list is complete", func(t *testing.T) {
		var tables []string
		require.NoError(t, db.Raw(`SELECT DISTINCT conrelid::regclass::text FROM pg_constraint
			WHERE contype = 'f' AND confrelid IN ('users'::regclass, 'animals'::regclass, 'animal_comments'::regclass)`).Scan(&tables).Error)
		require.NotEmpty(t, tables)
		for _, table := range tables {
			i := slices.Index(forcedSeedDeletes, table)
			assert.GreaterOrEqual(t, i, 0, "%s refers to a table that a forced seed empties", table)
		}
	})
}
