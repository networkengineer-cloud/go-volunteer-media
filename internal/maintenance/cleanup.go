package maintenance

import (
	"fmt"
	"time"

	"github.com/networkengineer-cloud/go-volunteer-media/internal/logging"
	"gorm.io/gorm"
)

// validTables is a whitelist of tables that can be cleaned up
var validTables = map[string]bool{
	"animal_comments":     true,
	"animal_images":       true,
	"animal_tags":         true,
	"animals":             true,
	"announcements":       true,
	"comment_tags":        true,
	"groups":              true,
	"protocols":           true,
	"updates":             true,
	"users":               true,
	"animal_name_history": true,
}

// orphanedImages picks the images uploaded before a date that belong to no animal,
// apart from those of an announcement, a note, a group or a protocol, and the site's hero image
func orphanedImages(db *gorm.DB) string {
	// A note's later images are in a JSON list, which the databases read differently.
	listed := "SELECT jsonb_array_elements_text(image_urls) FROM animal_comments"
	if db.Name() == "sqlite" {
		listed = "SELECT json_each.value FROM animal_comments, json_each(animal_comments.image_urls)"
	}
	return `
		WHERE animal_id IS NULL
		  AND created_at < ?
		  AND NOT EXISTS (
		    SELECT 1 FROM updates
		    WHERE updates.image_url = animal_images.image_url AND updates.deleted_at IS NULL
		  )
		  AND NOT EXISTS (
		    SELECT 1 FROM animal_comments
		    WHERE animal_comments.image_url = animal_images.image_url AND animal_comments.deleted_at IS NULL
		  )
		  AND NOT EXISTS (
		    SELECT 1 FROM groups
		    WHERE animal_images.image_url IN (groups.image_url, groups.hero_image_url) AND groups.deleted_at IS NULL
		  )
		  AND NOT EXISTS (
		    SELECT 1 FROM protocols
		    WHERE protocols.image_url = animal_images.image_url AND protocols.deleted_at IS NULL
		  )
		  AND NOT EXISTS (
		    SELECT 1 FROM site_settings
		    WHERE site_settings.key = 'hero_image_url' AND site_settings.value = animal_images.image_url
		  )
		  AND image_url NOT IN (` + listed + ` WHERE image_urls IS NOT NULL AND animal_comments.deleted_at IS NULL)
	`
}

// CleanupOrphanedImages deletes orphaned animal images that are older than the specified number of days
// Orphaned images are those with animal_id IS NULL (uploaded but never linked to an animal),
// apart from those that orphanedImages lists as used elsewhere
func CleanupOrphanedImages(db *gorm.DB, olderThanDays int) (int64, error) {
	if olderThanDays < 1 {
		olderThanDays = 7 // Default to 7 days if invalid value provided
	}

	cutoffDate := time.Now().AddDate(0, 0, -olderThanDays)

	logging.WithFields(map[string]interface{}{
		"cutoff_date":     cutoffDate,
		"older_than_days": olderThanDays,
	}).Info("Starting orphaned image cleanup")

	// First, count how many images will be deleted for logging
	var count int64
	countResult := db.Raw(`
		SELECT COUNT(*) FROM animal_images `+orphanedImages(db), cutoffDate).Scan(&count)

	if countResult.Error != nil {
		logging.WithField("error", countResult.Error.Error()).Warn("Failed to count orphaned images")
		return 0, countResult.Error
	}

	if count == 0 {
		logging.Info("No orphaned images found to clean up")
		return 0, nil
	}

	logging.WithField("count", count).Info("Found orphaned images to delete")

	// Delete orphaned images older than the cutoff date
	// Note: This performs a soft delete (sets deleted_at) due to GORM's default behavior
	result := db.Exec(`
		DELETE FROM animal_images `+orphanedImages(db), cutoffDate)

	if result.Error != nil {
		logging.WithField("error", result.Error.Error()).Warn("Failed to delete orphaned images")
		return 0, result.Error
	}

	logging.WithFields(map[string]interface{}{
		"deleted_count": result.RowsAffected,
		"cutoff_date":   cutoffDate,
	}).Info("Successfully cleaned up orphaned images")

	return result.RowsAffected, nil
}

// CleanupOldSoftDeletedRecords permanently deletes soft-deleted records older than the specified number of days
// This helps reduce database size by removing old soft-deleted records that are no longer needed
func CleanupOldSoftDeletedRecords(db *gorm.DB, tableName string, olderThanDays int) (int64, error) {
	// Validate table name against whitelist to prevent SQL injection
	if !validTables[tableName] {
		return 0, fmt.Errorf("invalid table name: %s (not in whitelist)", tableName)
	}

	if olderThanDays < 30 {
		olderThanDays = 30 // Default to 30 days minimum to avoid accidental data loss
	}

	cutoffDate := time.Now().AddDate(0, 0, -olderThanDays)

	logging.WithFields(map[string]interface{}{
		"table":           tableName,
		"cutoff_date":     cutoffDate,
		"older_than_days": olderThanDays,
	}).Info("Starting soft-deleted records cleanup")

	// Count soft-deleted records
	var count int64
	countQuery := `SELECT COUNT(*) FROM ` + tableName + ` WHERE deleted_at IS NOT NULL AND deleted_at < ?`
	countResult := db.Raw(countQuery, cutoffDate).Scan(&count)

	if countResult.Error != nil {
		logging.WithField("error", countResult.Error.Error()).Warn("Failed to count soft-deleted records")
		return 0, countResult.Error
	}

	if count == 0 {
		logging.WithField("table", tableName).Info("No old soft-deleted records found to clean up")
		return 0, nil
	}

	logging.WithFields(map[string]interface{}{
		"table": tableName,
		"count": count,
	}).Info("Found soft-deleted records to permanently delete")

	// Permanently delete soft-deleted records
	deleteQuery := `DELETE FROM ` + tableName + ` WHERE deleted_at IS NOT NULL AND deleted_at < ?`
	result := db.Exec(deleteQuery, cutoffDate)

	if result.Error != nil {
		logging.WithField("error", result.Error.Error()).Warn("Failed to permanently delete soft-deleted records")
		return 0, result.Error
	}

	logging.WithFields(map[string]interface{}{
		"table":         tableName,
		"deleted_count": result.RowsAffected,
		"cutoff_date":   cutoffDate,
	}).Info("Successfully cleaned up soft-deleted records")

	return result.RowsAffected, nil
}
