package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/storage"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// azureLikeStorage keeps what it is given, as Azure does.
type azureLikeStorage struct {
	storage.Provider // the database one, which makes the IDs
	blobs            map[string][]byte
}

func (azureLikeStorage) Name() string { return storage.ProviderAzure }

func (s azureLikeStorage) UploadImage(ctx context.Context, data []byte, mimeType string, metadata map[string]string) (string, string, string, error) {
	url, id, ext, err := s.Provider.UploadImage(ctx, data, mimeType, metadata)
	s.blobs[id+ext] = data
	return url, id, ext, err
}

func (s azureLikeStorage) UploadDocument(ctx context.Context, data []byte, mimeType, filename string) (string, string, string, error) {
	url, id, ext, err := s.Provider.UploadDocument(ctx, data, mimeType, filename)
	s.blobs[id+ext] = data
	return url, id, ext, err
}

func (s azureLikeStorage) OpenImage(_ context.Context, id string) (*storage.Blob, error) {
	if data, ok := s.blobs[id]; ok {
		return storage.NewBlob(data, "image/png"), nil
	}
	return nil, storage.ErrNotFound
}

func (s azureLikeStorage) GetDocument(_ context.Context, id string) ([]byte, string, error) {
	if data, ok := s.blobs[id]; ok {
		return data, "application/pdf", nil
	}
	return nil, "", storage.ErrNotFound
}

// What TestUploadedImagesAreServed checks for the other pictures: a protocol
// document and the hero image open again at the URL that the upload answers with.
func TestUploadedDocumentAndHeroImageAreServed(t *testing.T) {
	pdf := append([]byte("%PDF-1.4\n"), bytes.Repeat([]byte("x"), 600)...)
	providers := map[string]func(*gorm.DB) storage.Provider{
		"postgres": func(db *gorm.DB) storage.Provider { return storage.NewPostgresProvider(db) },
		"azure": func(db *gorm.DB) storage.Provider {
			return azureLikeStorage{storage.NewPostgresProvider(db), map[string][]byte{}}
		},
		"azure is down": func(*gorm.DB) storage.Provider {
			return &mockStorageProvider{ProviderName: storage.ProviderAzure, UploadDocumentErr: errors.New("down")}
		},
	}
	for providerName, newProvider := range providers {
		for _, file := range []struct {
			name, field string
			content     []byte
			upload      func(*gorm.DB, storage.Provider) gin.HandlerFunc
		}{
			{"protocol.pdf", "document", pdf, UploadAnimalProtocolDocument},
			{"hero.png", "image", testPNG(t), UploadHeroImage},
		} {
			if providerName == "azure is down" && file.field == "image" {
				continue // the hero image has no fallback, and the upload fails
			}
			t.Run(file.name+"/"+providerName, func(t *testing.T) {
				db := SetupTestDB(t)
				provider := newProvider(db)
				user := CreateTestUser(t, db, "admin", "admin@example.com", "password123", true)
				group := CreateTestGroup(t, db, "Dogs", "")
				animal := models.Animal{GroupID: group.ID, Name: "Rex"}
				require.NoError(t, db.Create(&animal).Error)

				router := gin.New()
				router.Use(func(c *gin.Context) {
					c.Set("user_id", user.ID)
					c.Set("is_admin", true)
				})
				router.POST("/groups/:id/animals/:animalId", file.upload(db, provider))
				router.GET("/api/images/:uuid", ServeImage(db, provider))
				router.GET("/api/documents/:uuid", ServeAnimalProtocolDocument(db, provider))

				req := createImageMultipartRequest(t, file.field, file.name, file.content)
				req.URL.Path = fmt.Sprintf("/groups/%d/animals/%d", group.ID, animal.ID)
				w := httptest.NewRecorder()
				router.ServeHTTP(w, req)
				require.Equal(t, http.StatusOK, w.Code, w.Body.String())
				var uploaded struct {
					URL string `json:"url"`
				}
				require.NoError(t, json.Unmarshal(w.Body.Bytes(), &uploaded))

				w = httptest.NewRecorder()
				router.ServeHTTP(w, httptest.NewRequest(http.MethodGet, uploaded.URL, nil))
				require.Equal(t, http.StatusOK, w.Code, "%s: %s", uploaded.URL, w.Body.String())
				assert.Equal(t, file.content, w.Body.Bytes())
			})
		}
	}
}
