package handlers

import (
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/middleware"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/storage"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/upload"
	"gorm.io/gorm"
)

// UploadAnimalImage handles secure animal image uploads with optimization
// Images are stored in the database for persistence across container restarts
func UploadAnimalImage(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		logger := middleware.GetLogger(c)

		// Get animal ID from URL parameter
		animalIDStr := c.Param("animalId")
		animalID, err := strconv.ParseUint(animalIDStr, 10, 32)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid animal ID"})
			return
		}

		// Get user ID from context
		userID, ok := middleware.GetUserID(c)
		if !ok {
			c.JSON(http.StatusUnauthorized, gin.H{"error": "User not authenticated"})
			return
		}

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
		imageData := processed.data

		// Generate unique image identifier
		imageUUID := uuid.New().String()
		imageURL := fmt.Sprintf("/api/images/%s", imageUUID)

		// Create image record in database
		animalIDUint := uint(animalID)
		animalImage := models.AnimalImage{
			AnimalID:  &animalIDUint,
			UserID:    userID,
			ImageURL:  imageURL,
			ImageData: imageData,
			MimeType:  "image/jpeg",
			Width:     processed.width,
			Height:    processed.height,
			FileSize:  int64(len(imageData)),
			CreatedAt: time.Now(),
			UpdatedAt: time.Now(),
		}

		if err := db.Create(&animalImage).Error; err != nil {
			logger.Error("Failed to save image to database", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to save image"})
			return
		}

		logger.WithFields(map[string]interface{}{
			"image_id":  animalImage.ID,
			"animal_id": animalID,
			"url":       imageURL,
			"size":      len(imageData),
		}).Info("Image uploaded and stored in database")

		c.JSON(http.StatusOK, gin.H{
			"url":      imageURL,
			"image_id": animalImage.ID,
			"width":    processed.width,
			"height":   processed.height,
		})
	}
}

// ServeImage serves an image using the configured storage provider
func ServeImage(db *gorm.DB, storageProvider storage.Provider) gin.HandlerFunc {
	return func(c *gin.Context) {
		ctx := c.Request.Context()
		db := middleware.GetDB(c, db)
		imageUUID := c.Param("uuid")
		imageURL := fmt.Sprintf("/api/images/%s", imageUUID)

		// First, get the image metadata from database
		var animalImage models.AnimalImage
		if err := db.Where("image_url = ?", imageURL).First(&animalImage).Error; err != nil {
			if !errors.Is(err, gorm.ErrRecordNotFound) {
				respondInternalErrorUnlessCanceled(c, err, "Failed to retrieve image")
				return
			}
			// Backward compat: videos uploaded before the /api/videos/ route existed have
			// VideoURL stored as /api/images/{uuid}. Fall through to serve them as video.
			var animalVideo models.AnimalVideo
			if err2 := db.Where("video_url = ?", imageURL).First(&animalVideo).Error; err2 == nil {
				serveVideoBlob(c, storageProvider, animalVideo.BlobIdentifier, animalVideo.MimeType)
				return
			}
			// Thumbnail blobs are stored under images/animals/ in Azure but have no
			// AnimalImage row — look them up via the video's ThumbnailBlobID.
			var thumbVideo models.AnimalVideo
			thumbErr := db.Where("thumbnail_url = ?", imageURL).First(&thumbVideo).Error
			if thumbErr != nil && !errors.Is(thumbErr, gorm.ErrRecordNotFound) {
				respondInternalErrorUnlessCanceled(c, thumbErr, "Failed to retrieve thumbnail")
				return
			}
			if thumbErr == nil {
				if thumbVideo.ThumbnailBlobID == "" {
					c.JSON(http.StatusNotFound, gin.H{"error": "Thumbnail blob not available"})
					return
				}
				blob, err := storageProvider.OpenImage(ctx, thumbVideo.ThumbnailBlobID)
				if err != nil {
					respondBlobFetchError(c, err, "Thumbnail not found in storage", "Failed to retrieve thumbnail")
					return
				}
				serveBlob(c, blob, "image/jpeg")
				return
			}
			c.JSON(http.StatusNotFound, gin.H{"error": "Image not found"})
			return
		}

		// Check which storage provider was used for this image
		if animalImage.StorageProvider == "azure" && animalImage.BlobIdentifier != "" {
			// Retrieve from Azure Blob Storage
			blob, err := storageProvider.OpenImage(ctx, animalImage.BlobIdentifier)
			if err != nil {
				respondBlobFetchError(c, err, "Image not found in storage", "Failed to retrieve image")
				return
			}
			serveBlob(c, blob, animalImage.MimeType)
		} else {
			// Legacy: retrieve from PostgreSQL database
			if len(animalImage.ImageData) == 0 {
				c.JSON(http.StatusNotFound, gin.H{"error": "Image data not available"})
				return
			}

			// Set caching headers (images don't change)
			c.Header("Cache-Control", "public, max-age=31536000") // 1 year
			c.Header("Content-Type", animalImage.MimeType)
			c.Header("Content-Length", strconv.Itoa(len(animalImage.ImageData)))
			c.Data(http.StatusOK, animalImage.MimeType, animalImage.ImageData)
		}
	}
}

// ServeVideo serves a video blob through the backend proxy.
// GET /api/videos/:uuid
func ServeVideo(db *gorm.DB, storageProvider storage.Provider) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		videoUUID := c.Param("uuid")
		videoURL := fmt.Sprintf("/api/videos/%s", videoUUID)

		var animalVideo models.AnimalVideo
		if err := db.Where("video_url = ?", videoURL).First(&animalVideo).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				c.JSON(http.StatusNotFound, gin.H{"error": "Video not found"})
			} else {
				respondInternalErrorUnlessCanceled(c, err, "Failed to retrieve video")
			}
			return
		}

		serveVideoBlob(c, storageProvider, animalVideo.BlobIdentifier, animalVideo.MimeType)
	}
}

func serveVideoBlob(c *gin.Context, storageProvider storage.Provider, blobIdentifier, mimeType string) {
	// Video blobs are stored under images/animals/ in Azure, like images. The
	// content type on the blob is correct (video/mp4 etc.).
	blob, err := storageProvider.OpenImage(c.Request.Context(), blobIdentifier)
	if err != nil {
		respondBlobFetchError(c, err, "Video not found in storage", "Failed to retrieve video")
		return
	}
	serveBlob(c, blob, mimeType)
}

// serveBlob streams a blob to the client and closes it. These routes are
// public and a video can be 200 MB, so it is never held in memory whole. A
// player may ask for part of one, to seek or to carry on after a dropped
// connection.
func serveBlob(c *gin.Context, blob *storage.Blob, fallbackType string) {
	defer func() { _ = blob.Close() }()
	contentType := blob.ContentType
	if contentType == "" {
		contentType = fallbackType
	}
	if strings.Contains(c.GetHeader("Range"), ",") {
		// Each part of a multi-part range would be a request to storage of
		// its own. No player sends one; answer with the whole file.
		c.Request.Header.Del("Range")
	}
	c.Header("Cache-Control", "public, max-age=31536000") // 1 year: blobs don't change
	c.Header("Content-Type", contentType)
	http.ServeContent(c.Writer, c.Request, "", time.Time{}, blob)
}

// UploadAnimalImageSimple handles simple image upload without animal context
// Used for profile picture uploads before animal is fully created
func UploadAnimalImageSimple(db *gorm.DB, storageProvider storage.Provider) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		logger := middleware.GetLogger(c)

		// Get user ID from context
		userIDVal, exists := c.Get("user_id")
		if !exists {
			logger.Error("User ID not found in context", nil)
			c.JSON(http.StatusUnauthorized, gin.H{"error": "User not authenticated"})
			return
		}

		userID, ok := userIDVal.(uint)
		if !ok {
			logger.Error("User ID is not a uint", nil)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Invalid user session"})
			return
		}

		uploadUnlinkedImage(c, db, storageProvider, userID)
	}
}

// uploadUnlinkedImage stores the request's "image" for userID and answers with its
// URL. The image belongs to no animal, so whatever goes on to use it needs an
// exception in maintenance.CleanupOrphanedImages. The caller checks access first.
func uploadUnlinkedImage(c *gin.Context, db *gorm.DB, storageProvider storage.Provider, userID uint) {
	logger := middleware.GetLogger(c)

	uploadKey, ok := uploadKeyOf(c)
	if !ok {
		return
	}
	answer := func(image models.AnimalImage) { c.JSON(http.StatusOK, gin.H{"url": image.ImageURL}) }
	if answerRepeatedUpload(c, db, userID, nil, uploadKey, answer) {
		return
	}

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

	record := storeImage(c, storageProvider, processed, "")
	record.UserID = userID
	record.UploadKey = uploadKey
	if err := db.Create(&record).Error; err != nil {
		discardStoredImage(c, db, storageProvider, record)
		if answerRepeatedUpload(c, db, userID, nil, uploadKey, answer) {
			return
		}
		logger.Error("Failed to save image to database", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to save image"})
		return
	}

	logger.WithFields(map[string]interface{}{
		"image_id":         record.ID,
		"url":              record.ImageURL,
		"size":             record.FileSize,
		"storage_provider": record.StorageProvider,
	}).Info("Image uploaded and stored (unlinked)")

	c.JSON(http.StatusOK, gin.H{"url": record.ImageURL})
}

// maxUploadKey is how long the app's own name for an upload can be.
const maxUploadKey = 100

// uploadKeyOf reads the optional upload_key of a request. It answers the request
// and returns false if that isn't a usable one.
func uploadKeyOf(c *gin.Context) (*string, bool) {
	key := c.PostForm("upload_key")
	if key == "" {
		return nil, true
	}
	notPrintable := func(r rune) bool { return r <= ' ' || r > '~' }
	if len(key) > maxUploadKey || strings.ContainsFunc(key, notPrintable) {
		c.JSON(http.StatusBadRequest, gin.H{"error": fmt.Sprintf("upload_key can have at most %d letters, digits and signs", maxUploadKey)})
		return nil, false
	}
	return &key, true
}

// answerRepeatedUpload answers the request, and returns true, if userID has
// uploaded an image with this key before: an app whose connection dropped before
// it got the answer sends an image again. animalID is nil for one of no animal.
func answerRepeatedUpload(c *gin.Context, db *gorm.DB, userID uint, animalID *uint, key *string, answer func(models.AnimalImage)) bool {
	if key == nil {
		return false
	}
	var images []models.AnimalImage
	if err := AnimalImagesQuery(db).Where("user_id = ? AND upload_key = ?", userID, *key).Limit(1).Find(&images).Error; err != nil || len(images) == 0 {
		return false // then it is a new one, or saving it fails too
	}
	earlier := images[0]
	if (animalID == nil) != (earlier.AnimalID == nil) || (animalID != nil && *animalID != *earlier.AnimalID) {
		c.JSON(http.StatusConflict, gin.H{"error": "This upload_key was used for another upload"})
		return true
	}
	answer(earlier)
	return true
}

// discardStoredImage removes what storeImage stored for a record that couldn't be
// saved. Not if it is there after all, because only the database's answer got
// lost, or if that can't be told.
func discardStoredImage(c *gin.Context, db *gorm.DB, storageProvider storage.Provider, record models.AnimalImage) {
	if record.StorageProvider != storage.ProviderAzure || record.BlobIdentifier == "" {
		return
	}
	var saved int64
	if err := db.Unscoped().Model(&models.AnimalImage{}).Where("image_url = ?", record.ImageURL).Count(&saved).Error; err != nil || saved > 0 {
		return
	}
	if err := storageProvider.DeleteImage(c.Request.Context(), record.BlobIdentifier); err != nil {
		middleware.GetLogger(c).WithFields(map[string]interface{}{"error": err.Error()}).Warn("Failed to delete an image that wasn't saved from storage")
	}
}

// storeImage gives an image to the storage provider and returns the record that
// ServeImage needs to find it, for the caller to complete and save. The record
// holds the image itself when the provider failed or keeps nothing (postgres).
func storeImage(c *gin.Context, storageProvider storage.Provider, processed *processedImage, caption string) models.AnimalImage {
	record := models.AnimalImage{
		MimeType: "image/jpeg",
		Caption:  caption,
		Width:    processed.width,
		Height:   processed.height,
		FileSize: int64(len(processed.data)),
	}
	metadata := map[string]string{
		"width":  strconv.Itoa(processed.width),
		"height": strconv.Itoa(processed.height),
	}
	if caption != "" {
		metadata["caption"] = caption
	}

	url, blobUUID, blobExt, err := storageProvider.UploadImage(c.Request.Context(), processed.data, record.MimeType, metadata)
	if err != nil {
		middleware.GetLogger(c).WithFields(map[string]interface{}{
			"error": err.Error(),
		}).Warn("Failed to upload to storage provider, falling back to PostgreSQL")
		record.ImageURL = uploadedImagePath + uuid.New().String()
		record.StorageProvider = storage.ProviderPostgres
		record.ImageData = processed.data
		return record
	}

	record.ImageURL = url
	record.StorageProvider = storageProvider.Name()
	record.BlobIdentifier = blobUUID + blobExt
	record.BlobExtension = blobExt
	if record.StorageProvider == storage.ProviderPostgres {
		record.ImageData = processed.data
	}
	return record
}

// uploadedImagePath is where ServeImage serves uploaded images, before their UUID.
const uploadedImagePath = "/api/images/"

// errImageNotUploaded tells the caller that isUploadedImage refused their image.
const errImageNotUploaded = "Please upload the image instead of linking to it"

// isUploadedImage reports whether url is an image uploaded to this site. One from
// anywhere else would tell that site who opened the page.
func isUploadedImage(url string) bool {
	id, ok := strings.CutPrefix(url, uploadedImagePath)
	return ok && uuid.Validate(id) == nil
}
