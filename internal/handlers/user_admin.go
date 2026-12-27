package handlers

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/auth"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/authz"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/email"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/logging"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/middleware"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"gorm.io/gorm"
)

// accountResponse is a whole user account, contact details included. Only the
// user themself and the people who manage their account may get one. To name
// the author of some content, use models.Author.
type accountResponse struct {
	ID                        uint                  `json:"id"`
	PublicID                  *uuid.UUID            `json:"public_id,omitempty"`
	CreatedAt                 time.Time             `json:"created_at"`
	UpdatedAt                 time.Time             `json:"updated_at"`
	Username                  string                `json:"username"`
	FirstName                 string                `json:"first_name"`
	LastName                  string                `json:"last_name"`
	Email                     string                `json:"email"`
	IsAdmin                   bool                  `json:"is_admin"`
	PhoneNumber               string                `json:"phone_number"`
	HideEmail                 bool                  `json:"hide_email"`
	HidePhoneNumber           bool                  `json:"hide_phone_number"`
	DefaultGroupID            *uint                 `json:"default_group_id"`
	Groups                    []models.Group        `json:"groups,omitempty"`
	SkillTags                 []models.UserSkillTag `json:"skill_tags,omitempty"`
	EmailNotificationsEnabled bool                  `json:"email_notifications_enabled"`
	ShowLengthOfStay          bool                  `json:"show_length_of_stay"`
}

func toAccountResponse(u models.User) accountResponse {
	return accountResponse{
		ID:                        u.ID,
		PublicID:                  u.PublicID,
		CreatedAt:                 u.CreatedAt,
		UpdatedAt:                 u.UpdatedAt,
		Username:                  u.Username,
		FirstName:                 u.FirstName,
		LastName:                  u.LastName,
		Email:                     u.Email,
		IsAdmin:                   u.IsAdmin,
		PhoneNumber:               u.PhoneNumber,
		HideEmail:                 u.HideEmail,
		HidePhoneNumber:           u.HidePhoneNumber,
		DefaultGroupID:            u.DefaultGroupID,
		Groups:                    u.Groups,
		SkillTags:                 u.SkillTags,
		EmailNotificationsEnabled: u.EmailNotificationsEnabled,
		ShowLengthOfStay:          u.ShowLengthOfStay,
	}
}

// adminUserResponse adds the fields only admins see to a user's account.
type adminUserResponse struct {
	accountResponse
	RequiresPasswordSetup bool       `json:"requires_password_setup"`
	LastLogin             *time.Time `json:"last_login,omitempty"`
	LockedUntil           *time.Time `json:"locked_until"`
	FailedLoginAttempts   int        `json:"failed_login_attempts"`
}

// toAdminUserResponse shows an existing user's failed sign-ins only after
// fillLoginLockouts.
func toAdminUserResponse(u models.User) adminUserResponse {
	return adminUserResponse{
		accountResponse:       toAccountResponse(u),
		RequiresPasswordSetup: u.RequiresPasswordSetup,
		LastLogin:             u.LastLogin,
		LockedUntil:           u.LockedUntil,
		FailedLoginAttempts:   u.FailedLoginAttempts,
	}
}

// PromoteUser sets is_admin to true for a user
func PromoteUser(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		userId, err := strconv.ParseUint(c.Param("userId"), 10, 32)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid user ID"})
			return
		}
		var user models.User
		if err := db.First(&user, userId).Error; err != nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "User not found"})
			return
		}
		if user.IsAdmin {
			c.JSON(http.StatusBadRequest, gin.H{"error": "User is already admin"})
			return
		}
		if err := db.Model(&user).Update("is_admin", true).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to promote user"})
			return
		}
		c.JSON(http.StatusOK, gin.H{"message": "User promoted to admin"})
	}
}

// DemoteUser sets is_admin to false for a user
func DemoteUser(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		userId, err := strconv.ParseUint(c.Param("userId"), 10, 32)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid user ID"})
			return
		}
		var user models.User
		if err := db.First(&user, userId).Error; err != nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "User not found"})
			return
		}
		if !user.IsAdmin {
			c.JSON(http.StatusBadRequest, gin.H{"error": "User is not admin"})
			return
		}
		if err := db.Model(&user).Update("is_admin", false).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to demote user"})
			return
		}
		c.JSON(http.StatusOK, gin.H{"message": "User demoted from admin"})
	}
}

// GetDeletedUsers returns all soft-deleted users (admin only)
func GetDeletedUsers(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		var users []models.User
		if err := db.Unscoped().Preload("Groups", activeGroupsPreload).Where("deleted_at IS NOT NULL").Find(&users).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to fetch deleted users"})
			return
		}
		if err := fillLoginLockouts(db, users); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to fetch deleted users"})
			return
		}
		adminUsers := make([]adminUserResponse, len(users))
		for i, u := range users {
			adminUsers[i] = toAdminUserResponse(u)
		}
		c.JSON(http.StatusOK, adminUsers)
	}
}

// RestoreUser restores a soft-deleted user (admin only)
func RestoreUser(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		userId, err := strconv.ParseUint(c.Param("userId"), 10, 32)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid user ID"})
			return
		}
		var user models.User
		if err := db.Unscoped().First(&user, userId).Error; err != nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "User not found"})
			return
		}
		if user.DeletedAt.Valid {
			if err := db.Unscoped().Model(&user).Update("deleted_at", nil).Error; err != nil {
				c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to restore user"})
				return
			}
		}
		c.JSON(http.StatusOK, gin.H{"message": "User restored"})
	}
}

// AdminDeleteUser soft-deletes (deactivates) a user (marks as deleted, disables login)
func AdminDeleteUser(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		userId, err := strconv.ParseUint(c.Param("userId"), 10, 32)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid user ID"})
			return
		}
		var user models.User
		if err := db.First(&user, userId).Error; err != nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "User not found"})
			return
		}
		if err := db.Delete(&user).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to delete user"})
			return
		}
		c.JSON(http.StatusOK, gin.H{"message": "User deleted"})
	}
}

// GroupAdminDeleteUser allows a group admin to soft-delete a user in their group.
// Site admins can also use this endpoint.
func GroupAdminDeleteUser(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		requesterID := c.GetUint("user_id")
		userId, err := strconv.ParseUint(c.Param("userId"), 10, 32)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid user ID"})
			return
		}

		var target models.User
		if err := db.Preload("Groups").First(&target, userId).Error; err != nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "User not found"})
			return
		}

		// Nobody can delete themselves
		if requesterID == target.ID {
			c.JSON(http.StatusForbidden, gin.H{"error": "Cannot delete your own account"})
			return
		}

		// Site admins can delete anyone; group admins only non-admin users
		// all of whose groups they administer
		if !callerCanControlUser(c, db, &target, manageUserDenials{
			targetIsSiteAdmin: "Cannot delete a site admin",
			targetHasNoGroups: "Access denied",
			noSharedGroup:     "Access denied",
		}) {
			return
		}

		if err := db.Delete(&target).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to delete user"})
			return
		}
		c.JSON(http.StatusOK, gin.H{"message": "User deleted"})
	}
}

type AdminCreateUserRequest struct {
	Username       string `json:"username" binding:"required,min=3,max=50,usernamechars"`
	FirstName      string `json:"first_name" binding:"omitempty,min=1,max=100"`
	LastName       string `json:"last_name" binding:"omitempty,min=1,max=100"`
	Email          string `json:"email" binding:"required,email"`
	Password       string `json:"password" binding:"omitempty,min=8,max=72"` // Optional - if empty, send setup email
	SendSetupEmail bool   `json:"send_setup_email"`                          // If true and no password, send setup email
	IsAdmin        bool   `json:"is_admin"`
	GroupIDs       []uint `json:"group_ids"`
}

type AdminResetPasswordRequest struct {
	// CurrentPassword is only required for self-service changes (not admin resets).
	// No length binding — it is compared against the stored bcrypt hash, not validated independently.
	CurrentPassword string `json:"current_password"`
	NewPassword     string `json:"new_password" binding:"required,min=8,max=72"`
}

// AdminCreateUser allows an admin to create a new user
// If no password is provided and SendSetupEmail is true, sends a password setup email
func AdminCreateUser(db *gorm.DB, emailService *email.Service) gin.HandlerFunc {
	return func(c *gin.Context) {
		ctx := c.Request.Context()
		db := middleware.GetDB(c, db)
		var req AdminCreateUserRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": formatValidationError(err)})
			return
		}

		// Validate that either password is provided OR email setup is requested
		if req.Password == "" && !req.SendSetupEmail {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Either password must be provided or send_setup_email must be true"})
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

		var hashedPassword string
		var setupToken string

		if req.Password != "" {
			// Password provided - hash it
			var err error
			hashedPassword, err = auth.HashPassword(req.Password)
			if err != nil {
				c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to hash password"})
				return
			}
		} else if req.SendSetupEmail {
			// No password - generate setup token for email
			if !emailService.IsConfigured() {
				c.JSON(http.StatusBadRequest, gin.H{"error": "Email service is not configured. Please provide a password instead."})
				return
			}

			// Generate a temporary password that cannot be used for login
			// (user must set their own password via email)
			tempPassword, err := generateSecureToken()
			if err != nil {
				c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to generate setup token"})
				return
			}
			hashedPassword, err = auth.HashPassword(tempPassword)
			if err != nil {
				c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to process setup"})
				return
			}

			// Generate setup token
			setupToken, err = generateSecureToken()
			if err != nil {
				c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to generate setup token"})
				return
			}

			// Hash the setup token before storing
			hashedSetupToken, err := auth.HashPassword(setupToken)
			if err != nil {
				c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to process setup token"})
				return
			}

			// Setup token expires in 7 days (volunteers need time to respond)
			expiry := time.Now().Add(SetupTokenExpiry)
			setupTokenExpiry := &expiry

			// Store hashed token in dedicated setup_token field (separate from reset tokens)
			user := models.User{
				Username:              req.Username,
				FirstName:             strings.TrimSpace(req.FirstName),
				LastName:              strings.TrimSpace(req.LastName),
				Email:                 req.Email,
				Password:              hashedPassword,
				IsAdmin:               req.IsAdmin,
				SetupToken:            hashedSetupToken,
				SetupTokenLookup:      setupToken[:TokenLookupPrefixLength],
				SetupTokenExpiry:      setupTokenExpiry,
				RequiresPasswordSetup: true, // Block login until password is set
			}

			// If group IDs are provided, fetch and associate groups
			if len(req.GroupIDs) > 0 {
				var groups []models.Group
				if err := db.Where("id IN ?", req.GroupIDs).Find(&groups).Error; err != nil {
					c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to fetch groups"})
					return
				}
				user.Groups = groups
			}

			if err := db.Create(&user).Error; err != nil {
				c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to create user"})
				return
			}

			// Preload groups for response
			if err := db.Preload("Groups", activeGroupsPreload).First(&user, user.ID).Error; err != nil {
				c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to load user groups"})
				return
			}

			// Send setup email (use unhashed token)
			if err := emailService.SendPasswordSetupEmail(ctx, user.Email, user.Username, setupToken); err != nil {
				// Log error but don't fail the request - user is created
				logger := middleware.GetLogger(c)
				logger.Error("Failed to send password setup email", err)

				// Provide actionable error message - admin can resend invitation
				c.JSON(http.StatusCreated, gin.H{
					"user": toAccountResponse(user),
					"warning": "User created successfully, but the setup email could not be sent. " +
						"You can use the 'Reset Password' button on the user's profile to send a new setup email, " +
						"or manually provide them with a temporary password.",
				})
				return
			}

			c.JSON(http.StatusCreated, gin.H{
				"user":    toAccountResponse(user),
				"message": "User created successfully. Password setup email sent to " + user.Email,
			})
			return
		}

		// Regular user creation with password
		user := models.User{
			Username:  req.Username,
			FirstName: strings.TrimSpace(req.FirstName),
			LastName:  strings.TrimSpace(req.LastName),
			Email:     req.Email,
			Password:  hashedPassword,
			IsAdmin:   req.IsAdmin,
		}

		// If group IDs are provided, fetch and associate groups
		if len(req.GroupIDs) > 0 {
			var groups []models.Group
			if err := db.Where("id IN ?", req.GroupIDs).Find(&groups).Error; err != nil {
				c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to fetch groups"})
				return
			}
			user.Groups = groups
		}

		if err := db.Create(&user).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to create user"})
			return
		}

		// Preload groups for response
		if err := db.Preload("Groups", activeGroupsPreload).First(&user, user.ID).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to load user groups"})
			return
		}

		c.JSON(http.StatusCreated, toAdminUserResponse(user))
	}
}

// GroupAdminCreateUserRequest is the request body for group admins creating users
type GroupAdminCreateUserRequest struct {
	Username       string `json:"username" binding:"required,min=3,max=50,usernamechars"`
	FirstName      string `json:"first_name" binding:"omitempty,min=1,max=100"`
	LastName       string `json:"last_name" binding:"omitempty,min=1,max=100"`
	Email          string `json:"email" binding:"required,email"`
	Password       string `json:"password" binding:"omitempty,min=8,max=72"` // Optional - if empty, send setup email
	SendSetupEmail bool   `json:"send_setup_email"`                          // If true and no password, send setup email
	GroupIDs       []uint `json:"group_ids" binding:"required,min=1"`        // At least one group required
}

// GroupAdminCreateUser allows a group admin to create a new user and assign them to groups they administer
func GroupAdminCreateUser(db *gorm.DB, emailService *email.Service) gin.HandlerFunc {
	return func(c *gin.Context) {
		ctx := c.Request.Context()
		db := middleware.GetDB(c, db)
		logger := middleware.GetLogger(c)

		// Get current user ID
		currentUserID, exists := c.Get("user_id")
		if !exists {
			c.JSON(http.StatusUnauthorized, gin.H{"error": "Unauthorized"})
			return
		}

		var req GroupAdminCreateUserRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": formatValidationError(err)})
			return
		}

		// Validate that either password is provided OR email setup is requested
		if req.Password == "" && !req.SendSetupEmail {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Either password must be provided or send_setup_email must be true"})
			return
		}

		// Verify that the current user can manage members of ALL specified
		// groups (site admins can create users for any group)
		for _, groupID := range req.GroupIDs {
			if !authz.CallerCan(c, db, authz.ManageMembers, groupID) {
				logger.WithFields(map[string]interface{}{
					"current_user_id": currentUserID,
					"group_id":        groupID,
				}).Warn("Unauthorized attempt to create user for group")
				c.JSON(http.StatusForbidden, gin.H{"error": "You can only create users for groups you administer"})
				return
			}
		}

		// Normalize username to lowercase
		req.Username = strings.ToLower(strings.TrimSpace(req.Username))

		// Check if username or email already exists (case-insensitive username check)
		var existing models.User
		if err := db.Where("LOWER(username) = ? OR email = ?", req.Username, req.Email).First(&existing).Error; err == nil {
			c.JSON(http.StatusConflict, gin.H{"error": "Username or email already exists"})
			return
		}

		var hashedPassword string
		var setupToken string

		if req.Password != "" {
			// Password provided - hash it
			var err error
			hashedPassword, err = auth.HashPassword(req.Password)
			if err != nil {
				c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to hash password"})
				return
			}
		} else if req.SendSetupEmail {
			// No password - generate setup token for email
			if !emailService.IsConfigured() {
				c.JSON(http.StatusBadRequest, gin.H{"error": "Email service is not configured. Please provide a password instead."})
				return
			}

			// Generate a temporary password that cannot be used for login
			tempPassword, err := generateSecureToken()
			if err != nil {
				c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to generate setup token"})
				return
			}
			hashedPassword, err = auth.HashPassword(tempPassword)
			if err != nil {
				c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to process setup"})
				return
			}

			// Generate setup token
			setupToken, err = generateSecureToken()
			if err != nil {
				c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to generate setup token"})
				return
			}

			// Hash the setup token before storing
			hashedSetupToken, err := auth.HashPassword(setupToken)
			if err != nil {
				c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to process setup token"})
				return
			}

			// Setup token expires in 7 days (volunteers need time to respond)
			expiry := time.Now().Add(SetupTokenExpiry)
			setupTokenExpiry := &expiry

			// Create user with setup token
			user := models.User{
				Username:              req.Username,
				FirstName:             strings.TrimSpace(req.FirstName),
				LastName:              strings.TrimSpace(req.LastName),
				Email:                 req.Email,
				Password:              hashedPassword,
				IsAdmin:               false, // Group admins cannot create site admins
				SetupToken:            hashedSetupToken,
				SetupTokenLookup:      setupToken[:TokenLookupPrefixLength],
				SetupTokenExpiry:      setupTokenExpiry,
				RequiresPasswordSetup: true,
			}

			// Fetch and associate groups
			var groups []models.Group
			if err := db.Where("id IN ?", req.GroupIDs).Find(&groups).Error; err != nil {
				c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to fetch groups"})
				return
			}
			user.Groups = groups

			if err := db.Create(&user).Error; err != nil {
				c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to create user"})
				return
			}

			// Preload groups for response
			if err := db.Preload("Groups", activeGroupsPreload).First(&user, user.ID).Error; err != nil {
				c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to load user groups"})
				return
			}

			// Send setup email
			if err := emailService.SendPasswordSetupEmail(ctx, user.Email, user.Username, setupToken); err != nil {
				logger.Error("Failed to send password setup email", err)

				c.JSON(http.StatusCreated, gin.H{
					"user": toAccountResponse(user),
					"warning": "User created successfully, but the setup email could not be sent. " +
						"You can use the 'Reset Password' button on the user's profile to send a new setup email.",
				})
				return
			}

			logger.WithFields(map[string]interface{}{
				"user_id":    user.ID,
				"created_by": currentUserID,
				"groups":     req.GroupIDs,
			}).Info("User created by group admin")

			c.JSON(http.StatusCreated, gin.H{
				"user":    toAccountResponse(user),
				"message": "User created successfully. Password setup email sent to " + user.Email,
			})
			return
		}

		// Regular user creation with password
		user := models.User{
			Username:  req.Username,
			FirstName: strings.TrimSpace(req.FirstName),
			LastName:  strings.TrimSpace(req.LastName),
			Email:     req.Email,
			Password:  hashedPassword,
			IsAdmin:   false, // Group admins cannot create site admins
		}

		// Fetch and associate groups
		var groups []models.Group
		if err := db.Where("id IN ?", req.GroupIDs).Find(&groups).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to fetch groups"})
			return
		}
		user.Groups = groups

		if err := db.Create(&user).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to create user"})
			return
		}

		// Preload groups for response
		if err := db.Preload("Groups", activeGroupsPreload).First(&user, user.ID).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to load user groups"})
			return
		}

		logger.WithFields(map[string]interface{}{
			"user_id":    user.ID,
			"created_by": currentUserID,
			"groups":     req.GroupIDs,
		}).Info("User created by group admin")

		c.JSON(http.StatusCreated, toAdminUserResponse(user))
	}
}

// AdminResetUserPassword allows an admin, group admin, or the user themselves to reset a password
func AdminResetUserPassword(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		userId := c.Param("userId")

		userIdInt, err := strconv.ParseUint(userId, 10, 64)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid user ID"})
			return
		}

		var req AdminResetPasswordRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": formatValidationError(err)})
			return
		}

		// Get current user ID
		currentUserID, exists := c.Get("user_id")
		if !exists {
			c.JSON(http.StatusUnauthorized, gin.H{"error": "Unauthorized"})
			return
		}

		// Find the target user with their groups
		var user models.User
		if err := db.Preload("Groups", activeGroupsPreload).First(&user, userIdInt).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				c.JSON(http.StatusNotFound, gin.H{"error": "User not found"})
			} else {
				c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to fetch user"})
			}
			return
		}

		// Self-reset: user is already authenticated via JWT. We verify the current
		// password below and then skip the admin/group-admin authorization block.
		isSelf := currentUserID.(uint) == uint(userIdInt)

		// For self-resets, verify the current password server-side
		if isSelf {
			if req.CurrentPassword == "" {
				c.JSON(http.StatusBadRequest, gin.H{"error": "Current password is required"})
				return
			}
			if err := auth.CheckPassword(user.Password, req.CurrentPassword); err != nil {
				// Not a 401: the app takes that to mean the session has expired and signs out.
				c.JSON(http.StatusBadRequest, gin.H{"error": "Current password is incorrect"})
				return
			}
		}

		if !isSelf && !callerCanControlUser(c, db, &user, manageUserDenials{
			targetIsSiteAdmin: "Group admins cannot reset passwords for site admins",
			targetHasNoGroups: "You must be a site admin or group admin to reset passwords",
			noSharedGroup:     "You must be a site admin or group admin to reset passwords",
		}) {
			return
		}

		// Hash the new password
		hashedPassword, err := auth.HashPassword(req.NewPassword)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to hash password"})
			return
		}

		// Update password, clear any lockouts or reset tokens and end existing sessions
		if err := changePassword(db, &user, hashedPassword, nil); err != nil {
			middleware.GetLogger(c).Error("Failed to change password", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to reset password"})
			return
		}

		if changedBy, ok := middleware.GetUserID(c); ok {
			logging.LogPasswordChanged(c.Request.Context(), user.ID, changedBy, c.ClientIP())
		}

		response := gin.H{"message": "Password reset successfully"}
		if isSelf {
			// The change signed them out everywhere, this session included.
			// Give this one a new token so they can carry on.
			token, err := auth.GenerateToken(user.ID, user.IsAdmin, user.TokenVersion)
			if err != nil {
				middleware.GetLogger(c).Error("Failed to issue a token after a password change", err)
			} else {
				response["token"] = token
			}
		}
		c.JSON(http.StatusOK, response)
	}
}

// UpdateUserRequest is the request body for updating user information.
// Empty strings for FirstName/LastName are allowed to clear those fields.
type UpdateUserRequest struct {
	Username    string `json:"username" binding:"omitempty,min=3,max=50,usernamechars"`
	FirstName   string `json:"first_name" binding:"omitempty,max=100"`
	LastName    string `json:"last_name" binding:"omitempty,max=100"`
	Email       string `json:"email" binding:"required,email"`
	PhoneNumber string `json:"phone_number" binding:"omitempty,max=20"`
}

// ErrUsernameInUse is returned when a username is already taken by another user.
var ErrUsernameInUse = errors.New("username is already in use")

// validateUsernameUniqueness checks if a username is already taken by another user
func validateUsernameUniqueness(ctx context.Context, db *gorm.DB, username string, currentUserID uint) error {
	var existingUser models.User
	err := db.WithContext(ctx).Where("LOWER(username) = ? AND id != ?", strings.ToLower(username), currentUserID).First(&existingUser).Error
	if err == nil {
		return ErrUsernameInUse
	}
	if !errors.Is(err, gorm.ErrRecordNotFound) {
		return fmt.Errorf("database error checking username uniqueness: %w", err)
	}
	return nil
}

// applyUserUpdate validates email/username uniqueness, applies the update, reloads the
// user with groups, and writes the JSON response to c. Callers should return
// immediately after calling this function.
func applyUserUpdate(ctx context.Context, db *gorm.DB, c *gin.Context, user *models.User, req UpdateUserRequest) {
	if req.Email != user.Email {
		if err := validateEmailUniqueness(ctx, db, req.Email, user.ID); err != nil {
			if errors.Is(err, ErrEmailInUse) {
				c.JSON(http.StatusConflict, gin.H{"error": err.Error()})
			} else {
				c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to validate email"})
			}
			return
		}
	}

	updates := map[string]interface{}{
		"first_name":   strings.TrimSpace(req.FirstName),
		"last_name":    strings.TrimSpace(req.LastName),
		"phone_number": strings.TrimSpace(req.PhoneNumber),
		"email":        req.Email,
	}

	if req.Username != "" {
		newUsername := strings.ToLower(strings.TrimSpace(req.Username))
		if newUsername != strings.ToLower(user.Username) {
			if err := validateUsernameUniqueness(ctx, db, newUsername, user.ID); err != nil {
				if errors.Is(err, ErrUsernameInUse) {
					c.JSON(http.StatusConflict, gin.H{"error": err.Error()})
				} else {
					c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to validate username"})
				}
				return
			}
		}
		updates["username"] = newUsername
	}

	if err := db.WithContext(ctx).Model(user).Updates(updates).Error; err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to update user"})
		return
	}

	if err := db.WithContext(ctx).Preload("Groups", activeGroupsPreload).First(user, user.ID).Error; err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to reload user"})
		return
	}

	reloaded := []models.User{*user}
	if err := fillLoginLockouts(db.WithContext(ctx), reloaded); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to reload user"})
		return
	}
	c.JSON(http.StatusOK, toAdminUserResponse(reloaded[0]))
}

// AdminUpdateUser allows an admin to update a user's information
func AdminUpdateUser(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		ctx := c.Request.Context()
		db := middleware.GetDB(c, db)
		userId := c.Param("userId")

		// Parse and validate userId
		userIdInt, err := strconv.ParseUint(userId, 10, 64)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid user ID"})
			return
		}

		var req UpdateUserRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": formatValidationError(err)})
			return
		}

		var user models.User
		if err := db.First(&user, userIdInt).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				c.JSON(http.StatusNotFound, gin.H{"error": "User not found"})
			} else {
				c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to fetch user"})
			}
			return
		}

		applyUserUpdate(ctx, db, c, &user, req)
	}
}

// isTargetSiteAdmin checks if the target user is a site admin.
// Per ROADMAP: group admins can perform all operations on users in their groups
// except "Make Admin" (promote/demote site admin). This intentionally allows
// group admins to edit, reset passwords for, and unlock other group admins.
func isTargetSiteAdmin(user *models.User) bool {
	return user.IsAdmin
}

// changesSignIn reports whether req would change user's email or username.
func changesSignIn(user *models.User, req UpdateUserRequest) bool {
	return req.Email != user.Email || changesUsername(user, req.Username)
}

// ownUsernameDenied is the answer when authz.CallerMayChangeOwnUsername says no.
const ownUsernameDenied = "Only an admin can change your username"

// changesUsername reports whether username is another one than user has. A
// request without one leaves it as it is, and case doesn't count.
func changesUsername(user *models.User, username string) bool {
	return username != "" && !strings.EqualFold(strings.TrimSpace(username), user.Username)
}

// GroupAdminUpdateUser allows a group admin to update a user's information for users in their groups
func GroupAdminUpdateUser(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		ctx := c.Request.Context()
		db := middleware.GetDB(c, db)
		userId := c.Param("userId")

		// Parse and validate userId
		userIdInt, err := strconv.ParseUint(userId, 10, 64)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid user ID"})
			return
		}

		// Get current user ID from auth context
		_, exists := c.Get("user_id")
		if !exists {
			c.JSON(http.StatusUnauthorized, gin.H{"error": "Unauthorized"})
			return
		}

		var req UpdateUserRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": formatValidationError(err)})
			return
		}

		// Find the target user with their groups
		var user models.User
		if err := db.Preload("Groups", activeGroupsPreload).First(&user, userIdInt).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				c.JSON(http.StatusNotFound, gin.H{"error": "User not found"})
			} else {
				c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to fetch user"})
			}
			return
		}

		callerID, _ := middleware.GetUserID(c)
		if user.ID == callerID && changesUsername(&user, req.Username) && !authz.CallerMayChangeOwnUsername(c, db) {
			c.JSON(http.StatusForbidden, gin.H{"error": ownUsernameDenied})
			return
		}

		// Authorization: a group admin can update a user if they admin ANY group the
		// target user belongs to. This intentionally differs from GroupAdminCreateUser
		// which requires admin of ALL specified groups. The update case is more
		// permissive because the user already exists in those groups — the group admin
		// is only modifying profile fields, not group assignments.
		// Users without groups can only be managed by site admins.
		//
		// A new email or username changes how the account signs in (password
		// resets go to the email), so that needs admin of ALL the target's groups.
		check := callerCanManageUser
		if changesSignIn(&user, req) {
			check = callerCanControlUser
		}
		if !check(c, db, &user, manageUserDenials{
			targetIsSiteAdmin: "Group admins cannot modify site admins",
			targetHasNoGroups: "Cannot update users with no group assignments. Please contact a site administrator.",
			noSharedGroup:     "You must be a site admin or group admin to update user information",
		}) {
			return
		}

		applyUserUpdate(ctx, db, c, &user, req)
	}
}

// ResendInvitation sends a new password setup email to a user who hasn't completed setup
func ResendInvitation(db *gorm.DB, emailService *email.Service) gin.HandlerFunc {
	return func(c *gin.Context) {
		ctx := c.Request.Context()
		db := middleware.GetDB(c, db)
		logger := middleware.GetLogger(c)
		userIDParam := c.Param("userId")

		// Parse and validate userID
		userIDInt, err := strconv.ParseUint(userIDParam, 10, 64)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid user ID"})
			return
		}

		// Get current user ID for authorization
		currentUserID, exists := c.Get("user_id")
		if !exists {
			c.JSON(http.StatusUnauthorized, gin.H{"error": "Unauthorized"})
			return
		}

		// Find the target user with their groups (GORM soft-delete filter excludes deleted users)
		var user models.User
		if err := db.Preload("Groups", activeGroupsPreload).First(&user, userIDInt).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				c.JSON(http.StatusNotFound, gin.H{"error": "User not found"})
			} else {
				c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to fetch user"})
			}
			return
		}

		// Authorization first: site admins can resend for anyone, group admins can resend for their group members
		if !callerCanManageUser(c, db, &user, manageUserDenials{
			targetIsSiteAdmin: "Group admins cannot resend invitations for site admins",
			targetHasNoGroups: "Cannot resend invitation for users with no group assignments. Please contact a site administrator.",
			noSharedGroup:     "You must be a site admin or group admin to resend invitations",
		}) {
			return
		}

		// Check if user has already completed setup (after auth to avoid leaking setup state)
		if !user.RequiresPasswordSetup {
			c.JSON(http.StatusBadRequest, gin.H{"error": "User has already set up their account. Use password reset instead."})
			return
		}

		// Check if email service is configured (after auth to avoid leaking config state)
		if !emailService.IsConfigured() {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Email service is not configured. Cannot send invitation."})
			return
		}

		// Generate new setup token
		setupToken, err := generateSecureToken()
		if err != nil {
			logger.Error("Failed to generate setup token", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to generate setup token"})
			return
		}

		// Hash the setup token before storing
		hashedSetupToken, err := auth.HashPassword(setupToken)
		if err != nil {
			logger.Error("Failed to hash setup token", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to process setup token"})
			return
		}

		// Send email before persisting token so a failed send doesn't invalidate the old token
		if err := emailService.SendPasswordSetupEmail(ctx, user.Email, user.Username, setupToken); err != nil {
			logger.Error("Failed to send password setup email", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to send invitation email. Please try again."})
			return
		}

		// Email sent successfully — now persist the new token (invalidates old token)
		expiry := time.Now().Add(SetupTokenExpiry)
		if err := db.Model(&user).Updates(map[string]interface{}{
			"setup_token":        hashedSetupToken,
			"setup_token_lookup": setupToken[:TokenLookupPrefixLength],
			"setup_token_expiry": expiry,
		}).Error; err != nil {
			logger.Error("Failed to update user with setup token", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Invitation email was sent but the link cannot be activated. Please try again."})
			return
		}

		logger.WithFields(map[string]interface{}{
			"user_id":   user.ID,
			"resent_by": currentUserID,
			"expiry":    expiry,
		}).Info("Invitation resent successfully")

		c.JSON(http.StatusOK, gin.H{
			"message": fmt.Sprintf("Invitation email has been resent to %s. The link will expire in %d days.", user.Email, int(SetupTokenExpiry.Hours()/24)),
		})
	}
}

// UnlockUserAccount clears the account lockout for a user (site admins and group admins).
// Group admins may only unlock regular volunteers in their groups; they cannot unlock
// site admins or other group admins.
func UnlockUserAccount(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		ctx := c.Request.Context()
		db := middleware.GetDB(c, db)
		logger := middleware.GetLogger(c)
		userIDParam := c.Param("userId")

		// Parse and validate userId
		userIDInt, err := strconv.ParseUint(userIDParam, 10, 64)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid user ID"})
			return
		}

		// Get current (acting) user ID from auth context
		currentUserIDRaw, exists := c.Get("user_id")
		if !exists {
			c.JSON(http.StatusUnauthorized, gin.H{"error": "Unauthorized"})
			return
		}
		currentUserID, ok := currentUserIDRaw.(uint)
		if !ok {
			c.JSON(http.StatusUnauthorized, gin.H{"error": "Unauthorized"})
			return
		}

		// Prevent self-unlock — a locked user wouldn't have a valid session, but block
		// explicitly to avoid any edge case with long-lived tokens.
		if currentUserID == uint(userIDInt) {
			c.JSON(http.StatusForbidden, gin.H{"error": "You cannot unlock your own account"})
			return
		}

		// Load target user with groups for authz checks.
		// Use Unscoped so we can distinguish a deleted user from a never-existing one.
		// Use conditional Preload to exclude soft-deleted groups.
		var user models.User
		if err := db.Unscoped().Preload("Groups", activeGroupsPreload).First(&user, userIDInt).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				c.JSON(http.StatusNotFound, gin.H{"error": "User not found"})
			} else {
				c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to fetch user"})
			}
			return
		}
		if user.DeletedAt.Valid {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Cannot unlock a deleted account"})
			return
		}

		// Authorization
		if !callerCanManageUser(c, db, &user, manageUserDenials{
			targetIsSiteAdmin: "Group admins cannot unlock site admin accounts",
			targetHasNoGroups: "Cannot unlock users with no group assignments. Please contact a site administrator.",
			noSharedGroup:     "You can only unlock accounts of volunteers in your groups",
		}) {
			return
		}

		// End the lockout, and clear what the user list shows of it
		err = clearLoginAttempts(db, user.Username)
		if err == nil {
			err = db.Model(&user).Updates(map[string]interface{}{
				"locked_until":          nil,
				"failed_login_attempts": 0,
			}).Error
		}
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to unlock account"})
			return
		}
		user.LockedUntil = nil
		user.FailedLoginAttempts = 0

		// Audit log
		logging.LogAccountUnlocked(ctx, user.ID, user.Username, currentUserID, c.ClientIP())
		logger.WithFields(map[string]interface{}{
			"target_user_id": user.ID,
			"unlocked_by":    currentUserID,
		}).Info("Account unlocked successfully")

		c.JSON(http.StatusOK, gin.H{
			"message": fmt.Sprintf("Account for %s has been unlocked", user.Username),
			"user":    toAdminUserResponse(user),
		})
	}
}
