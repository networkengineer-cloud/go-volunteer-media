package handlers

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/embedding"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func noteImage(i int) string {
	return fmt.Sprintf("/api/images/6f1c2b7e-3d2a-4a56-9c1e-%012d", i)
}

// sendNote calls handler as the test user on animal 1, and on noteID for edits.
func sendNote(t *testing.T, handler gin.HandlerFunc, noteID uint, body map[string]any) (int, models.AnimalComment, string) {
	t.Helper()
	data, err := json.Marshal(body)
	require.NoError(t, err)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodPost, "/", bytes.NewReader(data))
	c.Request.Header.Set("Content-Type", "application/json")
	c.Set("user_id", uint(1))
	c.Set("is_admin", false)
	c.Params = gin.Params{{Key: "id", Value: "1"}, {Key: "animalId", Value: "1"}, {Key: "commentId", Value: fmt.Sprint(noteID)}}
	handler(c)
	var note models.AnimalComment
	var failed struct{ Error string }
	if w.Code < http.StatusBadRequest {
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &note))
	} else {
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &failed))
	}
	return w.Code, note, failed.Error
}

// assertStoredImages checks what the database holds, which must be NULL rather
// than a list for a note with fewer than two images.
func assertStoredImages(t *testing.T, db *gorm.DB, noteID uint, images ...string) {
	t.Helper()
	var note models.AnimalComment
	require.NoError(t, db.First(&note, noteID).Error)
	first := ""
	if len(images) > 0 {
		first = images[0]
	}
	assert.Equal(t, first, note.ImageURL)
	if len(images) > 1 {
		assert.Equal(t, models.ImageList(images), note.ImageURLs)
		return
	}
	var isNull bool
	require.NoError(t, db.Raw("SELECT image_urls IS NULL FROM animal_comments WHERE id = ?", noteID).Scan(&isNull).Error)
	assert.True(t, isNull, "image_urls should be NULL")
}

func TestCreateAnimalComment_Images(t *testing.T) {
	gin.SetMode(gin.TestMode)
	db := setupAnimalCommentTestDB(t)
	create := CreateAnimalComment(db, &embedding.StubEmbedder{})

	t.Run("several, without repeats", func(t *testing.T) {
		code, note, _ := sendNote(t, create, 0, map[string]any{
			"content":    "A walk",
			"image_url":  noteImage(9),
			"image_urls": []string{noteImage(1), noteImage(2), noteImage(1)},
		})
		require.Equal(t, http.StatusCreated, code)
		assert.Equal(t, noteImage(1), note.ImageURL)
		assert.Equal(t, models.ImageList{noteImage(1), noteImage(2)}, note.ImageURLs)
		assertStoredImages(t, db, note.ID, noteImage(1), noteImage(2))
	})

	t.Run("one is stored as before", func(t *testing.T) {
		code, note, _ := sendNote(t, create, 0, map[string]any{"content": "A walk", "image_urls": []string{noteImage(1)}})
		require.Equal(t, http.StatusCreated, code)
		assert.Empty(t, note.ImageURLs)
		assertStoredImages(t, db, note.ID, noteImage(1))
	})

	t.Run("photos without text", func(t *testing.T) {
		code, note, _ := sendNote(t, create, 0, map[string]any{"image_urls": []string{noteImage(1), noteImage(2)}})
		require.Equal(t, http.StatusCreated, code)
		assert.Empty(t, note.Content)
		assertStoredImages(t, db, note.ID, noteImage(1), noteImage(2))
	})

	t.Run("one photo without text, from an older client", func(t *testing.T) {
		code, note, _ := sendNote(t, create, 0, map[string]any{"content": "", "image_url": noteImage(1)})
		require.Equal(t, http.StatusCreated, code)
		assertStoredImages(t, db, note.ID, noteImage(1))
	})

	var tooMany []string
	for i := range maxNoteImages + 1 {
		tooMany = append(tooMany, noteImage(i))
	}
	for _, tt := range []struct {
		name, want string
		body       map[string]any
	}{
		{"too many", "a note can have at most 10 images", map[string]any{"content": "n", "image_urls": tooMany}},
		{"external address", errImageNotUploaded, map[string]any{"content": "n", "image_urls": []string{noteImage(1), "https://example.com/a.jpg"}}},
		{"empty address", "an image address is empty", map[string]any{"content": "n", "image_urls": []string{noteImage(1), ""}}},
		{"nothing at all", "content is required", map[string]any{"content": ""}},
		{"empty list and no text", "content is required", map[string]any{"image_url": noteImage(1), "image_urls": []string{}}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			code, _, message := sendNote(t, create, 0, tt.body)
			assert.Equal(t, http.StatusBadRequest, code)
			assert.Equal(t, tt.want, message)
		})
	}

	t.Run("ten are allowed", func(t *testing.T) {
		code, _, _ := sendNote(t, create, 0, map[string]any{"image_urls": tooMany[:maxNoteImages]})
		assert.Equal(t, http.StatusCreated, code)
	})
}

func TestUpdateAnimalComment_Images(t *testing.T) {
	gin.SetMode(gin.TestMode)
	const external = "https://example.com/old.jpg"
	a, b, c := noteImage(1), noteImage(2), noteImage(3)

	for _, tt := range []struct {
		name   string
		before []string
		body   map[string]any
		status int
		after  []string
	}{
		{"older client keeps the first", []string{a, b}, map[string]any{"content": "n", "image_url": a}, http.StatusOK, []string{a, b}},
		{"older client replaces the first", []string{a, b}, map[string]any{"content": "n", "image_url": c}, http.StatusOK, []string{c, b}},
		{"older client picks a later one", []string{a, b}, map[string]any{"content": "n", "image_url": b}, http.StatusOK, []string{b}},
		{"older client removes the first", []string{a, b, c}, map[string]any{"content": "n", "image_url": ""}, http.StatusOK, []string{b, c}},
		{"older client removes the only one", []string{a}, map[string]any{"content": "n", "image_url": ""}, http.StatusOK, nil},
		{"older client keeps an external one", []string{external}, map[string]any{"content": "n", "image_url": external}, http.StatusOK, []string{external}},
		{"older client sends a new external one", []string{a, b}, map[string]any{"content": "n", "image_url": external}, http.StatusBadRequest, []string{a, b}},
		{"full list", []string{a, b}, map[string]any{"content": "n", "image_url": a, "image_urls": []string{c, a}}, http.StatusOK, []string{c, a}},
		{"empty list", []string{a, b}, map[string]any{"content": "n", "image_url": a, "image_urls": []string{}}, http.StatusOK, nil},
		{"empty list and no text", []string{a, b}, map[string]any{"image_urls": []string{}}, http.StatusBadRequest, []string{a, b}},
		{"text removed, photos stay", []string{a, b}, map[string]any{"content": "", "image_url": a}, http.StatusOK, []string{a, b}},
		{"external one kept in a list", []string{external}, map[string]any{"content": "n", "image_urls": []string{a, external}}, http.StatusOK, []string{a, external}},
		{"new external one in a list", []string{a}, map[string]any{"content": "n", "image_urls": []string{a, external}}, http.StatusBadRequest, []string{a}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			db := setupAnimalCommentTestDB(t)
			require.NoError(t, db.AutoMigrate(&models.CommentHistory{}))
			note := models.AnimalComment{AnimalID: 1, UserID: 1, Content: "Before", ImageURL: tt.before[0]}
			if len(tt.before) > 1 {
				note.ImageURLs = tt.before
			}
			require.NoError(t, db.Create(&note).Error)

			code, updated, _ := sendNote(t, UpdateAnimalComment(db, &embedding.StubEmbedder{}), note.ID, tt.body)
			require.Equal(t, tt.status, code)
			assertStoredImages(t, db, note.ID, tt.after...)

			var history []models.CommentHistory
			require.NoError(t, db.Find(&history).Error)
			if code != http.StatusOK {
				assert.Empty(t, history)
				return
			}
			if len(tt.after) < 2 {
				assert.Empty(t, updated.ImageURLs)
			}
			require.Len(t, history, 1)
			assert.Equal(t, note.ImageURL, history[0].ImageURL)
			assert.Equal(t, note.ImageURLs, history[0].ImageURLs)
		})
	}
}

func TestGetGroupActivityFeed_NoteImages(t *testing.T) {
	gin.SetMode(gin.TestMode)
	db := setupActivityFeedTestDB(t)
	images := models.ImageList{noteImage(1), noteImage(2)}
	require.NoError(t, db.Create(&models.AnimalComment{AnimalID: 1, UserID: 1, ImageURL: images[0], ImageURLs: images}).Error)

	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodGet, "/?type=comments", nil)
	c.Set("user_id", uint(1))
	c.Set("is_admin", false)
	c.Params = gin.Params{{Key: "id", Value: "1"}}
	GetGroupActivityFeed(db)(c)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())

	var feed struct{ Items []ActivityItem }
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &feed))
	var got []models.ImageList
	for _, item := range feed.Items {
		if len(item.ImageURLs) > 0 {
			got = append(got, item.ImageURLs)
		}
	}
	assert.Equal(t, []models.ImageList{images}, got)
}

func TestDeleteAnimalImage_TakesItOutOfNotes(t *testing.T) {
	gin.SetMode(gin.TestMode)
	db := setupAnimalCommentTestDB(t)
	animalID := uint(1)
	image := models.AnimalImage{AnimalID: &animalID, UserID: 1, ImageURL: noteImage(1)}
	require.NoError(t, db.Create(&image).Error)

	add := func(content string, images ...string) uint {
		note := models.AnimalComment{AnimalID: animalID, UserID: 1, Content: content}
		storeNoteImages(&note, images)
		require.NoError(t, db.Create(&note).Error)
		return note.ID
	}
	first := add("", noteImage(1), noteImage(2), noteImage(3))
	later := add("", noteImage(2), noteImage(1))
	withText := add("A walk", noteImage(1))
	only := add("", noteImage(1))
	other := add("", noteImage(2))
	rated := models.AnimalComment{AnimalID: animalID, UserID: 1, ImageURL: noteImage(1), Metadata: &models.SessionMetadata{SessionRating: 4}}
	require.NoError(t, db.Create(&rated).Error)
	elsewhere := models.AnimalComment{AnimalID: 2, UserID: 1, ImageURL: noteImage(1)}
	require.NoError(t, db.Create(&elsewhere).Error)
	var before models.AnimalComment
	require.NoError(t, db.First(&before, withText).Error)

	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodDelete, "/", nil)
	c.Set("user_id", uint(1))
	c.Params = gin.Params{{Key: "id", Value: "1"}, {Key: "animalId", Value: "1"}, {Key: "imageId", Value: fmt.Sprint(image.ID)}}
	DeleteAnimalImage(db, &mockStorageProvider{ProviderName: "postgres"})(c)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())

	assertStoredImages(t, db, first, noteImage(2), noteImage(3))
	assertStoredImages(t, db, later, noteImage(2))
	assertStoredImages(t, db, withText)
	assertStoredImages(t, db, other, noteImage(2))
	assertStoredImages(t, db, rated.ID)
	assertStoredImages(t, db, elsewhere.ID, noteImage(1)) // another animal's note
	assert.ErrorIs(t, db.First(&models.AnimalComment{}, only).Error, gorm.ErrRecordNotFound, "nothing is left of a note with only that image")

	var after models.AnimalComment
	require.NoError(t, db.First(&after, withText).Error)
	assert.False(t, after.IsEdited)
	assert.Equal(t, before.UpdatedAt, after.UpdatedAt)
}

// A form that was open while an image was deleted still sends it.
func TestAnimalComment_DeletedImageDoesNotComeBack(t *testing.T) {
	gin.SetMode(gin.TestMode)
	db := setupAnimalCommentTestDB(t)
	animalID := uint(1)
	image := models.AnimalImage{AnimalID: &animalID, UserID: 1, ImageURL: noteImage(1)}
	require.NoError(t, db.Create(&image).Error)
	require.NoError(t, db.Delete(&image).Error)
	update := UpdateAnimalComment(db, &embedding.StubEmbedder{})

	for name, body := range map[string]map[string]any{
		"list":         {"content": "n", "image_urls": []string{noteImage(1), noteImage(2)}},
		"older client": {"content": "n", "image_url": noteImage(1)},
	} {
		t.Run(name, func(t *testing.T) {
			note := models.AnimalComment{AnimalID: animalID, UserID: 1, Content: "n", ImageURL: noteImage(2)}
			require.NoError(t, db.Create(&note).Error)
			code, _, message := sendNote(t, update, note.ID, body)
			require.Equal(t, http.StatusOK, code, message)
			assertStoredImages(t, db, note.ID, noteImage(2))
		})
	}

	code, note, message := sendNote(t, CreateAnimalComment(db, &embedding.StubEmbedder{}), 0,
		map[string]any{"content": "new", "image_urls": []string{noteImage(1), noteImage(3)}})
	require.Equal(t, http.StatusCreated, code, message)
	assertStoredImages(t, db, note.ID, noteImage(3))
}
