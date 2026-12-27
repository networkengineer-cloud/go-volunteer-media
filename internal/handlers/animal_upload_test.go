package handlers

import (
	"bytes"
	"encoding/json"
	"image"
	"image/png"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"path"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/storage"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// The postgres provider stores nothing itself, so the handler has to.
func TestUploadAnimalImageSimple_ServesWhatWasUploaded(t *testing.T) {
	db := SetupTestDB(t)
	require.NoError(t, db.AutoMigrate(&models.AnimalImage{}))
	provider := storage.NewPostgresProvider(db)
	user := CreateTestUser(t, db, "vol", "vol@example.com", "password123", false)

	var form bytes.Buffer
	mw := multipart.NewWriter(&form)
	file, err := mw.CreateFormFile("image", "photo.png")
	require.NoError(t, err)
	require.NoError(t, png.Encode(file, image.NewRGBA(image.Rect(0, 0, 2, 2))))
	require.NoError(t, mw.Close())

	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodPost, "/", &form)
	c.Request.Header.Set("Content-Type", mw.FormDataContentType())
	c.Set("user_id", user.ID)
	UploadAnimalImageSimple(db, provider)(c)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	var uploaded struct{ URL string }
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &uploaded))

	w = httptest.NewRecorder()
	c, _ = gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodGet, uploaded.URL, nil)
	c.Params = gin.Params{{Key: "uuid", Value: path.Base(uploaded.URL)}}
	ServeImage(db, provider)(c)
	assert.Equal(t, http.StatusOK, w.Code)
	assert.Equal(t, "image/jpeg", http.DetectContentType(w.Body.Bytes()))
}
