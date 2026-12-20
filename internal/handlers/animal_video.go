package handlers

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/middleware"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/storage"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/upload"
	"gorm.io/gorm"
)

type mediaResponse struct {
	Images []models.AnimalImage `json:"images"`
	Videos []models.AnimalVideo `json:"videos"`
}

// GetAnimalMedia returns all images and videos for an animal.
// GET /api/groups/:id/animals/:animalId/media
func GetAnimalMedia(db *gorm.DB) gin.HandlerFunc {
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
		isAdmin, _ := c.Get("is_admin")

		if !checkGroupAccess(db, userIDUint, isAdmin, groupID) {
			c.JSON(http.StatusForbidden, gin.H{"error": "Access denied"})
			return
		}

		var animal models.Animal
		if err := db.Where("id = ? AND group_id = ?", animalID, groupID).First(&animal).Error; err != nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "Animal not found"})
			return
		}

		var images []models.AnimalImage
		if err := db.Preload("User").
			Select("id, created_at, updated_at, animal_id, user_id, image_url, caption, is_profile_picture, width, height, file_size").
			Where("animal_id = ?", animalID).
			Order("is_profile_picture DESC, created_at DESC").
			Find(&images).Error; err != nil {
			logger.Error("Failed to fetch animal images", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to fetch media"})
			return
		}

		var videos []models.AnimalVideo
		if err := db.Preload("User").
			Where("animal_id = ?", animalID).
			Order("created_at DESC").
			Find(&videos).Error; err != nil {
			logger.Error("Failed to fetch animal videos", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to fetch media"})
			return
		}

		c.JSON(http.StatusOK, mediaResponse{Images: images, Videos: videos})
	}
}

// UploadAnimalVideo handles video uploads to the animal gallery.
// Azure Blob Storage is required — videos are never stored in PostgreSQL.
// POST /api/groups/:id/animals/:animalId/videos
func UploadAnimalVideo(db *gorm.DB, storageProvider storage.Provider) gin.HandlerFunc {
	return func(c *gin.Context) {
		ctx := c.Request.Context()
		db := middleware.GetDB(c, db)
		logger := middleware.GetLogger(c)
		groupID := c.Param("id")
		animalID := c.Param("animalId")
		userIDUint, ok := middleware.GetUserID(c)
		if !ok {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "User context not found"})
			return
		}
		isAdmin, _ := c.Get("is_admin")

		if !checkGroupAccess(db, userIDUint, isAdmin, groupID) {
			c.JSON(http.StatusForbidden, gin.H{"error": "Access denied"})
			return
		}

		if storageProvider.Name() != storage.ProviderAzure {
			c.JSON(http.StatusServiceUnavailable, gin.H{"error": "Video upload is not available right now. Please contact support."})
			return
		}

		var animal models.Animal
		if err := db.Where("id = ? AND group_id = ?", animalID, groupID).First(&animal).Error; err != nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "Animal not found"})
			return
		}

		caption := c.PostForm("caption")
		if len(caption) > 500 {
			c.JSON(http.StatusBadRequest, gin.H{"error": "caption must be 500 characters or fewer"})
			return
		}

		durationSeconds, _ := strconv.Atoi(c.PostForm("duration_seconds"))
		if durationSeconds < 0 || durationSeconds > 3600 {
			c.JSON(http.StatusBadRequest, gin.H{"error": "duration must be between 0 and 3600 seconds"})
			return
		}

		videoFile, err := c.FormFile("video")
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "No video file uploaded"})
			return
		}
		if err := upload.ValidateVideoUpload(videoFile, upload.MaxVideoSize); err != nil {
			if errors.Is(err, upload.ErrFileTooLarge) {
				c.JSON(http.StatusRequestEntityTooLarge, gin.H{"error": "This video is too large. Please use a clip under 200MB."})
			} else {
				c.JSON(http.StatusUnsupportedMediaType, gin.H{"error": "Only MP4 and MOV videos are supported."})
			}
			return
		}

		thumbnailFile, err := c.FormFile("thumbnail")
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "No thumbnail file uploaded"})
			return
		}
		if err := upload.ValidateImageUpload(thumbnailFile, upload.MaxImageSize); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid thumbnail image"})
			return
		}

		videoSrc, err := videoFile.Open()
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to process video"})
			return
		}
		defer func() { _ = videoSrc.Close() }()
		videoData, err := io.ReadAll(videoSrc)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to process video"})
			return
		}

		thumbSrc, err := thumbnailFile.Open()
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to process thumbnail"})
			return
		}
		defer func() { _ = thumbSrc.Close() }()
		thumbData, err := io.ReadAll(thumbSrc)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to process thumbnail"})
			return
		}

		videoExt := strings.ToLower(filepath.Ext(videoFile.Filename))
		mimeTypes, ok := upload.AllowedVideoTypes[videoExt]
		if !ok || len(mimeTypes) == 0 {
			c.JSON(http.StatusUnsupportedMediaType, gin.H{"error": "Only MP4 and MOV videos are supported."})
			return
		}
		videoMimeType := mimeTypes[0]

		// Upload thumbnail and video blobs concurrently — they are independent.
		// The thumbnail is client-supplied and is not verified to be a frame from
		// the uploaded video. This is intentional for the volunteer portal use-case.
		type thumbResult struct {
			url, blobID, ext string
			err              error
		}
		type videoResult struct {
			blobID, ext string
			err         error
		}
		thumbCh := make(chan thumbResult, 1)
		videoCh := make(chan videoResult, 1)

		go func() {
			url, id, ext, err := storageProvider.UploadImage(ctx, thumbData, "image/jpeg", map[string]string{"caption": caption})
			thumbCh <- thumbResult{url, id, ext, err}
		}()
		go func() {
			// UploadImage is intentionally reused for video blobs; the provider stores
			// any content type without image-specific processing.
			_, id, ext, err := storageProvider.UploadImage(ctx, videoData, videoMimeType, map[string]string{"caption": caption})
			videoCh <- videoResult{id, ext, err}
		}()

		thumbRes := <-thumbCh
		videoRes := <-videoCh

		if thumbRes.err != nil && videoRes.err != nil {
			logger.Error("Failed to upload thumbnail", thumbRes.err)
			logger.Error("Failed to upload video", videoRes.err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Upload failed. Please try again."})
			return
		}
		if thumbRes.err != nil {
			logger.Error("Failed to upload thumbnail, cleaning up video", thumbRes.err)
			if delErr := storageProvider.DeleteImage(ctx, videoRes.blobID+videoRes.ext); delErr != nil {
				logger.Error("Failed to clean up video blob after thumbnail upload failure", delErr)
			}
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Upload failed. Please try again."})
			return
		}
		if videoRes.err != nil {
			logger.Error("Failed to upload video, cleaning up thumbnail", videoRes.err)
			if delErr := storageProvider.DeleteImage(ctx, thumbRes.blobID+thumbRes.ext); delErr != nil {
				logger.Error("Failed to clean up thumbnail after video upload failure", delErr)
			}
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Upload failed. Please try again."})
			return
		}

		thumbURL := thumbRes.url
		thumbBlobID := thumbRes.blobID
		thumbExt := thumbRes.ext
		videoBlobID := videoRes.blobID
		videoBlobExt := videoRes.ext
		videoURL := fmt.Sprintf("/api/videos/%s", videoBlobID)

		animalVideo := models.AnimalVideo{
			AnimalID:        animal.ID,
			UserID:          userIDUint,
			VideoURL:        videoURL,
			ThumbnailURL:    thumbURL,
			MimeType:        videoMimeType,
			Caption:         caption,
			DurationSeconds: durationSeconds,
			FileSize:        videoFile.Size,
			BlobIdentifier:  videoBlobID + videoBlobExt,
			ThumbnailBlobID: thumbBlobID + thumbExt,
		}

		if err := db.Create(&animalVideo).Error; err != nil {
			logger.Error("Failed to save video to database", err)
			if delErr := storageProvider.DeleteImage(ctx, videoBlobID+videoBlobExt); delErr != nil {
				logger.Error("Failed to clean up video blob after DB failure", delErr)
			}
			if delErr := storageProvider.DeleteImage(ctx, thumbBlobID+thumbExt); delErr != nil {
				logger.Error("Failed to clean up thumbnail blob after DB failure", delErr)
			}
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to save video"})
			return
		}

		if err := db.Preload("User").First(&animalVideo, animalVideo.ID).Error; err != nil {
			logger.Error("Failed to preload user for video response", err)
		}

		logger.WithFields(map[string]interface{}{
			"video_id":  animalVideo.ID,
			"animal_id": animalID,
			"size":      videoFile.Size,
		}).Info("Video uploaded and stored")

		c.JSON(http.StatusCreated, animalVideo)
	}
}

// DeleteAnimalVideo deletes a video and its Azure blobs. Only the uploader or a site admin may delete.
// DELETE /api/groups/:id/animals/:animalId/videos/:videoId
func DeleteAnimalVideo(db *gorm.DB, storageProvider storage.Provider) gin.HandlerFunc {
	return func(c *gin.Context) {
		ctx := c.Request.Context()
		db := middleware.GetDB(c, db)
		logger := middleware.GetLogger(c)
		groupID := c.Param("id")
		animalID := c.Param("animalId")
		videoID := c.Param("videoId")
		userIDUint, ok := middleware.GetUserID(c)
		if !ok {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "User context not found"})
			return
		}
		isAdmin, _ := c.Get("is_admin")

		if !checkGroupAccess(db, userIDUint, isAdmin, groupID) {
			c.JSON(http.StatusForbidden, gin.H{"error": "Access denied"})
			return
		}

		var animal models.Animal
		if err := db.Where("id = ? AND group_id = ?", animalID, groupID).First(&animal).Error; err != nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "Animal not found"})
			return
		}

		var video models.AnimalVideo
		if err := db.Where("id = ? AND animal_id = ?", videoID, animal.ID).First(&video).Error; err != nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "Video not found"})
			return
		}

		isAdminBool, _ := isAdmin.(bool)
		if video.UserID != userIDUint && !isAdminBool {
			c.JSON(http.StatusForbidden, gin.H{"error": "You can only delete your own videos"})
			return
		}

		// Hard-delete: blobs are permanently removed below, so a soft-delete
		// row would point to missing blobs if ever recovered.
		if err := db.Unscoped().Delete(&video).Error; err != nil {
			logger.Error("Failed to delete video from database", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to delete video"})
			return
		}

		if video.BlobIdentifier != "" {
			if err := storageProvider.DeleteImage(ctx, video.BlobIdentifier); err != nil {
				logger.WithFields(map[string]interface{}{"error": err.Error(), "blob": video.BlobIdentifier}).
					Warn("Failed to delete video blob")
			}
		}

		if video.ThumbnailBlobID != "" {
			if err := storageProvider.DeleteImage(ctx, video.ThumbnailBlobID); err != nil {
				logger.WithFields(map[string]interface{}{"error": err.Error(), "blob": video.ThumbnailBlobID}).
					Warn("Failed to delete thumbnail blob")
			}
		}

		c.JSON(http.StatusOK, gin.H{"message": "Video deleted successfully"})
	}
}
