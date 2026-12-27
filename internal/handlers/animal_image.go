package handlers

import (
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/authz"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/middleware"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/storage"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/upload"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// GetAnimalImages returns all images for an animal (authenticated users)
// GET /api/groups/:id/animals/:animalId/images
func GetAnimalImages(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		logger := middleware.GetLogger(c)
		groupID := c.Param("id")
		animalID := c.Param("animalId")
		_, ok := middleware.GetUserID(c)
		if !ok {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "User context not found"})
			return
		}

		// Check group access
		if !callerCan(c, db, authz.ViewGroup, groupID) {
			c.JSON(http.StatusForbidden, gin.H{"error": "Access denied"})
			return
		}

		// Verify animal exists and belongs to group
		var animal models.Animal
		if err := db.Where("id = ? AND group_id = ?", animalID, groupID).First(&animal).Error; err != nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "Animal not found"})
			return
		}

		// Get all images for this animal (exclude the binary data for listing)
		var images []models.AnimalImage
		if err := AnimalImagesQuery(db).
			Where("animal_id = ?", animalID).
			Order("is_profile_picture DESC, created_at DESC").
			Find(&images).Error; err != nil {
			logger.Error("Failed to fetch animal images", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to fetch images"})
			return
		}

		c.JSON(http.StatusOK, images)
	}
}

// UploadAnimalImageToGallery handles image uploads to animal gallery (authenticated users)
// POST /api/groups/:id/animals/:animalId/images
// Images are stored using the configured storage provider
func UploadAnimalImageToGallery(db *gorm.DB, storageProvider storage.Provider) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		logger := middleware.GetLogger(c)
		groupID := c.Param("id")
		animalID := c.Param("animalId")
		userIDUint, ok := middleware.GetUserID(c)
		if !ok {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "User context not found"})
			return
		}

		// Check group access
		if !callerCan(c, db, authz.PostContent, groupID) {
			c.JSON(http.StatusForbidden, gin.H{"error": "Access denied"})
			return
		}

		// Verify animal exists and belongs to group
		var animal models.Animal
		if err := db.Where("id = ? AND group_id = ?", animalID, groupID).First(&animal).Error; err != nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "Animal not found"})
			return
		}

		uploadKey, ok := uploadKeyOf(c)
		if !ok {
			return
		}
		answer := func(image models.AnimalImage) { c.JSON(http.StatusOK, image) }
		if answerRepeatedUpload(c, db, userIDUint, &animal.ID, uploadKey, answer) {
			return
		}

		// Get uploaded file
		file, err := c.FormFile("image")
		if err != nil {
			logger.Error("Failed to get form file", err)
			c.JSON(http.StatusBadRequest, gin.H{"error": "No file uploaded"})
			return
		}

		// Validate file upload (size, type, content)
		if err := upload.ValidateImageUpload(file, upload.MaxImageSize); err != nil {
			logger.Error("File validation failed", err)
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid file: " + err.Error()})
			return
		}

		// Open the uploaded file
		src, err := file.Open()
		if err != nil {
			logger.Error("Failed to open uploaded file", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to process file"})
			return
		}
		defer func() { _ = src.Close() }()

		processed, err := processImage(c.Request.Context(), src)
		if err != nil {
			respondImageError(c, err)
			return
		}

		// Create database record
		animalImage := storeImage(c, storageProvider, processed, c.PostForm("caption"))
		animalImage.AnimalID = &animal.ID
		animalImage.UserID = userIDUint
		animalImage.UploadKey = uploadKey

		if err := db.Create(&animalImage).Error; err != nil {
			discardStoredImage(c, db, storageProvider, animalImage)
			if answerRepeatedUpload(c, db, userIDUint, &animal.ID, uploadKey, answer) {
				return
			}
			logger.Error("Failed to save image to database", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to save image"})
			return
		}

		// Preload user for response
		db.Preload("User").First(&animalImage, animalImage.ID)

		logger.WithFields(map[string]interface{}{
			"image_id":         animalImage.ID,
			"animal_id":        animalID,
			"url":              animalImage.ImageURL,
			"size":             animalImage.FileSize,
			"storage_provider": animalImage.StorageProvider,
		}).Info("Image uploaded and stored")

		c.JSON(http.StatusOK, animalImage)
	}
}

// DeleteAnimalImage deletes an image (admin or owner only)
// DELETE /api/groups/:id/animals/:animalId/images/:imageId
func DeleteAnimalImage(db *gorm.DB, storageProvider storage.Provider) gin.HandlerFunc {
	return func(c *gin.Context) {
		ctx := c.Request.Context()
		db := middleware.GetDB(c, db)
		logger := middleware.GetLogger(c)
		groupID := c.Param("id")
		animalID := c.Param("animalId")
		imageID := c.Param("imageId")
		userIDUint, ok := middleware.GetUserID(c)
		if !ok {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "User context not found"})
			return
		}

		// Check group access
		if !callerCan(c, db, authz.PostContent, groupID) {
			c.JSON(http.StatusForbidden, gin.H{"error": "Access denied"})
			return
		}

		// Get the image
		var animalImage models.AnimalImage
		if err := db.Where("id = ? AND animal_id = ?", imageID, animalID).First(&animalImage).Error; err != nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "Image not found"})
			return
		}

		// Check if user owns the image or is admin
		if animalImage.UserID != userIDUint && !callerCan(c, db, authz.ModerateMedia, groupID) {
			c.JSON(http.StatusForbidden, gin.H{"error": "You can only delete your own images"})
			return
		}

		// Don't allow deleting profile picture without warning
		if animalImage.IsProfilePicture {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Cannot delete profile picture. Please set a different profile picture first."})
			return
		}

		// Delete from storage provider if using Azure
		if animalImage.StorageProvider == "azure" && animalImage.BlobIdentifier != "" {
			if err := storageProvider.DeleteImage(ctx, animalImage.BlobIdentifier); err != nil {
				logger.WithFields(map[string]interface{}{
					"error":           err.Error(),
					"blob_identifier": animalImage.BlobIdentifier,
				}).Warn("Failed to delete image from storage provider, continuing with database deletion")
			}
		}

		// Delete from database (soft delete), and from the notes that show it
		err := db.Transaction(func(tx *gorm.DB) error {
			if err := tx.Delete(&animalImage).Error; err != nil {
				return err
			}
			return removeImageFromNotes(tx, *animalImage.AnimalID, animalImage.ImageURL)
		})
		if err != nil {
			logger.Error("Failed to delete image record", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to delete image"})
			return
		}

		logger.WithFields(map[string]interface{}{
			"image_id":         imageID,
			"animal_id":        animalID,
			"user_id":          userIDUint,
			"storage_provider": animalImage.StorageProvider,
		}).Info("Image deleted successfully")

		c.JSON(http.StatusOK, gin.H{"message": "Image deleted successfully"})
	}
}

// SetAnimalProfilePicture sets an image as the animal's profile picture (admin only)
// Admin-only endpoint (legacy, kept for admin workflows that manage animals across groups)
// PUT /api/admin/animals/:animalId/images/:imageId/set-profile
func SetAnimalProfilePicture(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		logger := middleware.GetLogger(c)
		animalID := c.Param("animalId")
		imageID := c.Param("imageId")

		// Get the image
		var animalImage models.AnimalImage
		if err := db.Where("id = ? AND animal_id = ?", imageID, animalID).First(&animalImage).Error; err != nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "Image not found"})
			return
		}

		// Start transaction
		tx := db.Begin()
		defer func() {
			if r := recover(); r != nil {
				tx.Rollback()
			}
		}()

		if err := lockProfileImages(tx, animalImage); err != nil {
			tx.Rollback()
			logger.Error("Failed to lock the profile pictures", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to update profile picture"})
			return
		}

		// Unset any existing profile picture for this animal
		if err := tx.Model(&models.AnimalImage{}).
			Where("animal_id = ? AND is_profile_picture = ?", animalID, true).
			Update("is_profile_picture", false).Error; err != nil {
			tx.Rollback()
			logger.Error("Failed to unset existing profile picture", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to update profile picture"})
			return
		}

		// Set the new profile picture
		if err := tx.Model(&animalImage).Update("is_profile_picture", true).Error; err != nil {
			tx.Rollback()
			logger.Error("Failed to set new profile picture", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to update profile picture"})
			return
		}

		// Update the animal's image_url
		if err := tx.Model(&models.Animal{}).
			Where("id = ?", animalID).
			Update("image_url", animalImage.ImageURL).Error; err != nil {
			tx.Rollback()
			logger.Error("Failed to update animal image_url", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to update animal profile picture"})
			return
		}

		// Commit transaction
		if err := tx.Commit().Error; err != nil {
			logger.Error("Failed to commit transaction", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to update profile picture"})
			return
		}

		logger.WithFields(map[string]interface{}{
			"image_id":  imageID,
			"animal_id": animalID,
		}).Info("Profile picture updated successfully")

		// Reload with user data
		db.Preload("User").First(&animalImage, animalImage.ID)

		c.JSON(http.StatusOK, gin.H{
			"message": "Profile picture updated successfully",
			"image":   animalImage,
		})
	}
}

// lockProfileImages locks an animal's profile picture and the one that is to
// replace it. By id, as saving a note locks its images (see deletedImages), or
// the two could wait for each other.
func lockProfileImages(tx *gorm.DB, next models.AnimalImage) error {
	var ids []uint
	return tx.Model(&models.AnimalImage{}).Clauses(clause.Locking{Strength: "NO KEY UPDATE"}).
		Where("animal_id = ? AND (is_profile_picture = ? OR id = ?)", next.AnimalID, true, next.ID).
		Order("id").Pluck("id", &ids).Error
}

// SetAnimalProfilePictureGroupScoped sets an image as the animal's profile picture (group member access)
// Group member endpoint - any member can set profile pictures for animals in their groups (recommended for group workflows)
// PUT /api/groups/:groupId/animals/:animalId/images/:imageId/set-profile
func SetAnimalProfilePictureGroupScoped(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		logger := middleware.GetLogger(c)
		groupID := c.Param("id")
		animalID := c.Param("animalId")
		imageID := c.Param("imageId")

		// Get user context
		userID, _ := c.Get("user_id")

		// Check if user is a member of this group
		if !callerCan(c, db, authz.PostContent, groupID) {
			c.JSON(http.StatusForbidden, gin.H{"error": "Access denied"})
			return
		}

		// Verify the animal belongs to this group
		var animal models.Animal
		if err := db.Where("id = ? AND group_id = ?", animalID, groupID).First(&animal).Error; err != nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "Animal not found in this group"})
			return
		}

		// Get the image and verify it belongs to this animal (enforced by WHERE clause)
		var animalImage models.AnimalImage
		if err := db.Where("id = ? AND animal_id = ?", imageID, animalID).First(&animalImage).Error; err != nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "Image not found"})
			return
		}

		// Start transaction
		tx := db.Begin()
		if err := tx.Error; err != nil {
			logger.Error("Failed to start transaction", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to start transaction"})
			return
		}
		defer func() {
			if r := recover(); r != nil {
				tx.Rollback()
				logger.WithField("panic", r).Warn("Panic recovered during profile picture update")
			}
		}()

		if err := lockProfileImages(tx, animalImage); err != nil {
			tx.Rollback()
			logger.Error("Failed to lock the profile pictures", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to update profile picture"})
			return
		}

		// Unset any existing profile picture for this animal
		if err := tx.Model(&models.AnimalImage{}).
			Where("animal_id = ? AND is_profile_picture = ?", animalID, true).
			Update("is_profile_picture", false).Error; err != nil {
			tx.Rollback()
			logger.Error("Failed to unset existing profile picture", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to update profile picture"})
			return
		}

		// Set the new profile picture
		if err := tx.Model(&animalImage).Update("is_profile_picture", true).Error; err != nil {
			tx.Rollback()
			logger.Error("Failed to set new profile picture", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to update profile picture"})
			return
		}

		// Update the animal's image_url
		if err := tx.Model(&models.Animal{}).
			Where("id = ?", animalID).
			Update("image_url", animalImage.ImageURL).Error; err != nil {
			tx.Rollback()
			logger.Error("Failed to update animal image_url", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to update animal profile picture"})
			return
		}

		// Commit transaction
		if err := tx.Commit().Error; err != nil {
			logger.Error("Failed to commit transaction", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to update profile picture"})
			return
		}

		logger.WithFields(map[string]interface{}{
			"image_id":  imageID,
			"animal_id": animalID,
			"group_id":  groupID,
			"user_id":   userID,
		}).Info("Profile picture updated successfully")

		// Reload with user data
		db.Preload("User").First(&animalImage, animalImage.ID)

		c.JSON(http.StatusOK, gin.H{
			"message": "Profile picture updated successfully",
			"image":   animalImage,
		})
	}
}

// GetDeletedImages returns all soft-deleted images for admin monitoring (admin only)
func GetDeletedImages(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		logger := middleware.GetLogger(c)
		groupID := c.Param("id")

		// Check for group admin or site admin access
		if !callerCan(c, db, authz.ModerateContent, groupID) {
			c.JSON(http.StatusForbidden, gin.H{"error": "Admin access required"})
			return
		}

		// Get all soft-deleted images for this group (exclude binary data)
		var images []models.AnimalImage
		if err := db.Unscoped().
			Select("animal_images.id, animal_images.created_at, animal_images.updated_at, animal_images.deleted_at, animal_images.animal_id, animal_images.user_id, animal_images.image_url, animal_images.caption, animal_images.is_profile_picture, animal_images.width, animal_images.height, animal_images.file_size").
			Preload("User").
			Preload("Animal").
			Joins("JOIN animals ON animals.id = animal_images.animal_id").
			Where("animals.group_id = ? AND animal_images.deleted_at IS NOT NULL", groupID).
			Order("animal_images.deleted_at DESC").
			Find(&images).Error; err != nil {
			logger.Error("Failed to retrieve deleted images", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to retrieve deleted images"})
			return
		}

		logger.WithFields(map[string]interface{}{
			"group_id": groupID,
			"count":    len(images),
		}).Info("Retrieved deleted images for admin")

		c.JSON(http.StatusOK, gin.H{"data": images})
	}
}
