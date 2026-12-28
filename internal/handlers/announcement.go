package handlers

import (
	"context"
	"fmt"
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/authz"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/email"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/groupme"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/logging"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/middleware"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"gorm.io/gorm"
)

type AnnouncementRequest struct {
	Title       string `json:"title" binding:"required,min=2,max=200"`
	Content     string `json:"content" binding:"required,min=10"`
	SendEmail   bool   `json:"send_email"`
	SendGroupMe bool   `json:"send_groupme"`
}

// GetAnnouncements returns the latest announcements to the whole site and to
// the groups the caller belongs to
func GetAnnouncements(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)

		subject, ok := authz.SubjectFromContext(c)
		if !ok {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "User context not found"})
			return
		}
		scope, err := authz.GroupsWhere(c.Request.Context(), db, subject, authz.ViewGroup)
		if err != nil {
			middleware.GetLogger(c).Error("Failed to resolve the caller's groups", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to fetch announcements"})
			return
		}

		query := db.Preload("User")
		if !scope.All {
			// An empty list matches no group, leaving the site-wide ones
			query = query.Where("group_id IS NULL OR group_id IN ?", scope.GroupIDs)
		}
		var announcements []models.Announcement
		if err := query.Order("created_at DESC").Limit(10).Find(&announcements).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to fetch announcements"})
			return
		}

		c.JSON(http.StatusOK, announcements)
	}
}

// CreateAnnouncement creates a new announcement and optionally sends emails and GroupMe messages (admin only)
func CreateAnnouncement(db *gorm.DB, emailService *email.Service, groupMeService *groupme.Service) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		userIDUint, ok := middleware.GetUserID(c)
		if !ok {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "User context not found"})
			return
		}

		var req AnnouncementRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": formatValidationError(err)})
			return
		}

		// Without email the announcement would say it was sent.
		if req.SendEmail && (emailService == nil || !emailService.IsConfigured()) {
			if !req.SendGroupMe {
				c.JSON(http.StatusBadRequest, gin.H{"error": "Email isn't set up on this site, so nobody would get it"})
				return
			}
			req.SendEmail = false
		}

		announcement := models.Announcement{
			UserID:      userIDUint,
			Title:       req.Title,
			Content:     req.Content,
			SendEmail:   req.SendEmail,
			SendGroupMe: req.SendGroupMe,
		}

		if err := db.Create(&announcement).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to create announcement"})
			return
		}

		// Load the user information for the response
		if err := db.Preload("User").First(&announcement, announcement.ID).Error; err != nil {
			logger := middleware.GetLogger(c)
			logger.Error("Failed to load announcement user", err)
		}

		// Send emails if requested and email service is configured
		if req.SendEmail {
			// Use background context for async email sending
			go func() {
				bgCtx := context.Background()
				if err := sendAnnouncementEmails(bgCtx, db, emailService, announcement.Title, announcement.Content); err != nil {
					logging.WithContext(bgCtx).Error("Error sending announcement emails", err)
				}
			}()
		}

		// Send GroupMe messages if requested
		if req.SendGroupMe && groupMeService != nil {
			// Use background context for async GroupMe sending
			go func() {
				bgCtx := context.Background()
				if err := sendAnnouncementToGroupMe(bgCtx, db, groupMeService, announcement.Title, announcement.Content); err != nil {
					logging.WithContext(bgCtx).Error("Error sending announcement to GroupMe", err)
				}
			}()
		}

		c.JSON(http.StatusCreated, announcement)
	}
}

// DeleteAnnouncement deletes an announcement (admin only)
func DeleteAnnouncement(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		announcementID, err := strconv.ParseUint(c.Param("id"), 10, 32)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid announcement ID"})
			return
		}

		if err := db.Delete(&models.Announcement{}, uint(announcementID)).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to delete announcement"})
			return
		}

		c.JSON(http.StatusOK, gin.H{"message": "Announcement deleted successfully"})
	}
}

// sendAnnouncementEmails sends announcement emails to all users who have opted in
func sendAnnouncementEmails(ctx context.Context, db *gorm.DB, emailService *email.Service, title, content string) error {
	logger := logging.WithContext(ctx)

	var users []models.User
	if err := db.WithContext(ctx).Where("email_notifications_enabled = ?", true).Find(&users).Error; err != nil {
		logger.Error("Failed to fetch users for email notifications", err)
		return err
	}

	logger.WithField("user_count", len(users)).Info("Sending announcement emails to users")
	successCount := 0
	for _, user := range users {
		if err := emailService.SendAnnouncementEmail(ctx, user.Email, title, content); err != nil {
			// Don't log email addresses to prevent PII leakage - just log the error
			logger.Error("Failed to send announcement email to user", err)
		} else {
			successCount++
		}
	}
	logger.WithFields(map[string]interface{}{
		"success_count": successCount,
		"total_count":   len(users),
	}).Info("Announcement email sending completed")
	return nil
}

// sendAnnouncementToGroupMe sends announcement to all GroupMe-enabled groups
func sendAnnouncementToGroupMe(ctx context.Context, db *gorm.DB, groupMeService *groupme.Service, title, content string) error {
	logger := logging.WithContext(ctx)

	// Fetch all groups with GroupMe enabled
	var groups []models.Group
	if err := db.WithContext(ctx).Where("groupme_enabled = ? AND groupme_bot_id != ?", true, "").Find(&groups).Error; err != nil {
		logger.Error("Failed to fetch GroupMe-enabled groups", err)
		return err
	}

	logger.WithField("group_count", len(groups)).Info("Sending announcement to GroupMe groups")
	successCount := 0
	for _, group := range groups {
		if err := groupMeService.SendAnnouncement(ctx, group.GroupMeBotID, title, content); err != nil {
			logger.WithFields(map[string]interface{}{
				"group_id":   group.ID,
				"group_name": group.Name,
			}).Error("Failed to send announcement to GroupMe", err)
		} else {
			successCount++
		}
	}
	logger.WithFields(map[string]interface{}{
		"success_count": successCount,
		"total_count":   len(groups),
	}).Info("GroupMe announcement sending completed")
	return nil
}

// CreateGroupAnnouncement creates a group-specific announcement (group admin or site admin)
// This allows group admins to send announcements with email and GroupMe notifications
// to members of their group
func CreateGroupAnnouncement(db *gorm.DB, emailService *email.Service, groupMeService *groupme.Service) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		groupID := c.Param("id")
		_, exists := c.Get("user_id")
		if !exists {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "User context not found"})
			return
		}

		// Check for group admin or site admin access
		if !callerCan(c, db, authz.Announce, groupID) {
			c.JSON(http.StatusForbidden, gin.H{"error": "Admin access required"})
			return
		}

		var req AnnouncementRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": formatValidationError(err)})
			return
		}

		userIDUint, ok := middleware.GetUserID(c)
		if !ok {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "User context not found"})
			return
		}

		// Verify group exists
		var group models.Group
		if err := db.First(&group, groupID).Error; err != nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "Group not found"})
			return
		}

		// Guard: if the caller wants to post to GroupMe but no bot is configured,
		// fail fast instead of silently skipping the send after saving.
		if req.SendGroupMe && (!group.GroupMeEnabled || group.GroupMeBotID == "") {
			c.JSON(http.StatusBadRequest, gin.H{"error": "GroupMe is not configured for this group"})
			return
		}

		announcement := models.Announcement{
			UserID:      userIDUint,
			GroupID:     &group.ID,
			Title:       req.Title,
			Content:     req.Content,
			SendEmail:   req.SendEmail,
			SendGroupMe: req.SendGroupMe,
		}

		if err := db.Create(&announcement).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to create announcement"})
			return
		}

		// Load the user information for the response
		if err := db.Preload("User").First(&announcement, announcement.ID).Error; err != nil {
			logger := middleware.GetLogger(c)
			logger.Error("Failed to load announcement user", err)
		}

		// Send emails if requested and email service is configured
		// Only send to group members who have opted in
		if req.SendEmail && emailService != nil && emailService.IsConfigured() {
			go func() {
				bgCtx := context.Background()
				if err := sendGroupAnnouncementEmails(bgCtx, db, emailService, group.ID, announcement.Title, announcement.Content); err != nil {
					logging.WithContext(bgCtx).Error("Error sending group announcement emails", err)
				}
			}()
		}

		// Send GroupMe message if requested and group has GroupMe enabled
		if req.SendGroupMe && groupMeService != nil && group.GroupMeEnabled && group.GroupMeBotID != "" {
			go func() {
				bgCtx := context.Background()
				if err := groupMeService.SendAnnouncement(bgCtx, group.GroupMeBotID, announcement.Title, announcement.Content); err != nil {
					logging.WithContext(bgCtx).WithFields(map[string]interface{}{
						"group_id":   group.ID,
						"group_name": group.Name,
					}).Error("Failed to send announcement to GroupMe", err)
				}
			}()
		}

		c.JSON(http.StatusCreated, announcement)
	}
}

// sendGroupAnnouncementEmails sends announcement emails to group members who have opted in
func sendGroupAnnouncementEmails(ctx context.Context, db *gorm.DB, emailService *email.Service, groupID uint, title, content string) error {
	_, _, err := sendGroupEmailsCounted(ctx, db, groupID, "announcement", func(to []string) []error {
		return emailService.SendAnnouncementEmailBatch(ctx, to, title, content)
	})
	return err
}

// sendGroupEmailsCounted sends to every group member who has email
// notifications on, via send (which gets the recipient list and returns one
// error per recipient), and reports how many sends succeeded out of how many
// were attempted. Per-recipient failures are logged, not returned as err, so
// a caller that needs to tell "sent" from "every send failed" uses the counts.
// kind names the email in log lines ("announcement", "weekly coverage
// reminder"), so a failure can be traced to the feature that sent it.
func sendGroupEmailsCounted(ctx context.Context, db *gorm.DB, groupID uint, kind string, send func(to []string) []error) (sent, total int, err error) {
	logger := logging.WithContext(ctx)

	// Fetch group members who have email notifications enabled
	var users []models.User
	if err := db.WithContext(ctx).
		Joins("JOIN user_groups ON user_groups.user_id = users.id").
		Where("user_groups.group_id = ? AND users.email_notifications_enabled = ?", groupID, true).
		Find(&users).Error; err != nil {
		logger.Error(fmt.Sprintf("Failed to fetch group members for %s emails", kind), err)
		return 0, 0, err
	}

	logger.WithFields(map[string]interface{}{
		"user_count": len(users),
		"group_id":   groupID,
	}).Info(fmt.Sprintf("Sending group %s emails to members", kind))

	// SendAnnouncementEmailBatch prefers the provider's batch endpoint when
	// it has one (Resend), which is what actually keeps a group-wide send
	// under the provider's per-recipient-call rate limit - sending the
	// whole group as a handful of batch calls instead of one call per
	// member, with retry/backoff as a fallback. See internal/email.
	emails := make([]string, len(users))
	for i, user := range users {
		emails[i] = user.Email
	}
	errs := send(emails)

	// Tally failures by message rather than logging one line per failed
	// recipient: a whole Resend batch chunk fails (or succeeds) together
	// (see BatchEmailProvider.SendBatch), so up to resendBatchMaxRecipients
	// members can share the exact same error - that's one failure worth
	// investigating, not a hundred identical log lines to scroll past.
	successCount := 0
	failureCounts := make(map[string]int)
	firstErrForMsg := make(map[string]error)
	var failureOrder []string
	for _, err := range errs {
		if err == nil {
			successCount++
			continue
		}
		msg := err.Error()
		if failureCounts[msg] == 0 {
			failureOrder = append(failureOrder, msg)
			firstErrForMsg[msg] = err
		}
		failureCounts[msg]++
	}
	for _, msg := range failureOrder {
		logger.WithField("recipient_count", failureCounts[msg]).
			Error(fmt.Sprintf("Failed to send %s email to recipients", kind), firstErrForMsg[msg])
	}
	logger.WithFields(map[string]interface{}{
		"success_count": successCount,
		"total_count":   len(users),
		"group_id":      groupID,
	}).Info(fmt.Sprintf("Group %s email sending completed", kind))
	return successCount, len(users), nil
}
