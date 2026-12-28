package handlers

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func sendTag(db *gorm.DB, handler func(*gorm.DB) gin.HandlerFunc, tagID uint, body any) *httptest.ResponseRecorder {
	return sendTagAs(db, handler, 1, 1, tagID, body)
}

func sendTagAs(db *gorm.DB, handler func(*gorm.DB) gin.HandlerFunc, userID, groupID, tagID uint, body any) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	data, _ := json.Marshal(body)
	c.Request = httptest.NewRequest(http.MethodPost, "/", bytes.NewReader(data))
	c.Request.Header.Set("Content-Type", "application/json")
	c.Params = gin.Params{{Key: "id", Value: fmt.Sprint(groupID)}, {Key: "tagId", Value: fmt.Sprint(tagID)}}
	c.Set("user_id", userID)
	c.Set("is_admin", true)
	handler(db)(c)
	return w
}

// How many animals or notes still point to a tag. Postgres doesn't delete one
// for good while there are any, but SQLite does.
func linksTo(t *testing.T, db *gorm.DB, table, column string, tagID uint) (count int64) {
	t.Helper()
	require.NoError(t, db.Table(table).Where(column+" = ?", tagID).Count(&count).Error)
	return count
}

func TestAnimalTagName_CanBeUsedAgain(t *testing.T) {
	gin.SetMode(gin.TestMode)
	db := setupAnimalTagTestDB(t)
	var friendly models.AnimalTag
	require.NoError(t, db.Where("name = ?", "friendly").First(&friendly).Error)
	animal := models.Animal{GroupID: 1, Name: "Rex", Tags: []models.AnimalTag{friendly}}
	require.NoError(t, db.Create(&animal).Error)
	tagsOfRex := func() []models.AnimalTag {
		var rex models.Animal
		require.NoError(t, db.Preload("Tags").First(&rex, animal.ID).Error)
		return rex.Tags
	}
	body := func(name string) AnimalTagRequest {
		return AnimalTagRequest{Name: name, Category: "behavior", Color: "#22c55e"}
	}

	// One that is in use stays, and so does its name.
	require.Equal(t, http.StatusInternalServerError, sendTag(db, CreateAnimalTag, 0, body("friendly")).Code)
	require.Len(t, tagsOfRex(), 1)

	require.Equal(t, http.StatusOK, sendTag(db, DeleteAnimalTag, friendly.ID, nil).Code)
	created := sendTag(db, CreateAnimalTag, 0, body("friendly"))
	require.Equal(t, http.StatusCreated, created.Code, created.Body.String())
	require.Empty(t, tagsOfRex(), "the new tag must not appear on animals that had the old one")
	require.Zero(t, linksTo(t, db, "animal_animal_tags", "animal_tag_id", friendly.ID))

	// Also as the new name of another tag.
	var again, walker models.AnimalTag
	require.NoError(t, db.Where("name = ?", "friendly").First(&again).Error)
	require.NoError(t, db.Where("name = ?", "needs-walker").First(&walker).Error)
	require.Equal(t, http.StatusOK, sendTag(db, DeleteAnimalTag, again.ID, nil).Code)
	renamed := sendTag(db, UpdateAnimalTag, walker.ID, body("friendly"))
	require.Equal(t, http.StatusOK, renamed.Code, renamed.Body.String())
}

func TestCommentTagName_CanBeUsedAgain(t *testing.T) {
	gin.SetMode(gin.TestMode)
	db := setupCommentTagTestDB(t)
	require.NoError(t, db.AutoMigrate(&models.Animal{}, &models.AnimalComment{}))
	var urgent models.CommentTag
	require.NoError(t, db.Where("name = ?", "urgent").First(&urgent).Error)
	note := models.AnimalComment{AnimalID: 1, UserID: 1, Content: "Limps", Tags: []models.CommentTag{urgent}}
	require.NoError(t, db.Create(&note).Error)

	require.Equal(t, http.StatusOK, sendTag(db, DeleteCommentTag, urgent.ID, nil).Code)
	created := sendTag(db, CreateCommentTag, 0, CommentTagRequest{Name: "urgent", Color: "#ef4444"})
	require.Equal(t, http.StatusCreated, created.Code, created.Body.String())

	var after models.AnimalComment
	require.NoError(t, db.Preload("Tags").First(&after, note.ID).Error)
	require.Empty(t, after.Tags, "the new tag must not appear on notes that had the old one")
	require.Zero(t, linksTo(t, db, "animal_comment_tags", "comment_tag_id", urgent.ID))
}
