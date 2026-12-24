//go:build ignore

// Semgrep rule fixture for go-handler-conventions.yaml — never compiled.

package handlers

import (
	"net/http"
	"os"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"

	"github.com/networkengineer-cloud/go-volunteer-media/internal/authz"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/middleware"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
)

func GoodHandler(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		// ok: handler-reassigns-shared-db
		db = db.Where("group_id = ?", 1)
		var n int64
		db.Model(nil).Count(&n)
		c.JSON(http.StatusOK, n)
	}
}

func ReassignsSharedDB(db *gorm.DB) gin.HandlerFunc {
	// ruleid: handler-missing-request-scoped-db
	return func(c *gin.Context) {
		// ruleid: handler-reassigns-shared-db
		db = db.Where("group_id = ?", 1)
		var n int64
		db.Model(nil).Count(&n)
	}
}

func MissingGetDB(db *gorm.DB) gin.HandlerFunc {
	// ruleid: handler-missing-request-scoped-db
	return func(c *gin.Context) {
		var n int64
		db.Model(nil).Count(&n)
	}
}

func MissingGetDBPassesDB(db *gorm.DB) gin.HandlerFunc {
	// ruleid: handler-missing-request-scoped-db
	return func(c *gin.Context) {
		if !callerCan(c, db, authz.ViewGroup, "1") {
			return
		}
	}
}

func ScopedUnderAnotherName(db *gorm.DB) gin.HandlerFunc {
	// ok: handler-missing-request-scoped-db
	return func(c *gin.Context) {
		dbCtx := middleware.GetDB(c, db)
		dbCtx.Model(nil)
		go func() { db.Model(nil) }()
	}
}

func NoDBUse(db *gorm.DB) gin.HandlerFunc {
	// ok: handler-missing-request-scoped-db
	return func(c *gin.Context) {
		c.Status(http.StatusNoContent)
	}
}

func LeaksError(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		if err := db.Error; err != nil {
			// ruleid: internal-error-leaks-to-client
			respondInternalError(c, err.Error())
			// ruleid: internal-error-leaks-to-client
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			// ok: internal-error-leaks-to-client
			respondInternalError(c, "Failed to load")
			// ok: internal-error-leaks-to-client
			respondBadRequest(c, err.Error())
		}
	}
}

func WritesFiles(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		_ = db
		file, _ := c.FormFile("image")
		// ruleid: handler-writes-local-filesystem
		_ = c.SaveUploadedFile(file, "/tmp/x")
		// ruleid: handler-writes-local-filesystem
		_ = os.WriteFile("/tmp/y", nil, 0o600)
	}
}

func InlineRoleChecks(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		// ruleid: handler-inline-role-check
		isAdmin, _ := c.Get("is_admin")
		// ruleid: handler-inline-role-check
		_ = c.GetBool("is_admin")
		// ruleid: handler-inline-role-check
		_ = c.MustGet("is_admin")
		// ruleid: handler-inline-role-check
		_ = c.Value("is_admin")
		// ruleid: handler-inline-role-check
		if middleware.IsSiteAdmin(c) || middleware.GetIsAdmin(c) {
			_ = isAdmin
		}
		var userGroups []int
		// ruleid: handler-inline-role-check
		db.Where("user_id = ? AND is_group_admin = ?", 1, true).Find(&userGroups)
		// ruleid: handler-inline-role-check
		db.Joins("JOIN user_groups ON user_groups.user_id = users.id AND is_group_admin = true")
		// ok: handler-inline-role-check
		if !callerCan(c, db, authz.ManageAnimals, c.Param("id")) {
			c.Status(http.StatusForbidden)
		}
		// ok: handler-inline-role-check
		_ = authz.CallerRole(c, db, 1)
		// ok: handler-inline-role-check
		db.Where("group_id = ?", 1).Find(&userGroups)
		// ok: handler-inline-role-check
		db.Model(nil).Update("is_group_admin", true)
	}
}

type feedItem struct {
	ID uint `json:"id"`
	// ruleid: response-contains-raw-user
	User *models.User `json:"user,omitempty"`
	// ruleid: response-contains-raw-user
	Claimers []models.User `json:"claimers"`
	// ok: response-contains-raw-user
	Author *models.Author `json:"author,omitempty"`
	// ok: response-contains-raw-user
	Internal models.User `json:"-"`
	// ok: response-contains-raw-user
	caller *models.User
}

type embedsUser struct {
	// ruleid: response-contains-raw-user
	models.User
	Rank float64 `json:"rank"`
}

// ruleid: response-contains-raw-user
type plainUser models.User

func ReturnsUsers(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		var user models.User
		db.First(&user)
		var users []models.User
		db.Find(&users)
		// ruleid: response-contains-raw-user
		c.JSON(http.StatusOK, user)
		// ruleid: response-contains-raw-user
		c.JSON(http.StatusOK, users)
		// ruleid: response-contains-raw-user
		c.JSON(http.StatusOK, gin.H{"message": "Created", "user": user})
		// ok: response-contains-raw-user
		c.JSON(http.StatusOK, gin.H{"user": user.AsAuthor()})
		// ok: response-contains-raw-user
		c.JSON(http.StatusOK, gin.H{"user": toAccountResponse(user), "username": user.Username})
	}
}

func PathParamAsCondition(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		var user models.User
		userID := c.Param("userId")
		// ruleid: path-param-as-gorm-condition
		db.First(&user, userID)
		// ruleid: path-param-as-gorm-condition
		db.Preload("Groups").First(&user, c.Query("user"))
		// ruleid: path-param-as-gorm-condition
		if err := db.Delete(&models.Group{}, c.Param("id")).Error; err != nil {
			return
		}
		// ok: path-param-as-gorm-condition
		db.Where("id = ?", userID).First(&user)
		id, err := strconv.ParseUint(userID, 10, 32)
		if err != nil {
			return
		}
		// ok: path-param-as-gorm-condition
		db.First(&user, id)

		groupID := c.Param("id")
		if !callerCan(c, db, authz.ManageAnimals, groupID) {
			return
		}
		var group models.Group
		// ok: path-param-as-gorm-condition
		db.First(&group, groupID)
	}
}
