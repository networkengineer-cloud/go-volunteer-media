package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"math"
	"net/http"
	"net/http/httptest"
	"path"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/storage"
	"github.com/nfnt/resize"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// testPNG is a real picture, half of it transparent.
func testPNG(t *testing.T) []byte {
	t.Helper()
	picture := image.NewNRGBA(image.Rect(0, 0, 32, 16))
	for y := range 16 {
		for x := range 16 {
			picture.Set(x, y, color.NRGBA{B: 255, A: 255})
		}
	}
	var file bytes.Buffer
	require.NoError(t, png.Encode(&file, picture))
	return file.Bytes()
}

// Every upload has to leave a record that ServeImage can find: without one the
// upload succeeds and the picture is a 404. The postgres provider stores nothing
// itself either, so there the record has to hold the picture.
func TestUploadedImagesAreServed(t *testing.T) {
	uploads := map[string]func(*gorm.DB, storage.Provider) gin.HandlerFunc{
		"unlinked": UploadAnimalImageSimple,
		"gallery":  UploadAnimalImageToGallery,
		"group":    UploadGroupImage,
		"protocol": UploadProtocolImage,
	}
	providers := map[string]func(*gorm.DB) storage.Provider{
		"postgres": func(db *gorm.DB) storage.Provider { return storage.NewPostgresProvider(db) },
		"azure": func(*gorm.DB) storage.Provider {
			return &mockStorageProvider{ProviderName: storage.ProviderAzure, GetImageData: []byte("\xff\xd8\xffblob"), GetImageMime: "image/jpeg"}
		},
		"azure is down": func(*gorm.DB) storage.Provider {
			return &mockStorageProvider{ProviderName: storage.ProviderAzure, UploadImageErr: errors.New("down")}
		},
	}
	for uploadName, upload := range uploads {
		for providerName, newProvider := range providers {
			t.Run(uploadName+"/"+providerName, func(t *testing.T) {
				db := SetupTestDB(t)
				provider := newProvider(db)
				user := CreateTestUser(t, db, "admin", "admin@example.com", "password123", true)
				group := CreateTestGroup(t, db, "Dogs", "")
				animal := models.Animal{GroupID: group.ID, Name: "Rex"}
				require.NoError(t, db.Create(&animal).Error)

				w := httptest.NewRecorder()
				c, _ := gin.CreateTestContext(w)
				c.Request = createImageMultipartRequest(t, "image", "photo.png", testPNG(t))
				c.Params = gin.Params{{Key: "id", Value: fmt.Sprint(group.ID)}, {Key: "animalId", Value: fmt.Sprint(animal.ID)}}
				c.Set("user_id", user.ID)
				c.Set("is_admin", true)
				upload(db, provider)(c)
				require.Equal(t, http.StatusOK, w.Code, w.Body.String())
				var uploaded struct {
					URL      string `json:"url"`
					ImageURL string `json:"image_url"`
				}
				require.NoError(t, json.Unmarshal(w.Body.Bytes(), &uploaded))
				url := uploaded.URL + uploaded.ImageURL

				w = httptest.NewRecorder()
				c, _ = gin.CreateTestContext(w)
				c.Request = httptest.NewRequest(http.MethodGet, url, nil)
				c.Params = gin.Params{{Key: "uuid", Value: path.Base(url)}}
				ServeImage(db, provider)(c)
				assert.Equal(t, http.StatusOK, w.Code)
				assert.Equal(t, "image/jpeg", http.DetectContentType(w.Body.Bytes()))
			})
		}
	}
}

func TestIsUploadedImage(t *testing.T) {
	for url, want := range map[string]bool{
		"/api/images/6f1c2b7e-3d2a-4a56-9c1e-0b8f5a1d2c3e": true,
		"":                          false,
		"/api/images/":              false,
		"/api/images/../groups":     false,
		"https://example.com/a.jpg": false,
		"//example.com/api/images/6f1c2b7e-3d2a-4a56-9c1e-0b8f5a1d2c3e":       false,
		"https://example.com/api/images/6f1c2b7e-3d2a-4a56-9c1e-0b8f5a1d2c3e": false,
	} {
		assert.Equal(t, want, isUploadedImage(url), url)
	}
}

func TestProcessImage_TransparentBecomesWhite(t *testing.T) {
	processed, err := processImage(context.Background(), bytes.NewReader(testPNG(t)))
	require.NoError(t, err)
	picture, err := jpeg.Decode(bytes.NewReader(processed.data))
	require.NoError(t, err)
	r, g, b, _ := picture.At(28, 8).RGBA()
	assert.Greater(t, min(r, g, b)>>8, uint32(240), "the transparent half")
	r, _, b, _ = picture.At(4, 8).RGBA()
	assert.Less(t, r>>8, uint32(30), "the blue half")
	assert.Greater(t, b>>8, uint32(220), "the blue half")
}

// Resizing a light outline on a transparent background must not leave dark specks.
func TestProcessImage_TransparentEdgesStayLight(t *testing.T) {
	const size, center = 2400, 1200.0
	picture := image.NewNRGBA(image.Rect(0, 0, size, size))
	for y := range size {
		for x := range size {
			switch d := math.Hypot(float64(x)-center, float64(y)-center); {
			case d < 900:
				picture.SetNRGBA(x, y, color.NRGBA{A: 255})
			case d < 902:
				picture.SetNRGBA(x, y, color.NRGBA{R: 255, G: 255, B: 255, A: 255})
			}
		}
	}
	resized := resize.Resize(maxImageDimension, 0, picture, resize.Lanczos3)
	flat := onWhite(resized)
	scale := float64(size) / maxImageDimension
	dark := 0
	for y := range maxImageDimension {
		for x := range maxImageDimension {
			r, _, _, _ := flat.At(x, y).RGBA()
			if math.Hypot(float64(x)*scale-center, float64(y)*scale-center) > 904 && r>>8 < 128 {
				dark++
			}
		}
	}
	assert.Zero(t, dark)
}
