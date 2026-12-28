package handlers

import (
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/authz"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/middleware"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"gorm.io/gorm"
)

type CommentTagRequest struct {
	Name  string `json:"name" binding:"required"`
	Color string `json:"color"`
}

// freeCommentTagName does for the tags of notes what freeAnimalTagName does.
func freeCommentTagName(tx *gorm.DB, groupID uint, name string) error {
	var ids []uint
	if err := tx.Unscoped().Model(&models.CommentTag{}).
		Where("group_id = ? AND name = ? AND deleted_at IS NOT NULL", groupID, name).
		Pluck("id", &ids).Error; err != nil || len(ids) == 0 {
		return err
	}
	if err := tx.Exec("DELETE FROM animal_comment_tags WHERE comment_tag_id IN ?", ids).Error; err != nil {
		return err
	}
	return tx.Unscoped().Delete(&models.CommentTag{}, ids).Error
}

// GetCommentTags returns all comment tags for a specific group
// Route: GET /api/groups/:id/comment-tags
func GetCommentTags(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		groupID := c.Param("id")

		// Check access - user must be member of the group
		if !callerCan(c, db, authz.ViewGroup, groupID) {
			c.JSON(http.StatusForbidden, gin.H{"error": "Access denied"})
			return
		}

		var tags []models.CommentTag
		if err := db.Where("group_id = ?", groupID).Order("is_system DESC, name ASC").Find(&tags).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to fetch tags"})
			return
		}
		c.JSON(http.StatusOK, tags)
	}
}

// CreateCommentTag creates a new comment tag for a specific group (group admin or site admin only)
// Route: POST /api/groups/:id/comment-tags
func CreateCommentTag(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		groupID := c.Param("id")

		// Check group admin access
		if !callerCan(c, db, authz.ManageContent, groupID) {
			c.JSON(http.StatusForbidden, gin.H{"error": "Only group admins can create tags"})
			return
		}

		var req CommentTagRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": formatValidationError(err)})
			return
		}

		groupIDUint, err := strconv.ParseUint(groupID, 10, 32)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid group ID"})
			return
		}

		tag := models.CommentTag{
			GroupID:  uint(groupIDUint),
			Name:     req.Name,
			Color:    req.Color,
			IsSystem: false, // Custom tags are never system tags
		}

		if tag.Color == "" {
			tag.Color = "#6b7280" // Default gray color
		}

		if err := db.Transaction(func(tx *gorm.DB) error {
			if err := freeCommentTagName(tx, tag.GroupID, tag.Name); err != nil {
				return err
			}
			return tx.Create(&tag).Error
		}); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to create tag"})
			return
		}

		c.JSON(http.StatusCreated, tag)
	}
}

// DeleteCommentTag deletes a comment tag (group admin or site admin only, cannot delete system tags)
// Route: DELETE /api/groups/:id/comment-tags/:tagId
func DeleteCommentTag(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		groupID := c.Param("id")
		tagID := c.Param("tagId")

		// Check group admin access
		if !callerCan(c, db, authz.ManageContent, groupID) {
			c.JSON(http.StatusForbidden, gin.H{"error": "Only group admins can delete tags"})
			return
		}

		// Ensure the tag belongs to this group
		var tag models.CommentTag
		if err := db.Where("id = ? AND group_id = ?", tagID, groupID).First(&tag).Error; err != nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "Tag not found in this group"})
			return
		}

		if tag.IsSystem {
			c.JSON(http.StatusForbidden, gin.H{"error": "Cannot delete system tags"})
			return
		}

		if err := db.Delete(&tag).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to delete tag"})
			return
		}

		c.JSON(http.StatusOK, gin.H{"message": "Tag deleted successfully"})
	}
}
