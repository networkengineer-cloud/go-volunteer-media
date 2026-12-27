package maintenance

import (
	"testing"
	"time"

	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
)

func TestCleanupOrphanedImages(t *testing.T) {
	db, err := gorm.Open(sqlite.Open("file::memory:"), &gorm.Config{})
	require.NoError(t, err)
	sqlDB, err := db.DB()
	require.NoError(t, err)
	sqlDB.SetMaxOpenConns(1) // each connection has a database of its own
	t.Cleanup(func() { _ = sqlDB.Close() })
	require.NoError(t, db.AutoMigrate(&models.AnimalImage{}, &models.Update{}, &models.AnimalComment{}, &models.Group{}, &models.Protocol{}, &models.SiteSetting{}))

	animalID := uint(1)
	old := time.Now().AddDate(0, 0, -30)
	for _, image := range []models.AnimalImage{
		{ImageURL: "animal", AnimalID: &animalID, CreatedAt: old},
		{ImageURL: "announcement", CreatedAt: old},
		{ImageURL: "deleted announcement", CreatedAt: old},
		{ImageURL: "hero", CreatedAt: old},
		{ImageURL: "note", CreatedAt: old},
		{ImageURL: "group card", CreatedAt: old},
		{ImageURL: "group banner", CreatedAt: old},
		{ImageURL: "protocol", CreatedAt: old},
		{ImageURL: "note, second", CreatedAt: old},
		{ImageURL: "deleted note, second", CreatedAt: old},
		{ImageURL: "unused", CreatedAt: old},
		{ImageURL: "unused, new", CreatedAt: time.Now()},
	} {
		require.NoError(t, db.Create(&image).Error)
	}
	require.NoError(t, db.Create(&models.Update{Title: "a", ImageURL: "announcement"}).Error)
	require.NoError(t, db.Create(&models.SiteSetting{Key: "hero_image_url", Value: "hero"}).Error)
	require.NoError(t, db.Create(&models.AnimalComment{Content: "n", ImageURL: "note"}).Error)
	require.NoError(t, db.Create(&models.AnimalComment{ImageURL: "note", ImageURLs: models.ImageList{"note", "note, second"}}).Error)
	gone := models.AnimalComment{ImageURL: "note", ImageURLs: models.ImageList{"note", "deleted note, second"}}
	require.NoError(t, db.Create(&gone).Error)
	require.NoError(t, db.Delete(&gone).Error)
	require.NoError(t, db.Create(&models.Group{Name: "g", ImageURL: "group card", HeroImageURL: "group banner"}).Error)
	require.NoError(t, db.Create(&models.Protocol{Title: "p", ImageURL: "protocol"}).Error)
	deleted := models.Update{Title: "b", ImageURL: "deleted announcement"}
	require.NoError(t, db.Create(&deleted).Error)
	require.NoError(t, db.Delete(&deleted).Error)

	count, err := CleanupOrphanedImages(db, 7)
	require.NoError(t, err)
	assert.Equal(t, int64(3), count)

	var left []string
	require.NoError(t, db.Model(&models.AnimalImage{}).Order("id").Pluck("image_url", &left).Error)
	assert.Equal(t, []string{"animal", "announcement", "hero", "note", "group card", "group banner", "protocol", "note, second", "unused, new"}, left)
}
