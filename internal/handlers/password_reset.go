package handlers

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"net/http"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/auth"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/email"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/logging"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/middleware"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"gorm.io/gorm"
)

type RequestPasswordResetRequest struct {
	Email string `json:"email" binding:"required,email"`
}

type ResetPasswordRequest struct {
	Token       string `json:"token" binding:"required"`
	NewPassword string `json:"new_password" binding:"required,min=8,max=72"`
}

type UpdateEmailPreferencesRequest struct {
	EmailNotificationsEnabled bool `json:"email_notifications_enabled"`
	ShowLengthOfStay          bool `json:"show_length_of_stay"`
}

// generateSecureToken generates a cryptographically secure random token
func generateSecureToken() (string, error) {
	bytes := make([]byte, 32)
	if _, err := rand.Read(bytes); err != nil {
		return "", err
	}
	return hex.EncodeToString(bytes), nil
}

// passwordResetTimeout bounds the work one reset request does in the background.
const passwordResetTimeout = 30 * time.Second

// passwordResetWG tracks the resets being sent in the background, so that
// shutdown can wait for them.
var passwordResetWG sync.WaitGroup

// WaitForPendingPasswordResets blocks, up to passwordResetTimeout, until every
// reset requested so far has been sent. Call during graceful shutdown, after the
// HTTP server has stopped accepting requests but before closing the DB pool:
// the user has already been told that the email is on its way.
func WaitForPendingPasswordResets() {
	done := make(chan struct{})
	go func() {
		passwordResetWG.Wait()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(passwordResetTimeout):
		logging.Warn("Password resets were still being sent at shutdown; proceeding with shutdown anyway")
	}
}

// RequestPasswordReset sends a password reset email
func RequestPasswordReset(db *gorm.DB, emailService *email.Service) gin.HandlerFunc {
	// The query runs after the answer, so it can't use the request's database.
	// nosemgrep: handler-missing-request-scoped-db
	return func(c *gin.Context) {
		var req RequestPasswordResetRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": formatValidationError(err)})
			return
		}

		// Everything that depends on whether the address is registered happens
		// after the answer: hashing a token and sending an email take long
		// enough that waiting for them would tell a stranger it is. The
		// context keeps its trace but not the request's cancellation, and rawDB
		// isn't bound to the request either.
		if emailService.IsConfigured() {
			ctx, cancel := context.WithTimeout(context.WithoutCancel(c.Request.Context()), passwordResetTimeout)
			ip := c.ClientIP()
			passwordResetWG.Go(func() {
				defer cancel()
				sendPasswordReset(ctx, db.WithContext(ctx), emailService, req.Email, ip)
			})
		} else {
			middleware.GetLogger(c).Warn("Password reset requested but email service is not configured")
		}

		c.JSON(http.StatusOK, gin.H{"message": "If the email exists, a password reset link will be sent"})
	}
}

// sendPasswordReset emails address a reset link if it belongs to a user who
// wasn't sent one just now.
func sendPasswordReset(ctx context.Context, db *gorm.DB, emailService *email.Service, address, ip string) {
	logger := logging.WithContext(ctx)

	var user models.User
	if err := db.Where("email = ?", address).First(&user).Error; err != nil {
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			logger.Error("Failed to look up the user for a password reset", err)
		}
		return
	}

	// The rate limits are per source address. This one is per account, so that
	// nobody can fill a volunteer's inbox from many addresses.
	if user.ResetTokenExpiry != nil && time.Until(*user.ResetTokenExpiry) > PasswordResetTokenExpiry-PasswordResetCooldown {
		logger.WithField("user_id", user.ID).Info("Password reset requested again within the cooldown; not sending another email")
		return
	}

	token, err := generateSecureToken()
	if err != nil {
		logger.Error("Failed to generate reset token", err)
		return
	}
	hashedToken, err := auth.HashPassword(token)
	if err != nil {
		logger.Error("Failed to hash reset token", err)
		return
	}
	if err := db.Model(&user).Updates(map[string]interface{}{
		"reset_token":        hashedToken,
		"reset_token_lookup": token[:TokenLookupPrefixLength],
		"reset_token_expiry": time.Now().Add(PasswordResetTokenExpiry),
	}).Error; err != nil {
		logger.Error("Failed to update user with reset token", err)
		return
	}

	// The email has the token itself, not its hash
	if err := emailService.SendPasswordResetEmail(ctx, user.Email, user.Username, token); err != nil {
		logger.Error("Failed to send password reset email", err)
		return
	}
	logging.LogPasswordResetRequest(ctx, address, ip)
}

// ResetPassword resets the user's password using the reset token
func ResetPassword(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		var req ResetPasswordRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": formatValidationError(err)})
			return
		}

		// Guard against tokens shorter than the lookup prefix length
		if len(req.Token) < TokenLookupPrefixLength {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid or expired reset token"})
			return
		}

		// Use the lookup prefix to find the candidate user with a single indexed query
		var targetUser models.User
		if err := db.Where(
			"reset_token_lookup = ? AND reset_token IS NOT NULL AND reset_token != ''",
			req.Token[:TokenLookupPrefixLength],
		).First(&targetUser).Error; err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid or expired reset token"})
			return
		}

		// Verify the full bcrypt hash against the single candidate row
		if err := auth.CheckPassword(targetUser.ResetToken, req.Token); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid or expired reset token"})
			return
		}

		// Check if token has expired
		if targetUser.ResetTokenExpiry == nil || targetUser.ResetTokenExpiry.Before(time.Now()) {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Reset token has expired. Please request a new one."})
			return
		}

		// Hash new password
		hashedPassword, err := auth.HashPassword(req.NewPassword)
		if err != nil {
			logger := middleware.GetLogger(c)
			logger.Error("Failed to hash password during reset", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to hash password"})
			return
		}

		// Update password and clear reset token and lookup
		if err := changePassword(db, &targetUser, hashedPassword, nil); err != nil {
			logger := middleware.GetLogger(c)
			logger.Error("Failed to update user password during reset", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to reset password"})
			return
		}

		logging.LogPasswordResetSuccess(c.Request.Context(), targetUser.ID, c.ClientIP())
		c.JSON(http.StatusOK, gin.H{"message": "Password has been reset successfully"})
	}
}

// SetupPassword allows a new user to set their password using a setup token (invite flow)
// This is separate from ResetPassword to prevent token confusion and add proper validation
func SetupPassword(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		var req ResetPasswordRequest // Reuse same request structure
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": formatValidationError(err)})
			return
		}

		// Guard against tokens shorter than the lookup prefix length
		if len(req.Token) < TokenLookupPrefixLength {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid or expired setup token. Please contact your administrator for a new invitation."})
			return
		}

		// Use the lookup prefix to find the candidate user with a single indexed query
		var targetUser models.User
		if err := db.Where(
			"setup_token_lookup = ? AND setup_token IS NOT NULL AND setup_token != ''",
			req.Token[:TokenLookupPrefixLength],
		).First(&targetUser).Error; err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid or expired setup token. Please contact your administrator for a new invitation."})
			return
		}

		// Verify the full bcrypt hash against the single candidate row
		if err := auth.CheckPassword(targetUser.SetupToken, req.Token); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid or expired setup token. Please contact your administrator for a new invitation."})
			return
		}

		// Check if token has expired (7-day expiry for setup)
		if targetUser.SetupTokenExpiry == nil || targetUser.SetupTokenExpiry.Before(time.Now()) {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Setup token has expired. Please contact your administrator for a new invitation."})
			return
		}

		// Verify this is actually a new account requiring setup
		if !targetUser.RequiresPasswordSetup {
			c.JSON(http.StatusBadRequest, gin.H{"error": "This account has already been set up. Please use the password reset flow instead."})
			return
		}

		// Hash new password
		hashedPassword, err := auth.HashPassword(req.NewPassword)
		if err != nil {
			logger := middleware.GetLogger(c)
			logger.Error("Failed to hash password during setup", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to hash password"})
			return
		}

		// Update password, clear setup token and lookup, and mark account as fully set up
		if err := changePassword(db, &targetUser, hashedPassword, map[string]interface{}{
			"setup_token":             "",
			"setup_token_lookup":      "",
			"setup_token_expiry":      nil,
			"requires_password_setup": false, // Allow login now
		}); err != nil {
			logger := middleware.GetLogger(c)
			logger.Error("Failed to update user password during setup", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to set up password"})
			return
		}

		logging.LogPasswordSetup(c.Request.Context(), targetUser.ID, c.ClientIP())
		c.JSON(http.StatusOK, gin.H{"message": "Password has been set successfully! You can now log in."})
	}
}

// UpdateEmailPreferences updates the user's email notification preferences
func UpdateEmailPreferences(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		userID, ok := middleware.GetUserID(c)
		if !ok {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "User context not found"})
			return
		}

		var req UpdateEmailPreferencesRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": formatValidationError(err)})
			return
		}

		// Update preferences
		updates := map[string]interface{}{
			"email_notifications_enabled": req.EmailNotificationsEnabled,
			"show_length_of_stay":         req.ShowLengthOfStay,
		}
		if err := db.Model(&models.User{}).Where("id = ?", userID).Updates(updates).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to update preferences"})
			return
		}

		c.JSON(http.StatusOK, gin.H{
			"message":                     "Preferences updated successfully",
			"email_notifications_enabled": req.EmailNotificationsEnabled,
			"show_length_of_stay":         req.ShowLengthOfStay,
		})
	}
}

// GetEmailPreferences returns the user's email notification preferences
func GetEmailPreferences(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		userID, ok := middleware.GetUserID(c)
		if !ok {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "User context not found"})
			return
		}

		var user models.User
		if err := db.Select("email_notifications_enabled, show_length_of_stay").First(&user, userID).Error; err != nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "User not found"})
			return
		}

		c.JSON(http.StatusOK, gin.H{
			"email_notifications_enabled": user.EmailNotificationsEnabled,
			"show_length_of_stay":         user.ShowLengthOfStay,
		})
	}
}
