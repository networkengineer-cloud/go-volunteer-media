package handlers

import (
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/auth"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/logging"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/middleware"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/telemetry"
	"go.opentelemetry.io/otel/attribute"
	"gorm.io/gorm"
)

type RegisterRequest struct {
	Username  string `json:"username" binding:"required,min=3,max=50,usernamechars"`
	FirstName string `json:"first_name" binding:"omitempty,min=1,max=100"`
	LastName  string `json:"last_name" binding:"omitempty,min=1,max=100"`
	Email     string `json:"email" binding:"required,email"`
	Password  string `json:"password" binding:"required,min=8,max=72"` // bcrypt limit is 72
}

type LoginRequest struct {
	Username string `json:"username" binding:"required"`
	Password string `json:"password" binding:"required"`
}

type AuthResponse struct {
	Token     string          `json:"token"`
	User      accountResponse `json:"user"`
	LastLogin *time.Time      `json:"last_login,omitempty"`
}

// Register creates a new user account
func Register(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		ctx := c.Request.Context()
		db := middleware.GetDB(c, db)
		var req RegisterRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": formatValidationError(err)})
			return
		}

		// Normalize username to lowercase
		req.Username = strings.ToLower(strings.TrimSpace(req.Username))

		// Check if username or email already exists (case-insensitive username check)
		var existing models.User
		if err := db.Where("LOWER(username) = ? OR email = ?", req.Username, req.Email).First(&existing).Error; err == nil {
			c.JSON(http.StatusConflict, gin.H{"error": "Username or email already exists"})
			return
		}

		// Hash password
		hashedPassword, err := auth.HashPassword(req.Password)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to hash password"})
			return
		}

		// Create user
		user := models.User{
			Username:  req.Username,
			FirstName: strings.TrimSpace(req.FirstName),
			LastName:  strings.TrimSpace(req.LastName),
			Email:     req.Email,
			Password:  hashedPassword,
			IsAdmin:   false,
		}

		if err := db.Create(&user).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to create user"})
			return
		}

		// Audit log: user registration
		logging.LogRegistration(ctx, user.ID, user.Username, user.Email, c.ClientIP())

		// Generate token
		token, err := auth.GenerateToken(user.ID, user.IsAdmin, user.TokenVersion)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to generate token"})
			return
		}

		c.JSON(http.StatusCreated, AuthResponse{
			Token: token,
			User:  toAccountResponse(user),
		})
	}
}

// Login authenticates a user and returns a token
func Login(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		ctx := c.Request.Context()
		db := middleware.GetDB(c, db)
		var req LoginRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": formatValidationError(err)})
			return
		}

		username := strings.ToLower(req.Username)
		source := middleware.ClientSource(c)
		attempt, err := countLoginAttempt(db, username, source)
		if err != nil {
			middleware.GetLogger(c).Error("Failed to count a login attempt", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to sign in"})
			return
		}

		lockedOut := func(message string) {
			minutes := int(time.Until(attempt.ExpiresAt).Minutes()) + 1
			c.JSON(http.StatusForbidden, gin.H{
				"error":         message,
				"locked_until":  attempt.ExpiresAt,
				"retry_in_mins": minutes,
			})
		}
		if attempt.Refused {
			// Audit log: attempt while locked out
			logging.LogAuthFailure(ctx, req.Username, c.ClientIP(), "account_locked")
			lockedOut("Sign-in is temporarily locked due to too many failed attempts")
			return
		}

		// Find user (case-insensitive username match) and check the password.
		// Up to a correct password, nothing in the answer or in the time it
		// takes may depend on whether the account exists or what state it is in.
		var user models.User
		findErr := db.Where("LOWER(username) = ?", username).First(&user).Error
		if findErr != nil && !errors.Is(findErr, gorm.ErrRecordNotFound) {
			middleware.GetLogger(c).Error("Failed to look up the user signing in", findErr)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to sign in"})
			return
		}
		passwordHash := user.Password
		if findErr != nil {
			passwordHash = placeholderPasswordHash
		}
		passwordErr := auth.CheckPassword(passwordHash, req.Password)

		if findErr != nil || passwordErr != nil {
			reason := "invalid_password"
			if findErr != nil {
				reason = "user_not_found"
			}
			logging.LogAuthFailure(ctx, req.Username, c.ClientIP(), reason)
			telemetry.SetSpanAttributes(ctx, attribute.String("auth_failure_reason", "invalid_credentials"))

			locked := attempt.Count >= MaxFailedLoginAttempts
			if findErr == nil {
				// For the admins' user list only; countLoginAttempt decides.
				updates := map[string]interface{}{"failed_login_attempts": attempt.Count}
				if locked {
					updates["locked_until"] = attempt.ExpiresAt
					logging.LogAccountLocked(ctx, user.ID, user.Username, c.ClientIP(), attempt.Count)
				}
				if err := db.Model(&user).Updates(updates).Error; err != nil {
					middleware.GetLogger(c).Error("Failed to record a failed login", err)
				}
			}
			if locked {
				lockedOut("Too many failed attempts, so sign-in is now locked")
				return
			}
			c.JSON(http.StatusUnauthorized, gin.H{
				"error":              "Invalid credentials",
				"attempts_remaining": MaxFailedLoginAttempts - attempt.Count,
			})
			return
		}

		// The password was right, so this is the account's owner.
		if err := forgetLoginAttempts(db, username, source); err != nil {
			middleware.GetLogger(c).Error("Failed to clear login attempts", err)
		}

		// Check if account requires password setup (new invite-only user)
		if user.RequiresPasswordSetup {
			logging.LogAuthFailure(ctx, req.Username, c.ClientIP(), "password_setup_required")
			c.JSON(http.StatusForbidden, gin.H{
				"error": "Your account requires password setup. Please check your email for the setup link, or contact an administrator for a new invitation.",
			})
			return
		}

		// Record last login timestamp and reset failed attempts
		now := time.Now().UTC()
		if err := db.Model(&user).Updates(map[string]interface{}{
			"last_login":            now,
			"failed_login_attempts": 0,
			"locked_until":          nil,
		}).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to update user"})
			return
		}
		if err := db.Preload("Groups", activeGroupsPreload).First(&user, user.ID).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to load user"})
			return
		}
		user.LastLogin = &now

		// Audit log: successful login
		logging.LogAuthSuccess(ctx, user.ID, user.Username, c.ClientIP())

		// Generate token
		token, err := auth.GenerateToken(user.ID, user.IsAdmin, user.TokenVersion)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to generate token"})
			return
		}

		c.JSON(http.StatusOK, AuthResponse{
			Token:     token,
			User:      toAccountResponse(user),
			LastLogin: user.LastLogin,
		})
	}
}

// GetCurrentUser returns the current authenticated user
func GetCurrentUser(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		userID, ok := middleware.GetUserID(c)
		if !ok {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "User context not found"})
			return
		}

		var user models.User
		if err := db.Preload("Groups", activeGroupsPreload).First(&user, userID).Error; err != nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "User not found"})
			return
		}

		// Check if user is a group admin of any group. This reports the flag
		// to the authenticated caller's own profile response (like
		// GetGroupMembership) and never gates access to another user's data,
		// so it isn't the authorization anti-pattern handler-inline-role-check
		// targets.
		var userGroups []models.UserGroup
		// nosemgrep: handler-inline-role-check
		db.Where("user_id = ? AND is_group_admin = ?", userID, true).Find(&userGroups)

		// Add is_group_admin flag to response
		response := map[string]interface{}{
			"id":                          user.ID,
			"public_id":                   user.PublicID,
			"username":                    user.Username,
			"first_name":                  user.FirstName,
			"last_name":                   user.LastName,
			"email":                       user.Email,
			"phone_number":                user.PhoneNumber,
			"hide_email":                  user.HideEmail,
			"hide_phone_number":           user.HidePhoneNumber,
			"is_admin":                    user.IsAdmin,
			"default_group_id":            user.DefaultGroupID,
			"groups":                      user.Groups,
			"email_notifications_enabled": user.EmailNotificationsEnabled,
			"is_group_admin":              len(userGroups) > 0,
			"created_at":                  user.CreatedAt,
			"updated_at":                  user.UpdatedAt,
			"last_login":                  user.LastLogin,
		}

		c.JSON(http.StatusOK, response)
	}
}
