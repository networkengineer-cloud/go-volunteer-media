package handlers

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/embedding"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/maintenance"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// jsonb gives the list back in its own text form, which the cleanup searches.
func TestNoteImagesPostgres(t *testing.T) {
	tx := openSearchTestPostgres(t).Begin()
	require.NoError(t, tx.Error)
	defer tx.Rollback()

	unique := time.Now().UnixNano()
	group := models.Group{Name: fmt.Sprintf("NoteImages-%d", unique)}
	require.NoError(t, tx.Create(&group).Error)
	user := models.User{Username: fmt.Sprintf("noteimages-%d", unique), Email: fmt.Sprintf("noteimages-%d@example.com", unique), Password: "x"}
	require.NoError(t, tx.Create(&user).Error)
	animal := models.Animal{GroupID: group.ID, Name: "Buddy", Species: "Dog", Status: "available"}
	require.NoError(t, tx.Create(&animal).Error)

	first := fmt.Sprintf("/api/images/first-%d", unique)
	second := fmt.Sprintf("/api/images/second-%d", unique)
	for _, url := range []string{first, second} {
		require.NoError(t, tx.Create(&models.AnimalImage{UserID: user.ID, ImageURL: url, CreatedAt: time.Now().AddDate(0, 0, -30)}).Error)
	}
	note := models.AnimalComment{AnimalID: animal.ID, UserID: user.ID, ImageURL: first, ImageURLs: models.ImageList{first, second}}
	require.NoError(t, tx.Create(&note).Error)
	plain := models.AnimalComment{AnimalID: animal.ID, UserID: user.ID, Content: "No photos"}
	require.NoError(t, tx.Create(&plain).Error)

	var read models.AnimalComment
	require.NoError(t, tx.First(&read, note.ID).Error)
	assert.Equal(t, note.ImageURLs, read.ImageURLs)
	var isNull bool
	require.NoError(t, tx.Raw("SELECT image_urls IS NULL FROM animal_comments WHERE id = ?", plain.ID).Scan(&isNull).Error)
	assert.True(t, isNull)

	kept := func() (n int64) {
		require.NoError(t, tx.Model(&models.AnimalImage{}).Where("image_url IN ?", []string{first, second}).Count(&n).Error)
		return n
	}
	_, err := maintenance.CleanupOrphanedImages(tx, 7)
	require.NoError(t, err)
	assert.Equal(t, int64(2), kept())

	require.NoError(t, tx.Delete(&note).Error)
	_, err = maintenance.CleanupOrphanedImages(tx, 7)
	require.NoError(t, err)
	assert.Equal(t, int64(0), kept())

	// A note with photos only has nothing to embed, and emptying one drops the
	// vector of its old text.
	photos := models.AnimalComment{AnimalID: animal.ID, UserID: user.ID, ImageURL: first}
	require.NoError(t, tx.Create(&photos).Error)
	require.NoError(t, embedCommentNow(tx, &embedding.StubEmbedder{}, photos))
	require.NoError(t, embedCommentNow(tx, &embedding.StubEmbedder{}, plain))
	embedded := func(id uint) (ok bool) {
		require.NoError(t, tx.Raw("SELECT embedding IS NOT NULL FROM animal_comments WHERE id = ?", id).Scan(&ok).Error)
		return ok
	}
	assert.False(t, embedded(photos.ID))
	require.True(t, embedded(plain.ID))
	require.NoError(t, tx.Create(&models.UserGroup{UserID: user.ID, GroupID: group.ID}).Error)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodPut, "/", strings.NewReader(fmt.Sprintf(`{"content":"","image_urls":[%q]}`, noteImage(1))))
	c.Request.Header.Set("Content-Type", "application/json")
	c.Set("user_id", user.ID)
	c.Params = gin.Params{
		{Key: "id", Value: fmt.Sprint(group.ID)}, {Key: "animalId", Value: fmt.Sprint(animal.ID)}, {Key: "commentId", Value: fmt.Sprint(plain.ID)},
	}
	UpdateAnimalComment(tx, &embedding.StubEmbedder{})(c)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	assert.False(t, embedded(plain.ID))
}
