package handlers

import (
	"bytes"
	"context"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/storage"
)

// slowStorage runs during while a document is being uploaded or deleted.
type slowStorage struct {
	storage.Provider
	during func()
}

func (slowStorage) Name() string { return "azure" }
func (s slowStorage) UploadDocument(context.Context, []byte, string, string) (string, string, string, error) {
	s.during()
	return "/api/documents/abc", "abc", ".pdf", nil
}
func (s slowStorage) DeleteDocument(context.Context, string) error {
	s.during()
	return nil
}

// Storing or deleting a file takes a while; an edit made meanwhile must survive.
func TestProtocolDocument_KeepsEditsMadeMeanwhile(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "admin", "admin@example.com", true)
	animal := createTestAnimal(t, db, group.ID, "Rex", "Dog")

	var form bytes.Buffer
	mw := multipart.NewWriter(&form)
	part, _ := mw.CreateFormFile("document", "plan.pdf")
	_, _ = part.Write([]byte("%PDF-1.4\n" + string(bytes.Repeat([]byte("x"), 600)) + "\n%%EOF"))
	_ = mw.Close()

	for _, step := range []struct {
		method, status, wantURL string
		body                    *bytes.Buffer
	}{
		{"POST", "under_vet_care", "/api/documents/abc", &form},
		{"DELETE", "foster", "", &bytes.Buffer{}},
	} {
		provider := slowStorage{during: func() {
			db.Model(&models.Animal{}).Where("id = ?", animal.ID).Update("status", step.status)
		}}
		handler := map[string]gin.HandlerFunc{
			"POST": UploadAnimalProtocolDocument(db, provider), "DELETE": DeleteAnimalProtocolDocument(db, provider),
		}[step.method]
		c, w := setupAnimalTestContext(user.ID, true)
		c.Params = gin.Params{{Key: "id", Value: fmt.Sprint(group.ID)}, {Key: "animalId", Value: fmt.Sprint(animal.ID)}}
		c.Request = httptest.NewRequest(step.method, "/", step.body)
		c.Request.Header.Set("Content-Type", mw.FormDataContentType())
		handler(c)
		if w.Code != http.StatusOK {
			t.Fatalf("%s: %d %s", step.method, w.Code, w.Body)
		}
		var got models.Animal
		if err := db.First(&got, animal.ID).Error; err != nil {
			t.Fatal(err)
		}
		if got.Status != step.status || got.ProtocolDocumentURL != step.wantURL || (got.ProtocolDocumentSize != 0) != (step.wantURL != "") {
			t.Errorf("%s: got status %s and document %q (%d bytes)", step.method, got.Status, got.ProtocolDocumentURL, got.ProtocolDocumentSize)
		}
	}
}
