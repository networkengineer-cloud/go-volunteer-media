package handlers

import (
	"context"
	"errors"
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/authz"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/email"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/embedding"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/groupme"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/logging"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/middleware"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"gorm.io/gorm"
)

type UpdateRequest struct {
	Title       string `json:"title" binding:"required,min=2,max=200"`
	Content     string `json:"content" binding:"required,min=10"`
	ImageURL    string `json:"image_url"`
	SendEmail   bool   `json:"send_email"`
	SendGroupMe bool   `json:"send_groupme"`
}

// GetUpdates returns all updates for a group
func GetUpdates(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		groupID := c.Param("id")

		// Check access
		if !callerCan(c, db, authz.ViewGroup, groupID) {
			c.JSON(http.StatusForbidden, gin.H{"error": "Access denied"})
			return
		}

		var updates []models.Update
		if err := db.Preload("User").Where("group_id = ?", groupID).Order("created_at DESC").Find(&updates).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to fetch updates"})
			return
		}

		c.JSON(http.StatusOK, updates)
	}
}

// GetUpdate returns one update of a group
func GetUpdate(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		groupID := c.Param("id")

		if !callerCan(c, db, authz.ViewGroup, groupID) {
			c.JSON(http.StatusForbidden, gin.H{"error": "Access denied"})
			return
		}
		updateID, err := strconv.ParseUint(c.Param("updateId"), 10, 32)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid update ID"})
			return
		}

		var update models.Update
		if err := db.Preload("User").Where("id = ? AND group_id = ?", uint(updateID), groupID).First(&update).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				c.JSON(http.StatusNotFound, gin.H{"error": "Update not found"})
			} else {
				respondInternalErrorUnlessCanceled(c, err, "Failed to fetch update")
			}
			return
		}

		c.JSON(http.StatusOK, update)
	}
}

// CreateUpdate creates a new update/post in a group
func CreateUpdate(db *gorm.DB, emailService *email.Service, groupMeService *groupme.Service, embedder embedding.Embedder) gin.HandlerFunc {
	return func(c *gin.Context) {
		// rawDB is captured before the shadow below so the detached goroutine
		// spawned by embedUpdateAsync gets the unscoped db, not one bound to
		// this request's context (which is canceled the instant this handler
		// returns). See the same pattern in animal_crud.go's
		// sendQuarantineNotificationEmail usage.
		rawDB := db
		db := middleware.GetDB(c, db)
		groupID := c.Param("id")

		// Check access
		if !callerCan(c, db, authz.PostContent, groupID) {
			c.JSON(http.StatusForbidden, gin.H{"error": "Access denied"})
			return
		}

		var req UpdateRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": formatValidationError(err)})
			return
		}

		if req.ImageURL != "" && !isUploadedImage(req.ImageURL) {
			c.JSON(http.StatusBadRequest, gin.H{"error": errImageNotUploaded})
			return
		}

		gid, err := strconv.ParseUint(groupID, 10, 32)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid group ID"})
			return
		}

		// Members may post, but only group admins may send it to everyone
		if (req.SendEmail || req.SendGroupMe) && !callerCan(c, db, authz.Announce, groupID) {
			req.SendEmail = false
			req.SendGroupMe = false
		}

		// The same without email: the announcement would say it was sent.
		if emailService == nil || !emailService.IsConfigured() {
			req.SendEmail = false
		}

		// Normalize SendGroupMe: silently disable if the group has no bot ID configured.
		// This prevents storing send_groupme=true on records where no message will be sent.
		if req.SendGroupMe {
			var grp models.Group
			if err := db.Select("groupme_enabled, groupme_bot_id").First(&grp, gid).Error; err == nil {
				if !grp.GroupMeEnabled || grp.GroupMeBotID == "" {
					req.SendGroupMe = false
				}
			}
		}

		userIDUint, ok := middleware.GetUserID(c)
		if !ok {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "User context not found"})
			return
		}
		update := models.Update{
			GroupID:     uint(gid),
			UserID:      userIDUint,
			Title:       req.Title,
			Content:     req.Content,
			ImageURL:    req.ImageURL,
			SendEmail:   req.SendEmail,
			SendGroupMe: req.SendGroupMe,
		}

		if err := db.Create(&update).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to create update"})
			return
		}

		embedUpdateAsync(rawDB, embedder, update)

		// Reload with user info
		if err := db.Preload("User").First(&update, update.ID).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to load update"})
			return
		}

		if req.SendEmail {
			go func() {
				bgCtx := context.Background()
				if err := sendGroupAnnouncementEmails(bgCtx, rawDB, emailService, uint(gid), update.Title, update.Content); err != nil {
					logging.WithContext(bgCtx).Error("Error sending group update emails", err)
				}
			}()
		}

		// Send to GroupMe if requested and service is available
		if req.SendGroupMe && groupMeService != nil {
			// Use background context for async GroupMe sending
			go func() {
				bgCtx := context.Background()
				if err := sendUpdateToGroupMe(bgCtx, rawDB, groupMeService, uint(gid), update.Title, update.Content); err != nil {
					logging.WithContext(bgCtx).Error("Error sending update to GroupMe", err)
				}
			}()
		}

		c.JSON(http.StatusCreated, update)
	}
}

// DeleteUpdate deletes a group update (group admin or site admin only)
func DeleteUpdate(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		groupID := c.Param("id")

		_, ok := middleware.GetUserID(c)
		if !ok {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "User context not found"})
			return
		}

		// Parse and validate path parameters before authorization
		updateID, err := strconv.ParseUint(c.Param("updateId"), 10, 32)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid update ID"})
			return
		}

		gid, err := strconv.ParseUint(groupID, 10, 32)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid group ID"})
			return
		}

		// Only group admins or site admins can delete updates
		if !callerCan(c, db, authz.ModerateContent, groupID) {
			c.JSON(http.StatusForbidden, gin.H{"error": "Only group admins can delete group announcements"})
			return
		}

		// Verify the update belongs to this group
		var update models.Update
		if err := db.Where("id = ? AND group_id = ?", uint(updateID), uint(gid)).First(&update).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				c.JSON(http.StatusNotFound, gin.H{"error": "Update not found"})
			} else {
				c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to fetch update"})
			}
			return
		}

		if err := db.Delete(&update).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to delete update"})
			return
		}

		c.JSON(http.StatusOK, gin.H{"message": "Group announcement deleted successfully"})
	}
}

// sendUpdateToGroupMe sends an update to a group's GroupMe chat
func sendUpdateToGroupMe(ctx context.Context, db *gorm.DB, groupMeService *groupme.Service, groupID uint, title, content string) error {
	logger := logging.WithContext(ctx)

	// Fetch the group
	var group models.Group
	if err := db.WithContext(ctx).First(&group, groupID).Error; err != nil {
		logger.Error("Failed to fetch group for GroupMe send", err)
		return err
	}

	// Check if GroupMe is enabled for this group
	if !group.GroupMeEnabled || group.GroupMeBotID == "" {
		logger.WithFields(map[string]interface{}{
			"group_id":   groupID,
			"group_name": group.Name,
		}).Info("GroupMe not enabled for group, skipping send")
		return nil
	}

	// Send the announcement
	if err := groupMeService.SendAnnouncement(ctx, group.GroupMeBotID, title, content); err != nil {
		logger.WithFields(map[string]interface{}{
			"group_id":   groupID,
			"group_name": group.Name,
		}).Error("Failed to send update to GroupMe", err)
		return err
	}

	logger.WithFields(map[string]interface{}{
		"group_id":   groupID,
		"group_name": group.Name,
	}).Info("Update sent to GroupMe successfully")
	return nil
}
