package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"path"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/storage"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// smallPNG returns a picture that is red on the left and transparent on the right.
func smallPNG(t *testing.T) []byte {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, 64, 64))
	for y := range 64 {
		for x := range 32 {
			img.Set(x, y, color.NRGBA{R: 200, A: 255})
		}
	}
	var b bytes.Buffer
	require.NoError(t, png.Encode(&b, img))
	return b.Bytes()
}

// blobStorage keeps what it is given, as Azure does.
type blobStorage struct {
	storage.Provider // the database one, which makes the IDs
	blobs            map[string][]byte
}

func (blobStorage) Name() string { return storage.ProviderAzure }

func (s blobStorage) UploadImage(ctx context.Context, data []byte, mimeType string, metadata map[string]string) (string, string, string, error) {
	url, id, ext, err := s.Provider.UploadImage(ctx, data, mimeType, metadata)
	s.blobs[id+ext] = data
	return url, id, ext, err
}

func (s blobStorage) UploadDocument(ctx context.Context, data []byte, mimeType, filename string) (string, string, string, error) {
	url, id, ext, err := s.Provider.UploadDocument(ctx, data, mimeType, filename)
	s.blobs[id+ext] = data
	return url, id, ext, err
}

func (s blobStorage) OpenImage(_ context.Context, id string) (*storage.Blob, error) {
	if data, ok := s.blobs[id]; ok {
		return storage.NewBlob(data, "image/jpeg"), nil
	}
	return nil, storage.ErrNotFound
}

func (s blobStorage) GetDocument(_ context.Context, id string) ([]byte, string, error) {
	if data, ok := s.blobs[id]; ok {
		return data, "application/pdf", nil
	}
	return nil, "", storage.ErrNotFound
}

// Whatever is uploaded must open again at the URL the upload answers with, with
// either kind of storage.
func TestUploads_CanBeOpened(t *testing.T) {
	pdf := append([]byte("%PDF-1.4\n"), bytes.Repeat([]byte("x"), 600)...)
	for _, provider := range []string{storage.ProviderPostgres, storage.ProviderAzure} {
		for name, upload := range map[string]struct {
			handler func(*gorm.DB, storage.Provider) gin.HandlerFunc
			field   string
			content []byte
		}{
			"group.png":    {UploadGroupImage, "image", smallPNG(t)},
			"protocol.png": {UploadProtocolImage, "image", smallPNG(t)},
			"animal.png":   {UploadAnimalImageToGallery, "image", smallPNG(t)},
			"simple.png":   {UploadAnimalImageSimple, "image", smallPNG(t)},
			"hero.png":     {UploadHeroImage, "image", smallPNG(t)},
			"document.pdf": {UploadAnimalProtocolDocument, "document", pdf},
		} {
			t.Run(provider+"/"+name, func(t *testing.T) {
				db := SetupTestDB(t)
				store := storage.Provider(storage.NewPostgresProvider(db))
				if provider == storage.ProviderAzure {
					store = blobStorage{store, map[string][]byte{}}
				}
				group := CreateTestGroup(t, db, "Dogs", "")
				user := CreateTestUser(t, db, "admin", "admin@example.com", "password123", true)
				animal := models.Animal{GroupID: group.ID, Name: "Rex"}
				require.NoError(t, db.Create(&animal).Error)

				router := gin.New()
				router.Use(func(c *gin.Context) {
					c.Set("user_id", user.ID)
					c.Set("is_admin", true)
				})
				router.POST("/groups/:id/animals/:animalId", upload.handler(db, store))
				router.GET("/api/images/:uuid", ServeImage(db, store))
				router.GET("/api/documents/:uuid", ServeAnimalProtocolDocument(db, store))

				req := createImageMultipartRequest(t, upload.field, name, upload.content)
				req.URL.Path = fmt.Sprintf("/groups/%d/animals/%d", group.ID, animal.ID)
				w := httptest.NewRecorder()
				router.ServeHTTP(w, req)
				require.Contains(t, []int{http.StatusOK, http.StatusCreated}, w.Code, w.Body.String())
				var answer struct {
					URL      string `json:"url"`
					ImageURL string `json:"image_url"`
				}
				require.NoError(t, json.Unmarshal(w.Body.Bytes(), &answer))
				url := answer.URL + answer.ImageURL
				require.NotEmpty(t, path.Base(url))

				w = httptest.NewRecorder()
				router.ServeHTTP(w, httptest.NewRequest(http.MethodGet, url, nil))
				require.Equal(t, http.StatusOK, w.Code, "%s: %s", url, w.Body.String())
				body, err := io.ReadAll(w.Body)
				require.NoError(t, err)
				if upload.field == "document" {
					assert.Equal(t, pdf, body)
					return
				}
				_, _, err = image.Decode(bytes.NewReader(body))
				assert.NoError(t, err)
			})
		}
	}
}

// A logo keeps a light background, and metadata such as a photo's location isn't
// kept.
func TestProcessImage_TransparentBecomesWhite(t *testing.T) {
	processed, err := processImage(t.Context(), bytes.NewReader(smallPNG(t)))
	require.NoError(t, err)
	img, err := jpeg.Decode(bytes.NewReader(processed.data))
	require.NoError(t, err)
	r, g, b, _ := img.At(60, 32).RGBA()
	assert.Greater(t, min(r, g, b)>>8, uint32(240), "the transparent side")
	r, g, _, _ = img.At(4, 32).RGBA()
	assert.Greater(t, r>>8, uint32(180), "the red side")
	assert.Less(t, g>>8, uint32(30), "the red side")
}
