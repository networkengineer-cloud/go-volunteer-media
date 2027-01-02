package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/embedding"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"go.opentelemetry.io/otel"
	sdkmetric "go.opentelemetry.io/otel/sdk/metric"
	"go.opentelemetry.io/otel/sdk/metric/metricdata"
	"gorm.io/gorm"
)

// animalListItem is the minimal shape of a GetAnimals response entry used across tests.
type animalListItem struct {
	ID         uint   `json:"id"`
	Name       string `json:"name"`
	ImageCount *int   `json:"image_count"`
	VideoCount *int   `json:"video_count"`
}

// TestGetAnimals_Success tests successful retrieval of animals
func TestGetAnimals_Success(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "testuser", "test@example.com", false)

	// Create test animals
	createTestAnimal(t, db, group.ID, "Rex", "Dog")
	createTestAnimal(t, db, group.ID, "Fluffy", "Cat")

	c, w := setupAnimalTestContext(user.ID, false)
	c.Params = gin.Params{{Key: "id", Value: fmt.Sprintf("%d", group.ID)}}
	c.Request = httptest.NewRequest("GET", fmt.Sprintf("/api/v1/groups/%d/animals", group.ID), nil)

	handler := GetAnimals(db)
	handler(c)

	if w.Code != http.StatusOK {
		t.Errorf("Expected status %d, got %d. Body: %s", http.StatusOK, w.Code, w.Body.String())
	}

	var animals []animalListItem
	if err := json.Unmarshal(w.Body.Bytes(), &animals); err != nil {
		t.Fatalf("Failed to unmarshal response: %v", err)
	}

	if len(animals) != 2 {
		t.Errorf("Expected 2 animals, got %d", len(animals))
	}
}

// TestGetAnimals_StatusFilter tests filtering animals by status
func TestGetAnimals_StatusFilter(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "testuser", "test@example.com", false)

	// Create animals with different statuses
	animal1 := createTestAnimal(t, db, group.ID, "Rex", "Dog")
	animal1.Status = "available"
	db.Save(animal1)

	animal2 := createTestAnimal(t, db, group.ID, "Fluffy", "Cat")
	animal2.Status = "foster"
	db.Save(animal2)

	animal3 := createTestAnimal(t, db, group.ID, "Max", "Dog")
	animal3.Status = "bite_quarantine"
	db.Save(animal3)

	animal4 := createTestAnimal(t, db, group.ID, "Bella", "Cat")
	animal4.Status = "under_vet_care"
	db.Save(animal4)

	animal5 := createTestAnimal(t, db, group.ID, "Spot", "Dog")
	animal5.Status = "archived"
	db.Save(animal5)

	animal6 := createTestAnimal(t, db, group.ID, "Buddy", "Dog")
	animal6.Status = "under_behavior_mod"
	db.Save(animal6)

	tests := []struct {
		name          string
		statusQuery   string
		expectedCount int
	}{
		{
			name:          "default filter (available, bite_quarantine, under_vet_care, and under_behavior_mod)",
			statusQuery:   "",
			expectedCount: 4, // available, bite_quarantine, under_vet_care, and under_behavior_mod
		},
		{
			name:          "filter by available",
			statusQuery:   "available",
			expectedCount: 1,
		},
		{
			name:          "filter by foster",
			statusQuery:   "foster",
			expectedCount: 1,
		},
		{
			name:          "filter by all",
			statusQuery:   "all",
			expectedCount: 6,
		},
		{
			name:          "filter by multiple statuses",
			statusQuery:   "available,foster",
			expectedCount: 2,
		},
		{
			name:          "filter by under_vet_care",
			statusQuery:   "under_vet_care",
			expectedCount: 1,
		},
		{
			name:          "filter by under_behavior_mod",
			statusQuery:   "under_behavior_mod",
			expectedCount: 1,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			c, w := setupAnimalTestContext(user.ID, false)
			c.Params = gin.Params{{Key: "id", Value: fmt.Sprintf("%d", group.ID)}}

			url := fmt.Sprintf("/api/v1/groups/%d/animals", group.ID)
			if tt.statusQuery != "" {
				url = fmt.Sprintf("%s?status=%s", url, tt.statusQuery)
			}
			c.Request = httptest.NewRequest("GET", url, nil)

			handler := GetAnimals(db)
			handler(c)

			if w.Code != http.StatusOK {
				t.Errorf("Expected status %d, got %d", http.StatusOK, w.Code)
				return
			}

			var animals []animalListItem
			if err := json.Unmarshal(w.Body.Bytes(), &animals); err != nil {
				t.Fatalf("Failed to unmarshal response: %v", err)
			}

			if len(animals) != tt.expectedCount {
				t.Errorf("Expected %d animals, got %d", tt.expectedCount, len(animals))
			}
		})
	}
}

// TestGetAnimals_DefaultFilterExcludesFosterAndArchived verifies by name (not just count)
// that the default filter excludes foster and archived animals while including
// available, bite_quarantine, under_vet_care, and under_behavior_mod animals.
func TestGetAnimals_DefaultFilterExcludesFosterAndArchived(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "testuser", "test@example.com", false)

	available := createTestAnimal(t, db, group.ID, "Rex", "Dog")
	available.Status = "available"
	db.Save(available)

	foster := createTestAnimal(t, db, group.ID, "Fluffy", "Cat")
	foster.Status = "foster"
	db.Save(foster)

	quarantine := createTestAnimal(t, db, group.ID, "Max", "Dog")
	quarantine.Status = "bite_quarantine"
	db.Save(quarantine)

	vetCare := createTestAnimal(t, db, group.ID, "Bella", "Cat")
	vetCare.Status = "under_vet_care"
	db.Save(vetCare)

	archived := createTestAnimal(t, db, group.ID, "Spot", "Dog")
	archived.Status = "archived"
	db.Save(archived)

	behaviorMod := createTestAnimal(t, db, group.ID, "Buddy", "Dog")
	behaviorMod.Status = "under_behavior_mod"
	db.Save(behaviorMod)

	c, w := setupAnimalTestContext(user.ID, false)
	c.Params = gin.Params{{Key: "id", Value: fmt.Sprintf("%d", group.ID)}}
	c.Request = httptest.NewRequest("GET", fmt.Sprintf("/api/v1/groups/%d/animals", group.ID), nil)

	handler := GetAnimals(db)
	handler(c)

	if w.Code != http.StatusOK {
		t.Fatalf("Expected status %d, got %d", http.StatusOK, w.Code)
	}

	var animals []animalListItem
	if err := json.Unmarshal(w.Body.Bytes(), &animals); err != nil {
		t.Fatalf("Failed to unmarshal response: %v", err)
	}

	names := make(map[string]bool, len(animals))
	for _, a := range animals {
		names[a.Name] = true
	}

	for _, expectedIncluded := range []string{"Rex", "Max", "Bella", "Buddy"} {
		if !names[expectedIncluded] {
			t.Errorf("Expected %q to be included in the default filter, but it was missing", expectedIncluded)
		}
	}

	for _, expectedExcluded := range []string{"Fluffy", "Spot"} {
		if names[expectedExcluded] {
			t.Errorf("Expected %q (foster/archived) to be excluded from the default filter, but it was present", expectedExcluded)
		}
	}
}

// TestGetAnimals_NameSearch tests searching animals by name
func TestGetAnimals_NameSearch(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "testuser", "test@example.com", false)

	// Create test animals
	createTestAnimal(t, db, group.ID, "Rex", "Dog")
	createTestAnimal(t, db, group.ID, "Fluffy", "Cat")
	createTestAnimal(t, db, group.ID, "Max", "Dog")

	tests := []struct {
		name          string
		searchQuery   string
		expectedCount int
	}{
		{
			name:          "search for 'rex'",
			searchQuery:   "rex",
			expectedCount: 1,
		},
		{
			name:          "search for 'fl'",
			searchQuery:   "fl",
			expectedCount: 1,
		},
		{
			name:          "search for 'dog' (no match in name)",
			searchQuery:   "dog",
			expectedCount: 0,
		},
		{
			name:          "case insensitive search",
			searchQuery:   "REX",
			expectedCount: 1,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			c, w := setupAnimalTestContext(user.ID, false)
			c.Params = gin.Params{{Key: "id", Value: fmt.Sprintf("%d", group.ID)}}
			url := fmt.Sprintf("/api/v1/groups/%d/animals?name=%s", group.ID, tt.searchQuery)
			c.Request = httptest.NewRequest("GET", url, nil)

			handler := GetAnimals(db)
			handler(c)

			if w.Code != http.StatusOK {
				t.Errorf("Expected status %d, got %d", http.StatusOK, w.Code)
				return
			}

			var animals []animalListItem
			if err := json.Unmarshal(w.Body.Bytes(), &animals); err != nil {
				t.Fatalf("Failed to unmarshal response: %v", err)
			}

			if len(animals) != tt.expectedCount {
				t.Errorf("Expected %d animals, got %d", tt.expectedCount, len(animals))
			}
		})
	}
}

// TestGetAnimals_AccessDenied tests unauthorized access
func TestGetAnimals_AccessDenied(t *testing.T) {
	db := setupAnimalTestDB(t)
	_, group1 := createAnimalTestUser(t, db, "user1", "user1@example.com", false)
	user2, _ := createAnimalTestUser(t, db, "user2", "user2@example.com", false)

	// Create animal in user1's group
	createTestAnimal(t, db, group1.ID, "Rex", "Dog")

	// Try to access user1's group with user2's credentials
	c, w := setupAnimalTestContext(user2.ID, false)
	c.Params = gin.Params{{Key: "id", Value: fmt.Sprintf("%d", group1.ID)}}
	c.Request = httptest.NewRequest("GET", fmt.Sprintf("/api/v1/groups/%d/animals", group1.ID), nil)

	handler := GetAnimals(db)
	handler(c)

	if w.Code != http.StatusForbidden {
		t.Errorf("Expected status %d, got %d", http.StatusForbidden, w.Code)
	}
}

// TestGetAnimals_AdminAccess tests admin can access any group
func TestGetAnimals_AdminAccess(t *testing.T) {
	db := setupAnimalTestDB(t)
	_, group := createAnimalTestUser(t, db, "user1", "user1@example.com", false)
	admin, _ := createAnimalTestUser(t, db, "admin", "admin@example.com", true)

	// Create animal in user's group
	createTestAnimal(t, db, group.ID, "Rex", "Dog")

	// Admin should be able to access user's group
	c, w := setupAnimalTestContext(admin.ID, true)
	c.Params = gin.Params{{Key: "id", Value: fmt.Sprintf("%d", group.ID)}}
	c.Request = httptest.NewRequest("GET", fmt.Sprintf("/api/v1/groups/%d/animals", group.ID), nil)

	handler := GetAnimals(db)
	handler(c)

	if w.Code != http.StatusOK {
		t.Errorf("Expected status %d, got %d. Body: %s", http.StatusOK, w.Code, w.Body.String())
	}

	var animals []animalListItem
	if err := json.Unmarshal(w.Body.Bytes(), &animals); err != nil {
		t.Fatalf("Failed to unmarshal response: %v", err)
	}

	if len(animals) != 1 {
		t.Errorf("Expected 1 animal, got %d", len(animals))
	}
}

// TestGetAnimal_Success tests successful retrieval of a single animal
func TestGetAnimal_Success(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "testuser", "test@example.com", false)

	animal := createTestAnimal(t, db, group.ID, "Rex", "Dog")

	c, w := setupAnimalTestContext(user.ID, false)
	c.Params = gin.Params{
		{Key: "id", Value: fmt.Sprintf("%d", group.ID)},
		{Key: "animalId", Value: fmt.Sprintf("%d", animal.ID)},
	}
	c.Request = httptest.NewRequest("GET", fmt.Sprintf("/api/v1/groups/%d/animals/%d", group.ID, animal.ID), nil)

	handler := GetAnimal(db)
	handler(c)

	if w.Code != http.StatusOK {
		t.Errorf("Expected status %d, got %d. Body: %s", http.StatusOK, w.Code, w.Body.String())
	}

	var retrievedAnimal models.Animal
	if err := json.Unmarshal(w.Body.Bytes(), &retrievedAnimal); err != nil {
		t.Fatalf("Failed to unmarshal response: %v", err)
	}

	if retrievedAnimal.Name != "Rex" {
		t.Errorf("Expected animal name 'Rex', got '%s'", retrievedAnimal.Name)
	}
}

func TestGetAnimal_CountsMediaWithoutDeleted(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "counter", "counter@example.com", false)
	animal := createTestAnimal(t, db, group.ID, "Biscuit", "Dog")
	for _, url := range []string{"/img/1.jpg", "/img/2.jpg", "/img/deleted.jpg"} {
		db.Create(&models.AnimalImage{AnimalID: &animal.ID, UserID: user.ID, ImageURL: url})
	}
	db.Where("image_url = ?", "/img/deleted.jpg").Delete(&models.AnimalImage{})
	db.Create(&models.AnimalVideo{AnimalID: animal.ID, UserID: user.ID, VideoURL: "/vid/1.mp4", ThumbnailURL: "/img/t.jpg"})

	c, w := setupAnimalTestContext(user.ID, false)
	c.Params = gin.Params{
		{Key: "id", Value: fmt.Sprintf("%d", group.ID)},
		{Key: "animalId", Value: fmt.Sprintf("%d", animal.ID)},
	}
	c.Request = httptest.NewRequest("GET", "/", nil)
	GetAnimal(db)(c)

	var got animalListItem
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if got.ID != animal.ID || got.ImageCount == nil || *got.ImageCount != 2 || got.VideoCount == nil || *got.VideoCount != 1 {
		t.Errorf("expected the animal with 2 images and 1 video, got %s", w.Body.String())
	}
}

// TestGetAnimal_NotFound tests retrieving a non-existent animal
func TestGetAnimal_NotFound(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "testuser", "test@example.com", false)

	c, w := setupAnimalTestContext(user.ID, false)
	c.Params = gin.Params{
		{Key: "id", Value: fmt.Sprintf("%d", group.ID)},
		{Key: "animalId", Value: "99999"},
	}
	c.Request = httptest.NewRequest("GET", fmt.Sprintf("/api/v1/groups/%d/animals/99999", group.ID), nil)

	handler := GetAnimal(db)
	handler(c)

	if w.Code != http.StatusNotFound {
		t.Errorf("Expected status %d, got %d", http.StatusNotFound, w.Code)
	}
}

// TestGetAnimal_WrongGroup tests retrieving an animal from wrong group
func TestGetAnimal_WrongGroup(t *testing.T) {
	db := setupAnimalTestDB(t)
	user1, group1 := createAnimalTestUser(t, db, "user1", "user1@example.com", false)
	_, group2 := createAnimalTestUser(t, db, "user2", "user2@example.com", false)

	animal := createTestAnimal(t, db, group1.ID, "Rex", "Dog")

	// Try to get animal from group2 using group1's animal ID
	c, w := setupAnimalTestContext(user1.ID, false)
	c.Params = gin.Params{
		{Key: "id", Value: fmt.Sprintf("%d", group2.ID)},
		{Key: "animalId", Value: fmt.Sprintf("%d", animal.ID)},
	}
	c.Request = httptest.NewRequest("GET", fmt.Sprintf("/api/v1/groups/%d/animals/%d", group2.ID, animal.ID), nil)

	handler := GetAnimal(db)
	handler(c)

	// Should be forbidden since user can't access group2
	if w.Code != http.StatusForbidden {
		t.Errorf("Expected status %d, got %d", http.StatusForbidden, w.Code)
	}
}

// TestCreateAnimal_Success tests successful animal creation
func TestCreateAnimal_Success(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "testuser", "test@example.com", false)

	animalReq := AnimalRequest{
		Name:        "Rex",
		Species:     "Dog",
		Breed:       "Golden Retriever",
		Age:         3,
		Description: "Friendly dog",
		Status:      "available",
	}

	jsonData, _ := json.Marshal(animalReq)

	c, w := setupAnimalTestContext(user.ID, false)
	c.Params = gin.Params{{Key: "id", Value: fmt.Sprintf("%d", group.ID)}}
	c.Request = httptest.NewRequest("POST", fmt.Sprintf("/api/v1/groups/%d/animals", group.ID), bytes.NewBuffer(jsonData))
	c.Request.Header.Set("Content-Type", "application/json")

	handler := CreateAnimal(db, nil, &embedding.StubEmbedder{})
	handler(c)

	if w.Code != http.StatusCreated {
		t.Errorf("Expected status %d, got %d. Body: %s", http.StatusCreated, w.Code, w.Body.String())
	}

	var createdAnimal models.Animal
	if err := json.Unmarshal(w.Body.Bytes(), &createdAnimal); err != nil {
		t.Fatalf("Failed to unmarshal response: %v", err)
	}

	if createdAnimal.Name != "Rex" {
		t.Errorf("Expected animal name 'Rex', got '%s'", createdAnimal.Name)
	}

	if createdAnimal.Status != "available" {
		t.Errorf("Expected status 'available', got '%s'", createdAnimal.Status)
	}

	// Verify animal was created in database
	var dbAnimal models.Animal
	if err := db.First(&dbAnimal, createdAnimal.ID).Error; err != nil {
		t.Errorf("Animal not found in database: %v", err)
	}
}

// TestCreateAnimal_ValidationError tests validation errors
func TestCreateAnimal_ValidationError(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "testuser", "test@example.com", false)

	tests := []struct {
		name    string
		request AnimalRequest
	}{
		{
			name: "missing required name",
			request: AnimalRequest{
				Species: "Dog",
			},
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			jsonData, _ := json.Marshal(tt.request)

			c, w := setupAnimalTestContext(user.ID, false)
			c.Params = gin.Params{{Key: "id", Value: fmt.Sprintf("%d", group.ID)}}
			c.Request = httptest.NewRequest("POST", fmt.Sprintf("/api/v1/groups/%d/animals", group.ID), bytes.NewBuffer(jsonData))
			c.Request.Header.Set("Content-Type", "application/json")

			handler := CreateAnimal(db, nil, &embedding.StubEmbedder{})
			handler(c)

			if w.Code != http.StatusBadRequest {
				t.Errorf("Expected status %d, got %d", http.StatusBadRequest, w.Code)
			}
		})
	}
}

// TestCreateAnimal_DefaultStatus tests default status assignment
func TestCreateAnimal_DefaultStatus(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "testuser", "test@example.com", false)

	animalReq := AnimalRequest{
		Name:    "Rex",
		Species: "Dog",
		// Status not provided
	}

	jsonData, _ := json.Marshal(animalReq)

	c, w := setupAnimalTestContext(user.ID, false)
	c.Params = gin.Params{{Key: "id", Value: fmt.Sprintf("%d", group.ID)}}
	c.Request = httptest.NewRequest("POST", fmt.Sprintf("/api/v1/groups/%d/animals", group.ID), bytes.NewBuffer(jsonData))
	c.Request.Header.Set("Content-Type", "application/json")

	handler := CreateAnimal(db, nil, &embedding.StubEmbedder{})
	handler(c)

	if w.Code != http.StatusCreated {
		t.Errorf("Expected status %d, got %d. Body: %s", http.StatusCreated, w.Code, w.Body.String())
	}

	var createdAnimal models.Animal
	if err := json.Unmarshal(w.Body.Bytes(), &createdAnimal); err != nil {
		t.Fatalf("Failed to unmarshal response: %v", err)
	}

	if createdAnimal.Status != "available" {
		t.Errorf("Expected default status 'available', got '%s'", createdAnimal.Status)
	}
}

// TestCreateAnimal_StatusSpecificDates tests status-specific date fields
func TestCreateAnimal_StatusSpecificDates(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "testuser", "test@example.com", false)

	tests := []struct {
		name          string
		status        string
		checkDateFunc func(*models.Animal) bool
	}{
		{
			name:   "foster status sets foster start date",
			status: "foster",
			checkDateFunc: func(a *models.Animal) bool {
				return a.FosterStartDate != nil
			},
		},
		{
			name:   "bite_quarantine status sets quarantine start date",
			status: "bite_quarantine",
			checkDateFunc: func(a *models.Animal) bool {
				return a.QuarantineStartDate != nil
			},
		},
		{
			name:   "archived status sets archived date",
			status: "archived",
			checkDateFunc: func(a *models.Animal) bool {
				return a.ArchivedDate != nil
			},
		},
		{
			name:   "under_vet_care status sets no special date field",
			status: "under_vet_care",
			checkDateFunc: func(a *models.Animal) bool {
				return a.Status == "under_vet_care"
			},
		},
		{
			name:   "under_behavior_mod status sets no special date field",
			status: "under_behavior_mod",
			checkDateFunc: func(a *models.Animal) bool {
				return a.Status == "under_behavior_mod"
			},
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			animalReq := AnimalRequest{
				Name:    "TestAnimal",
				Species: "Dog",
				Status:  tt.status,
			}

			jsonData, _ := json.Marshal(animalReq)

			c, w := setupAnimalTestContext(user.ID, false)
			c.Params = gin.Params{{Key: "id", Value: fmt.Sprintf("%d", group.ID)}}
			c.Request = httptest.NewRequest("POST", fmt.Sprintf("/api/v1/groups/%d/animals", group.ID), bytes.NewBuffer(jsonData))
			c.Request.Header.Set("Content-Type", "application/json")

			handler := CreateAnimal(db, nil, &embedding.StubEmbedder{})
			handler(c)

			if w.Code != http.StatusCreated {
				t.Errorf("Expected status %d, got %d. Body: %s", http.StatusCreated, w.Code, w.Body.String())
			}

			var createdAnimal models.Animal
			if err := json.Unmarshal(w.Body.Bytes(), &createdAnimal); err != nil {
				t.Fatalf("Failed to unmarshal response: %v", err)
			}

			if !tt.checkDateFunc(&createdAnimal) {
				t.Errorf("Expected status-specific date to be set for status '%s'", tt.status)
			}
		})
	}
}

// TestCreateAnimal_AccessDenied tests unauthorized animal creation
func TestCreateAnimal_AccessDenied(t *testing.T) {
	db := setupAnimalTestDB(t)
	_, group1 := createAnimalTestUser(t, db, "user1", "user1@example.com", false)
	user2, _ := createAnimalTestUser(t, db, "user2", "user2@example.com", false)

	animalReq := AnimalRequest{
		Name:    "Rex",
		Species: "Dog",
	}

	jsonData, _ := json.Marshal(animalReq)

	// Try to create animal in user1's group with user2's credentials
	c, w := setupAnimalTestContext(user2.ID, false)
	c.Params = gin.Params{{Key: "id", Value: fmt.Sprintf("%d", group1.ID)}}
	c.Request = httptest.NewRequest("POST", fmt.Sprintf("/api/v1/groups/%d/animals", group1.ID), bytes.NewBuffer(jsonData))
	c.Request.Header.Set("Content-Type", "application/json")

	handler := CreateAnimal(db, nil, &embedding.StubEmbedder{})
	handler(c)

	if w.Code != http.StatusForbidden {
		t.Errorf("Expected status %d, got %d", http.StatusForbidden, w.Code)
	}
}

// TestCreateAnimal_InvalidGroupID tests creation with invalid group ID
func TestCreateAnimal_InvalidGroupID(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, _ := createAnimalTestUser(t, db, "testuser", "test@example.com", false)

	animalReq := AnimalRequest{
		Name:    "Rex",
		Species: "Dog",
	}

	jsonData, _ := json.Marshal(animalReq)

	c, w := setupAnimalTestContext(user.ID, false)
	c.Params = gin.Params{{Key: "id", Value: "invalid"}}
	c.Request = httptest.NewRequest("POST", "/api/v1/groups/invalid/animals", bytes.NewBuffer(jsonData))
	c.Request.Header.Set("Content-Type", "application/json")

	handler := CreateAnimal(db, nil, &embedding.StubEmbedder{})
	handler(c)

	// Invalid group ID causes checkGroupAccess to fail (returns 403) or parsing fails (returns 400)
	if w.Code != http.StatusBadRequest && w.Code != http.StatusForbidden {
		t.Errorf("Expected status %d or %d, got %d", http.StatusBadRequest, http.StatusForbidden, w.Code)
	}
}

// TestDeleteAnimal_Success tests successful animal deletion (soft delete)
func TestDeleteAnimal_Success(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "testuser", "test@example.com", false)

	animal := createTestAnimal(t, db, group.ID, "Rex", "Dog")

	c, w := setupAnimalTestContext(user.ID, false)
	c.Params = gin.Params{
		{Key: "id", Value: fmt.Sprintf("%d", group.ID)},
		{Key: "animalId", Value: fmt.Sprintf("%d", animal.ID)},
	}
	c.Request = httptest.NewRequest("DELETE", fmt.Sprintf("/api/v1/groups/%d/animals/%d", group.ID, animal.ID), nil)

	handler := DeleteAnimal(db)
	handler(c)

	// The handler returns 200 with a message, not 204
	if w.Code != http.StatusOK {
		t.Errorf("Expected status %d, got %d. Body: %s", http.StatusOK, w.Code, w.Body.String())
	}

	// Verify response message
	var response map[string]string
	if err := json.Unmarshal(w.Body.Bytes(), &response); err != nil {
		t.Fatalf("Failed to unmarshal response: %v", err)
	}

	if response["message"] != "Animal deleted successfully" {
		t.Errorf("Expected success message, got: %s", response["message"])
	}

	// Verify soft delete - animal should not be found with normal query
	var deletedAnimal models.Animal
	err := db.First(&deletedAnimal, animal.ID).Error
	if err == nil {
		t.Error("Expected animal to be soft deleted, but it was found")
	}

	// Verify animal exists with Unscoped query
	err = db.Unscoped().First(&deletedAnimal, animal.ID).Error
	if err != nil {
		t.Errorf("Expected animal to exist in database (soft deleted): %v", err)
	}

	if deletedAnimal.DeletedAt.Time.IsZero() {
		t.Error("Expected DeletedAt to be set, but it was zero")
	}
}

// TestDeleteAnimal_NotFound tests deleting a non-existent animal
func TestDeleteAnimal_NotFound(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "testuser", "test@example.com", false)

	c, w := setupAnimalTestContext(user.ID, false)
	c.Params = gin.Params{
		{Key: "id", Value: fmt.Sprintf("%d", group.ID)},
		{Key: "animalId", Value: "99999"},
	}
	c.Request = httptest.NewRequest("DELETE", fmt.Sprintf("/api/v1/groups/%d/animals/99999", group.ID), nil)

	handler := DeleteAnimal(db)
	handler(c)

	// Note: The current implementation doesn't check if the animal exists before deleting
	// It returns 200 even if no rows were affected. This is a potential improvement area.
	// For now, we test the actual behavior.
	if w.Code != http.StatusOK && w.Code != http.StatusNotFound {
		t.Errorf("Expected status %d or %d, got %d", http.StatusOK, http.StatusNotFound, w.Code)
	}
}

// TestDeleteAnimal_AccessDenied tests unauthorized animal deletion
func TestDeleteAnimal_AccessDenied(t *testing.T) {
	db := setupAnimalTestDB(t)
	_, group1 := createAnimalTestUser(t, db, "user1", "user1@example.com", false)
	user2, _ := createAnimalTestUser(t, db, "user2", "user2@example.com", false)

	animal := createTestAnimal(t, db, group1.ID, "Rex", "Dog")

	// Try to delete user1's animal with user2's credentials
	c, w := setupAnimalTestContext(user2.ID, false)
	c.Params = gin.Params{
		{Key: "id", Value: fmt.Sprintf("%d", group1.ID)},
		{Key: "animalId", Value: fmt.Sprintf("%d", animal.ID)},
	}
	c.Request = httptest.NewRequest("DELETE", fmt.Sprintf("/api/v1/groups/%d/animals/%d", group1.ID, animal.ID), nil)

	handler := DeleteAnimal(db)
	handler(c)

	if w.Code != http.StatusForbidden {
		t.Errorf("Expected status %d, got %d", http.StatusForbidden, w.Code)
	}

	// Verify animal was not deleted
	var animal2 models.Animal
	if err := db.First(&animal2, animal.ID).Error; err != nil {
		t.Errorf("Animal should still exist: %v", err)
	}
}

// TestUpdateAnimal_Success tests successful animal update
func TestUpdateAnimal_Success(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "testuser", "test@example.com", false)

	animal := createTestAnimal(t, db, group.ID, "Rex", "Dog")

	updateReq := AnimalRequest{
		Name:        "Rex Updated",
		Species:     "Dog",
		Breed:       "Labrador",
		Age:         4,
		Description: "Updated description",
		Status:      "available",
	}

	jsonData, _ := json.Marshal(updateReq)

	c, w := setupAnimalTestContext(user.ID, false)
	c.Params = gin.Params{
		{Key: "id", Value: fmt.Sprintf("%d", group.ID)},
		{Key: "animalId", Value: fmt.Sprintf("%d", animal.ID)},
	}
	c.Request = httptest.NewRequest("PUT", fmt.Sprintf("/api/v1/groups/%d/animals/%d", group.ID, animal.ID), bytes.NewBuffer(jsonData))
	c.Request.Header.Set("Content-Type", "application/json")

	handler := UpdateAnimal(db, nil, &embedding.StubEmbedder{})
	handler(c)

	if w.Code != http.StatusOK {
		t.Errorf("Expected status %d, got %d. Body: %s", http.StatusOK, w.Code, w.Body.String())
	}

	var updatedAnimal models.Animal
	if err := json.Unmarshal(w.Body.Bytes(), &updatedAnimal); err != nil {
		t.Fatalf("Failed to unmarshal response: %v", err)
	}

	if updatedAnimal.Name != "Rex Updated" {
		t.Errorf("Expected name 'Rex Updated', got '%s'", updatedAnimal.Name)
	}

	if updatedAnimal.Breed != "Labrador" {
		t.Errorf("Expected breed 'Labrador', got '%s'", updatedAnimal.Breed)
	}

	// Age is auto-computed from EstimatedBirthDate when set; the test animal is ~2 years old
	if updatedAnimal.Age != 2 {
		t.Errorf("Expected age 2 (auto-computed from birth date), got %d", updatedAnimal.Age)
	}
}

// TestUpdateAnimal_NotFound tests updating non-existent animal
func TestUpdateAnimal_NotFound(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "testuser", "test@example.com", false)

	updateReq := AnimalRequest{
		Name:    "Rex",
		Species: "Dog",
	}

	jsonData, _ := json.Marshal(updateReq)

	c, w := setupAnimalTestContext(user.ID, false)
	c.Params = gin.Params{
		{Key: "id", Value: fmt.Sprintf("%d", group.ID)},
		{Key: "animalId", Value: "99999"},
	}
	c.Request = httptest.NewRequest("PUT", fmt.Sprintf("/api/v1/groups/%d/animals/99999", group.ID), bytes.NewBuffer(jsonData))
	c.Request.Header.Set("Content-Type", "application/json")

	handler := UpdateAnimal(db, nil, &embedding.StubEmbedder{})
	handler(c)

	if w.Code != http.StatusNotFound {
		t.Errorf("Expected status %d, got %d", http.StatusNotFound, w.Code)
	}
}

// TestUpdateAnimal_StatusTransition tests status change tracking
func TestUpdateAnimal_StatusTransition(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "testuser", "test@example.com", false)

	animal := createTestAnimal(t, db, group.ID, "Rex", "Dog")
	oldStatusChangeTime := animal.LastStatusChange

	// Wait a bit to ensure time difference
	time.Sleep(10 * time.Millisecond)

	tests := []struct {
		name              string
		newStatus         string
		checkDateField    func(*models.Animal) bool
		checkClearedField func(*models.Animal) bool
	}{
		{
			name:      "transition to foster",
			newStatus: "foster",
			checkDateField: func(a *models.Animal) bool {
				return a.FosterStartDate != nil
			},
			checkClearedField: func(a *models.Animal) bool {
				return a.QuarantineStartDate == nil && a.ArchivedDate == nil
			},
		},
		{
			name:      "transition to bite_quarantine",
			newStatus: "bite_quarantine",
			checkDateField: func(a *models.Animal) bool {
				return a.QuarantineStartDate != nil
			},
			checkClearedField: func(a *models.Animal) bool {
				return a.FosterStartDate == nil && a.ArchivedDate == nil
			},
		},
		{
			name:      "transition to under_behavior_mod",
			newStatus: "under_behavior_mod",
			checkDateField: func(a *models.Animal) bool {
				return true // under_behavior_mod has no status-specific date field
			},
			checkClearedField: func(a *models.Animal) bool {
				return a.FosterStartDate == nil && a.QuarantineStartDate == nil &&
					a.QuarantineApprovalStatus == "" && a.QuarantineApprovalDate == nil &&
					a.ArchivedDate == nil
			},
		},
		{
			name:      "transition to archived",
			newStatus: "archived",
			checkDateField: func(a *models.Animal) bool {
				return a.ArchivedDate != nil
			},
			checkClearedField: func(a *models.Animal) bool {
				return true // archived doesn't clear other fields by default
			},
		},
		{
			name:      "transition to under_vet_care",
			newStatus: "under_vet_care",
			checkDateField: func(a *models.Animal) bool {
				return true // under_vet_care has no status-specific date field
			},
			checkClearedField: func(a *models.Animal) bool {
				return a.FosterStartDate == nil && a.QuarantineStartDate == nil &&
					a.QuarantineApprovalStatus == "" && a.QuarantineApprovalDate == nil &&
					a.ArchivedDate == nil
			},
		},
		{
			name:      "transition back to available",
			newStatus: "available",
			checkDateField: func(a *models.Animal) bool {
				return true // available doesn't set specific dates
			},
			checkClearedField: func(a *models.Animal) bool {
				return a.FosterStartDate == nil && a.QuarantineStartDate == nil && a.ArchivedDate == nil
			},
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			updateReq := AnimalRequest{
				Name:    "Rex",
				Species: "Dog",
				Status:  tt.newStatus,
			}

			jsonData, _ := json.Marshal(updateReq)

			c, w := setupAnimalTestContext(user.ID, false)
			c.Params = gin.Params{
				{Key: "id", Value: fmt.Sprintf("%d", group.ID)},
				{Key: "animalId", Value: fmt.Sprintf("%d", animal.ID)},
			}
			c.Request = httptest.NewRequest("PUT", fmt.Sprintf("/api/v1/groups/%d/animals/%d", group.ID, animal.ID), bytes.NewBuffer(jsonData))
			c.Request.Header.Set("Content-Type", "application/json")

			handler := UpdateAnimal(db, nil, &embedding.StubEmbedder{})
			handler(c)

			if w.Code != http.StatusOK {
				t.Errorf("Expected status %d, got %d. Body: %s", http.StatusOK, w.Code, w.Body.String())
			}

			var updatedAnimal models.Animal
			if err := json.Unmarshal(w.Body.Bytes(), &updatedAnimal); err != nil {
				t.Fatalf("Failed to unmarshal response: %v", err)
			}

			if updatedAnimal.Status != tt.newStatus {
				t.Errorf("Expected status '%s', got '%s'", tt.newStatus, updatedAnimal.Status)
			}

			// Check that LastStatusChange was updated
			if updatedAnimal.LastStatusChange.Equal(*oldStatusChangeTime) {
				t.Error("Expected LastStatusChange to be updated")
			}

			// Check status-specific date field
			if !tt.checkDateField(&updatedAnimal) {
				t.Errorf("Expected status-specific date to be set for status '%s'", tt.newStatus)
			}

			// Check cleared fields
			if !tt.checkClearedField(&updatedAnimal) {
				t.Errorf("Expected other status fields to be cleared for status '%s'", tt.newStatus)
			}

			// Update oldStatusChangeTime for next iteration
			oldStatusChangeTime = updatedAnimal.LastStatusChange
			time.Sleep(10 * time.Millisecond)
		})
	}
}

// TestUpdateAnimal_NoStatusChange tests updating without changing status
func TestUpdateAnimal_NoStatusChange(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "testuser", "test@example.com", false)

	animal := createTestAnimal(t, db, group.ID, "Rex", "Dog")
	originalStatus := animal.Status
	originalStatusChangeTime := animal.LastStatusChange

	// Update other fields but keep same status
	updateReq := AnimalRequest{
		Name:        "Rex Updated",
		Species:     "Dog",
		Breed:       "Labrador",
		Age:         4,
		Description: "Updated description",
		Status:      originalStatus,
	}

	jsonData, _ := json.Marshal(updateReq)

	c, w := setupAnimalTestContext(user.ID, false)
	c.Params = gin.Params{
		{Key: "id", Value: fmt.Sprintf("%d", group.ID)},
		{Key: "animalId", Value: fmt.Sprintf("%d", animal.ID)},
	}
	c.Request = httptest.NewRequest("PUT", fmt.Sprintf("/api/v1/groups/%d/animals/%d", group.ID, animal.ID), bytes.NewBuffer(jsonData))
	c.Request.Header.Set("Content-Type", "application/json")

	handler := UpdateAnimal(db, nil, &embedding.StubEmbedder{})
	handler(c)

	if w.Code != http.StatusOK {
		t.Errorf("Expected status %d, got %d", http.StatusOK, w.Code)
	}

	var updatedAnimal models.Animal
	if err := json.Unmarshal(w.Body.Bytes(), &updatedAnimal); err != nil {
		t.Fatalf("Failed to unmarshal response: %v", err)
	}

	// Name should be updated
	if updatedAnimal.Name != "Rex Updated" {
		t.Errorf("Expected name 'Rex Updated', got '%s'", updatedAnimal.Name)
	}

	// Status should remain the same
	if updatedAnimal.Status != originalStatus {
		t.Errorf("Expected status '%s', got '%s'", originalStatus, updatedAnimal.Status)
	}

	// LastStatusChange should remain the same (no status change)
	if !updatedAnimal.LastStatusChange.Equal(*originalStatusChangeTime) {
		t.Error("Expected LastStatusChange to remain unchanged when status doesn't change")
	}
}

// TestUpdateAnimal_ValidationError tests validation on update
func TestUpdateAnimal_ValidationError(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "testuser", "test@example.com", false)

	animal := createTestAnimal(t, db, group.ID, "Rex", "Dog")

	// Missing required name field
	updateReq := AnimalRequest{
		Species: "Dog",
	}

	jsonData, _ := json.Marshal(updateReq)

	c, w := setupAnimalTestContext(user.ID, false)
	c.Params = gin.Params{
		{Key: "id", Value: fmt.Sprintf("%d", group.ID)},
		{Key: "animalId", Value: fmt.Sprintf("%d", animal.ID)},
	}
	c.Request = httptest.NewRequest("PUT", fmt.Sprintf("/api/v1/groups/%d/animals/%d", group.ID, animal.ID), bytes.NewBuffer(jsonData))
	c.Request.Header.Set("Content-Type", "application/json")

	handler := UpdateAnimal(db, nil, &embedding.StubEmbedder{})
	handler(c)

	if w.Code != http.StatusBadRequest {
		t.Errorf("Expected status %d, got %d", http.StatusBadRequest, w.Code)
	}
}

// TestUpdateAnimal_AccessDenied tests unauthorized update
func TestUpdateAnimal_AccessDenied(t *testing.T) {
	db := setupAnimalTestDB(t)
	_, group1 := createAnimalTestUser(t, db, "user1", "user1@example.com", false)
	user2, _ := createAnimalTestUser(t, db, "user2", "user2@example.com", false)

	animal := createTestAnimal(t, db, group1.ID, "Rex", "Dog")

	updateReq := AnimalRequest{
		Name:    "Rex Updated",
		Species: "Dog",
	}

	jsonData, _ := json.Marshal(updateReq)

	// Try to update user1's animal with user2's credentials
	c, w := setupAnimalTestContext(user2.ID, false)
	c.Params = gin.Params{
		{Key: "id", Value: fmt.Sprintf("%d", group1.ID)},
		{Key: "animalId", Value: fmt.Sprintf("%d", animal.ID)},
	}
	c.Request = httptest.NewRequest("PUT", fmt.Sprintf("/api/v1/groups/%d/animals/%d", group1.ID, animal.ID), bytes.NewBuffer(jsonData))
	c.Request.Header.Set("Content-Type", "application/json")

	handler := UpdateAnimal(db, nil, &embedding.StubEmbedder{})
	handler(c)

	if w.Code != http.StatusForbidden {
		t.Errorf("Expected status %d, got %d", http.StatusForbidden, w.Code)
	}

	// Verify animal was not updated
	var dbAnimal models.Animal
	db.First(&dbAnimal, animal.ID)
	if dbAnimal.Name != "Rex" {
		t.Errorf("Animal should not have been updated, got name: %s", dbAnimal.Name)
	}
}

// TestUpdateAnimal_CustomQuarantineDate tests setting custom quarantine start date
func TestUpdateAnimal_CustomQuarantineDate(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "testuser", "test@example.com", false)

	animal := createTestAnimal(t, db, group.ID, "Rex", "Dog")

	customDate := time.Now().AddDate(0, 0, -7) // 7 days ago
	updateReq := AnimalRequest{
		Name:    "Rex",
		Species: "Dog",
		Status:  "bite_quarantine",
		QuarantineStartDate: NullableTime{
			Time:  &customDate,
			Valid: true,
		},
	}

	jsonData, _ := json.Marshal(updateReq)

	c, w := setupAnimalTestContext(user.ID, false)
	c.Params = gin.Params{
		{Key: "id", Value: fmt.Sprintf("%d", group.ID)},
		{Key: "animalId", Value: fmt.Sprintf("%d", animal.ID)},
	}
	c.Request = httptest.NewRequest("PUT", fmt.Sprintf("/api/v1/groups/%d/animals/%d", group.ID, animal.ID), bytes.NewBuffer(jsonData))
	c.Request.Header.Set("Content-Type", "application/json")

	handler := UpdateAnimal(db, nil, &embedding.StubEmbedder{})
	handler(c)

	if w.Code != http.StatusOK {
		t.Errorf("Expected status %d, got %d. Body: %s", http.StatusOK, w.Code, w.Body.String())
	}

	var updatedAnimal models.Animal
	if err := json.Unmarshal(w.Body.Bytes(), &updatedAnimal); err != nil {
		t.Fatalf("Failed to unmarshal response: %v", err)
	}

	if updatedAnimal.QuarantineStartDate == nil {
		t.Error("Expected QuarantineStartDate to be set")
	} else if !updatedAnimal.QuarantineStartDate.Equal(customDate) {
		t.Errorf("Expected QuarantineStartDate to be %v, got %v", customDate, *updatedAnimal.QuarantineStartDate)
	}
}

// TestBulkUpdateAnimals_StatusUpdate tests bulk status update
func TestBulkUpdateAnimals_StatusUpdate(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "testuser", "test@example.com", true) // Admin user

	// Create multiple test animals
	animal1 := createTestAnimal(t, db, group.ID, "Rex", "Dog")
	animal2 := createTestAnimal(t, db, group.ID, "Fluffy", "Cat")
	animal3 := createTestAnimal(t, db, group.ID, "Max", "Dog")
	alreadyFostered := createTestAnimal(t, db, group.ID, "Bella", "Dog")
	longAgo := time.Now().AddDate(0, -1, 0).UTC().Truncate(time.Second)
	db.Model(alreadyFostered).Updates(map[string]interface{}{"status": "foster", "last_status_change": longAgo})

	newStatus := "foster"
	bulkReq := BulkUpdateAnimalsRequest{
		AnimalIDs: []uint{animal1.ID, animal2.ID, animal3.ID, alreadyFostered.ID},
		Status:    &newStatus,
	}

	jsonData, _ := json.Marshal(bulkReq)

	c, w := setupAnimalTestContext(user.ID, true)
	c.Request = httptest.NewRequest("PATCH", "/api/v1/admin/animals/bulk", bytes.NewBuffer(jsonData))
	c.Request.Header.Set("Content-Type", "application/json")

	handler := BulkUpdateAnimals(db)
	handler(c)

	if w.Code != http.StatusOK {
		t.Errorf("Expected status %d, got %d. Body: %s", http.StatusOK, w.Code, w.Body.String())
	}

	var response map[string]interface{}
	if err := json.Unmarshal(w.Body.Bytes(), &response); err != nil {
		t.Fatalf("Failed to unmarshal response: %v", err)
	}

	if response["count"].(float64) != 4 {
		t.Errorf("Expected count 4, got %v", response["count"])
	}

	// Verify animals were updated
	var animals []models.Animal
	db.Where("id IN ?", []uint{animal1.ID, animal2.ID, animal3.ID}).Find(&animals)

	for _, animal := range animals {
		if animal.Status != "foster" {
			t.Errorf("Expected animal %s to have status 'foster', got '%s'", animal.Name, animal.Status)
		}
		if animal.LastStatusChange == nil || time.Since(*animal.LastStatusChange) > time.Minute {
			t.Errorf("Expected animal %s to have a new status change date, got %v", animal.Name, animal.LastStatusChange)
		}
	}

	var unchanged models.Animal
	db.First(&unchanged, alreadyFostered.ID)
	if unchanged.LastStatusChange == nil || !unchanged.LastStatusChange.Equal(longAgo) {
		t.Errorf("An animal whose status stays the same must keep its status change date, got %v", unchanged.LastStatusChange)
	}
}

func bulkSetStatus(t *testing.T, db *gorm.DB, userID uint, status string, ids ...uint) {
	t.Helper()
	body, _ := json.Marshal(BulkUpdateAnimalsRequest{AnimalIDs: ids, Status: &status})
	c, w := setupAnimalTestContext(userID, true)
	c.Request = httptest.NewRequest("POST", "/api/admin/animals/bulk-update", bytes.NewBuffer(body))
	c.Request.Header.Set("Content-Type", "application/json")
	BulkUpdateAnimals(db)(c)
	if w.Code != http.StatusOK {
		t.Fatalf("bulk update to %s: %d %s", status, w.Code, w.Body.String())
	}
}

// Bulk edits must keep the bite records that single-animal updates keep.
func TestBulkUpdateAnimals_QuarantineRecords(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "testuser", "test@example.com", true)
	incidents := func(a *models.Animal) []models.AnimalBQIncident {
		var rows []models.AnimalBQIncident
		if err := db.Where("animal_id = ?", a.ID).Order("id").Find(&rows).Error; err != nil {
			t.Fatal(err)
		}
		return rows
	}
	reload := func(a *models.Animal) models.Animal {
		var row models.Animal
		if err := db.First(&row, a.ID).Error; err != nil {
			t.Fatal(err)
		}
		return row
	}
	today := scheduleToday(db)
	isToday := func(at *time.Time) bool { return at != nil && at.Equal(today) }

	oldStart := time.Now().AddDate(0, -6, 0).UTC().Truncate(time.Second)
	oldEnd := oldStart.AddDate(0, 0, 10)
	// An animal an earlier bulk edit took out of quarantine: its incident is
	// still open and its old dates and details are still there.
	rex := createTestAnimal(t, db, group.ID, "Rex", "Dog")
	db.Model(rex).Updates(map[string]interface{}{"quarantine_start_date": oldStart, "quarantine_end_date": oldEnd,
		"quarantine_incident_details": "old bite", "quarantine_approval_status": "granted"})
	db.Create(&models.AnimalBQIncident{AnimalID: rex.ID, StartDate: oldStart})
	// One already in quarantine, which has run past its end date.
	max := createTestAnimal(t, db, group.ID, "Max", "Dog")
	db.Model(max).Updates(map[string]interface{}{"status": "bite_quarantine", "quarantine_start_date": oldStart, "quarantine_end_date": oldEnd})
	db.Create(&models.AnimalBQIncident{AnimalID: max.ID, StartDate: oldStart})

	bulkSetStatus(t, db, user.ID, "bite_quarantine", rex.ID, max.ID)
	a := reload(rex)
	if !isToday(a.QuarantineStartDate) || a.QuarantineEndDate == nil || !a.QuarantineEndDate.After(time.Now()) ||
		a.QuarantineIncidentDetails != "" || a.QuarantineApprovalStatus != "" {
		t.Errorf("entering quarantine must start it afresh: %+v", a)
	}
	if rows := incidents(rex); len(rows) != 2 || !isToday(&rows[1].StartDate) || rows[1].EndDate != nil {
		t.Errorf("entering quarantine must record an incident: %+v", rows)
	}
	if rows := incidents(max); len(rows) != 1 || !reload(max).QuarantineStartDate.Equal(oldStart) {
		t.Errorf("an animal already in quarantine must keep its dates and incident: %+v", rows)
	}

	bulkSetStatus(t, db, user.ID, "available", rex.ID, max.ID)
	if a := reload(rex); a.QuarantineStartDate != nil || a.QuarantineEndDate != nil {
		t.Errorf("leaving quarantine must clear its dates: %+v", a)
	}
	if rows := incidents(rex); rows[0].EndDate != nil || !isToday(rows[1].EndDate) {
		t.Errorf("only the current incident ends today; the old one's end is unknown: %+v", rows)
	}
	if rows := incidents(max); rows[0].EndDate == nil || !rows[0].EndDate.Equal(oldEnd) {
		t.Errorf("a late exit ends on the planned date: %+v", rows)
	}
}

// Leaving or editing a quarantine must not touch an older incident that a bulk
// edit once left open.
func TestUpdateAnimal_LeavesOlderOpenIncidentsAlone(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "testuser", "test@example.com", true)
	animal := createTestAnimal(t, db, group.ID, "Rex", "Dog")
	oldStart := time.Now().AddDate(0, -6, 0).UTC().Truncate(time.Second)
	db.Model(animal).Updates(map[string]interface{}{"quarantine_incident_details": "old bite"})
	db.Create(&models.AnimalBQIncident{AnimalID: animal.ID, StartDate: oldStart, IncidentDetails: "old bite"})
	bothHandlers := map[string]gin.HandlerFunc{
		"group": UpdateAnimal(db, nil, nil),
		"admin": UpdateAnimalAdmin(db, nil, nil),
	}
	for name, handler := range bothHandlers {
		t.Run(name, func(t *testing.T) {
			for _, body := range []string{
				`{"name":"Rex","status":"bite_quarantine"}`,
				`{"name":"Rex","status":"bite_quarantine","quarantine_incident_details":"new bite"}`,
				`{"name":"Rex","status":"available"}`,
			} {
				c, w := setupAnimalTestContext(user.ID, true)
				c.Params = gin.Params{{Key: "id", Value: fmt.Sprint(group.ID)}, {Key: "animalId", Value: fmt.Sprint(animal.ID)}}
				c.Request = httptest.NewRequest("PUT", "/", strings.NewReader(body))
				c.Request.Header.Set("Content-Type", "application/json")
				handler(c)
				if w.Code != http.StatusOK {
					t.Fatalf("%s: %d %s", body, w.Code, w.Body.String())
				}
			}
			var rows []models.AnimalBQIncident
			db.Where("animal_id = ?", animal.ID).Order("id").Find(&rows)
			old, current := rows[0], rows[len(rows)-1]
			if len(rows) < 2 || old.EndDate != nil || old.IncidentDetails != "old bite" {
				t.Errorf("the older incident changed: %+v", rows)
			}
			if current.EndDate == nil || current.IncidentDetails != "new bite" {
				t.Errorf("the current incident wasn't updated and closed: %+v", current)
			}
		})
	}
}

// TestBulkUpdateAnimals_GroupUpdate tests bulk group update
func TestBulkUpdateAnimals_GroupUpdate(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group1 := createAnimalTestUser(t, db, "testuser", "test@example.com", true)

	// Create second group
	group2 := &models.Group{
		Name:        "Group 2",
		Description: "Test group 2",
	}
	db.Create(group2)

	// Create animals in group1
	animal1 := createTestAnimal(t, db, group1.ID, "Rex", "Dog")
	animal2 := createTestAnimal(t, db, group1.ID, "Fluffy", "Cat")

	bulkReq := BulkUpdateAnimalsRequest{
		AnimalIDs: []uint{animal1.ID, animal2.ID},
		GroupID:   &group2.ID,
	}

	jsonData, _ := json.Marshal(bulkReq)

	c, w := setupAnimalTestContext(user.ID, true)
	c.Request = httptest.NewRequest("PATCH", "/api/v1/admin/animals/bulk", bytes.NewBuffer(jsonData))
	c.Request.Header.Set("Content-Type", "application/json")

	handler := BulkUpdateAnimals(db)
	handler(c)

	if w.Code != http.StatusOK {
		t.Errorf("Expected status %d, got %d. Body: %s", http.StatusOK, w.Code, w.Body.String())
	}

	// Verify animals were moved to group2
	var animals []models.Animal
	db.Where("id IN ?", []uint{animal1.ID, animal2.ID}).Find(&animals)

	for _, animal := range animals {
		if animal.GroupID != group2.ID {
			t.Errorf("Expected animal %s to be in group %d, got group %d", animal.Name, group2.ID, animal.GroupID)
		}
	}
}

// TestBulkUpdateAnimals_BothUpdates tests updating both status and group
func TestBulkUpdateAnimals_BothUpdates(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group1 := createAnimalTestUser(t, db, "testuser", "test@example.com", true)

	// Create second group
	group2 := &models.Group{
		Name:        "Group 2",
		Description: "Test group 2",
	}
	db.Create(group2)

	animal := createTestAnimal(t, db, group1.ID, "Rex", "Dog")

	newStatus := "foster"
	bulkReq := BulkUpdateAnimalsRequest{
		AnimalIDs: []uint{animal.ID},
		GroupID:   &group2.ID,
		Status:    &newStatus,
	}

	jsonData, _ := json.Marshal(bulkReq)

	c, w := setupAnimalTestContext(user.ID, true)
	c.Request = httptest.NewRequest("PATCH", "/api/v1/admin/animals/bulk", bytes.NewBuffer(jsonData))
	c.Request.Header.Set("Content-Type", "application/json")

	handler := BulkUpdateAnimals(db)
	handler(c)

	if w.Code != http.StatusOK {
		t.Errorf("Expected status %d, got %d. Body: %s", http.StatusOK, w.Code, w.Body.String())
	}

	// Verify both updates applied
	var updatedAnimal models.Animal
	db.First(&updatedAnimal, animal.ID)

	if updatedAnimal.GroupID != group2.ID {
		t.Errorf("Expected animal to be in group %d, got group %d", group2.ID, updatedAnimal.GroupID)
	}

	if updatedAnimal.Status != "foster" {
		t.Errorf("Expected status 'foster', got '%s'", updatedAnimal.Status)
	}
}

// TestBulkUpdateAnimals_EmptyAnimalIDs tests validation for empty animal IDs
func TestBulkUpdateAnimals_EmptyAnimalIDs(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, _ := createAnimalTestUser(t, db, "testuser", "test@example.com", true)

	newStatus := "foster"
	bulkReq := BulkUpdateAnimalsRequest{
		AnimalIDs: []uint{},
		Status:    &newStatus,
	}

	jsonData, _ := json.Marshal(bulkReq)

	c, w := setupAnimalTestContext(user.ID, true)
	c.Request = httptest.NewRequest("PATCH", "/api/v1/admin/animals/bulk", bytes.NewBuffer(jsonData))
	c.Request.Header.Set("Content-Type", "application/json")

	handler := BulkUpdateAnimals(db)
	handler(c)

	if w.Code != http.StatusBadRequest {
		t.Errorf("Expected status %d, got %d", http.StatusBadRequest, w.Code)
	}

	var response map[string]string
	json.Unmarshal(w.Body.Bytes(), &response)
	if response["error"] != "No animal IDs provided" {
		t.Errorf("Expected error 'No animal IDs provided', got '%s'", response["error"])
	}
}

// TestBulkUpdateAnimals_NoUpdates tests validation for no updates provided
func TestBulkUpdateAnimals_NoUpdates(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "testuser", "test@example.com", true)

	animal := createTestAnimal(t, db, group.ID, "Rex", "Dog")

	bulkReq := BulkUpdateAnimalsRequest{
		AnimalIDs: []uint{animal.ID},
		// No status or group_id provided
	}

	jsonData, _ := json.Marshal(bulkReq)

	c, w := setupAnimalTestContext(user.ID, true)
	c.Request = httptest.NewRequest("PATCH", "/api/v1/admin/animals/bulk", bytes.NewBuffer(jsonData))
	c.Request.Header.Set("Content-Type", "application/json")

	handler := BulkUpdateAnimals(db)
	handler(c)

	if w.Code != http.StatusBadRequest {
		t.Errorf("Expected status %d, got %d", http.StatusBadRequest, w.Code)
	}

	var response map[string]string
	json.Unmarshal(w.Body.Bytes(), &response)
	if response["error"] != "No updates provided" {
		t.Errorf("Expected error 'No updates provided', got '%s'", response["error"])
	}
}

// TestBulkUpdateAnimals_ValidationError tests validation on malformed request
func TestBulkUpdateAnimals_ValidationError(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, _ := createAnimalTestUser(t, db, "testuser", "test@example.com", true)

	// Missing required animal_ids field
	jsonData := []byte(`{"status": "foster"}`)

	c, w := setupAnimalTestContext(user.ID, true)
	c.Request = httptest.NewRequest("PATCH", "/api/v1/admin/animals/bulk", bytes.NewBuffer(jsonData))
	c.Request.Header.Set("Content-Type", "application/json")

	handler := BulkUpdateAnimals(db)
	handler(c)

	if w.Code != http.StatusBadRequest {
		t.Errorf("Expected status %d, got %d", http.StatusBadRequest, w.Code)
	}
}

// TestBulkUpdateAnimals_NonExistentAnimals tests bulk update with non-existent IDs
func TestBulkUpdateAnimals_NonExistentAnimals(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, _ := createAnimalTestUser(t, db, "testuser", "test@example.com", true)

	newStatus := "foster"
	bulkReq := BulkUpdateAnimalsRequest{
		AnimalIDs: []uint{99999, 88888, 77777},
		Status:    &newStatus,
	}

	jsonData, _ := json.Marshal(bulkReq)

	c, w := setupAnimalTestContext(user.ID, true)
	c.Request = httptest.NewRequest("PATCH", "/api/v1/admin/animals/bulk", bytes.NewBuffer(jsonData))
	c.Request.Header.Set("Content-Type", "application/json")

	handler := BulkUpdateAnimals(db)
	handler(c)

	// The handler doesn't check if animals exist - it returns success even if no rows affected
	// This is acceptable behavior for bulk operations
	if w.Code != http.StatusOK {
		t.Errorf("Expected status %d, got %d", http.StatusOK, w.Code)
	}
}

// TestBulkUpdateAnimals_PartialSuccess tests bulk update with mix of valid and invalid IDs
func TestBulkUpdateAnimals_PartialSuccess(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "testuser", "test@example.com", true)

	animal1 := createTestAnimal(t, db, group.ID, "Rex", "Dog")
	animal2 := createTestAnimal(t, db, group.ID, "Fluffy", "Cat")

	newStatus := "foster"
	bulkReq := BulkUpdateAnimalsRequest{
		AnimalIDs: []uint{animal1.ID, animal2.ID, 99999}, // Mix of valid and invalid
		Status:    &newStatus,
	}

	jsonData, _ := json.Marshal(bulkReq)

	c, w := setupAnimalTestContext(user.ID, true)
	c.Request = httptest.NewRequest("PATCH", "/api/v1/admin/animals/bulk", bytes.NewBuffer(jsonData))
	c.Request.Header.Set("Content-Type", "application/json")

	handler := BulkUpdateAnimals(db)
	handler(c)

	if w.Code != http.StatusOK {
		t.Errorf("Expected status %d, got %d", http.StatusOK, w.Code)
	}

	// Verify valid animals were updated
	var animal1Updated, animal2Updated models.Animal
	db.First(&animal1Updated, animal1.ID)
	db.First(&animal2Updated, animal2.ID)

	if animal1Updated.Status != "foster" {
		t.Errorf("Expected animal1 status 'foster', got '%s'", animal1Updated.Status)
	}

	if animal2Updated.Status != "foster" {
		t.Errorf("Expected animal2 status 'foster', got '%s'", animal2Updated.Status)
	}
}

// TestUpdateAnimal_EmptyQuarantineDateString tests that empty string for quarantine_start_date doesn't cause parsing error
// This reproduces the bug where frontend sends "" instead of null
func TestUpdateAnimal_EmptyQuarantineDateString(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "testuser", "test@example.com", false)

	animal := createTestAnimal(t, db, group.ID, "Daisy", "Dog")

	tests := []struct {
		name       string
		jsonBody   string
		wantStatus int
		wantError  bool
	}{
		{
			name:       "empty string for quarantine_start_date",
			jsonBody:   `{"name":"Daisy","species":"Dog","breed":"Border Collie","age":3,"description":"Smart dog","status":"foster","quarantine_start_date":""}`,
			wantStatus: http.StatusOK,
			wantError:  false,
		},
		{
			name:       "null for quarantine_start_date",
			jsonBody:   `{"name":"Daisy","species":"Dog","breed":"Border Collie","age":3,"description":"Smart dog","status":"available","quarantine_start_date":null}`,
			wantStatus: http.StatusOK,
			wantError:  false,
		},
		{
			name:       "omitted quarantine_start_date",
			jsonBody:   `{"name":"Daisy","species":"Dog","breed":"Border Collie","age":3,"description":"Smart dog","status":"available"}`,
			wantStatus: http.StatusOK,
			wantError:  false,
		},
		{
			name:       "valid quarantine_start_date with quarantine status",
			jsonBody:   `{"name":"Daisy","species":"Dog","breed":"Border Collie","age":3,"description":"Smart dog","status":"bite_quarantine","quarantine_start_date":"2024-01-15T10:00:00Z"}`,
			wantStatus: http.StatusOK,
			wantError:  false,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			c, w := setupAnimalTestContext(user.ID, false)
			c.Params = gin.Params{
				{Key: "id", Value: fmt.Sprintf("%d", group.ID)},
				{Key: "animalId", Value: fmt.Sprintf("%d", animal.ID)},
			}
			c.Request = httptest.NewRequest("PUT", fmt.Sprintf("/api/v1/groups/%d/animals/%d", group.ID, animal.ID), bytes.NewBufferString(tt.jsonBody))
			c.Request.Header.Set("Content-Type", "application/json")

			handler := UpdateAnimal(db, nil, &embedding.StubEmbedder{})
			handler(c)

			if w.Code != tt.wantStatus {
				t.Errorf("Expected status %d, got %d. Body: %s", tt.wantStatus, w.Code, w.Body.String())
			}

			if tt.wantError && w.Code == http.StatusOK {
				t.Error("Expected an error but got success")
			}

			if !tt.wantError && w.Code != http.StatusOK {
				t.Errorf("Expected success but got error: %s", w.Body.String())
			}
		})
	}
}

// TestUpdateAnimal_NameHistory tests that name changes are tracked
func TestUpdateAnimal_NameHistory(t *testing.T) {
	db := setupAnimalTestDB(t)

	// Migrate AnimalNameHistory model
	if err := db.AutoMigrate(&models.AnimalNameHistory{}); err != nil {
		t.Fatalf("Failed to migrate AnimalNameHistory: %v", err)
	}

	user, group := createAnimalTestUser(t, db, "testuser", "test@example.com", false)
	animal := createTestAnimal(t, db, group.ID, "OriginalName", "Dog")

	// Update animal name
	updateReq := map[string]interface{}{
		"name":    "NewName",
		"species": "Dog",
		"breed":   "Labrador",
		"age":     3,
		"status":  "available",
	}
	body, _ := json.Marshal(updateReq)

	c, w := setupAnimalTestContext(user.ID, false)
	c.Params = gin.Params{
		{Key: "id", Value: fmt.Sprintf("%d", group.ID)},
		{Key: "animalId", Value: fmt.Sprintf("%d", animal.ID)},
	}
	c.Request = httptest.NewRequest("PUT", fmt.Sprintf("/api/v1/groups/%d/animals/%d", group.ID, animal.ID), bytes.NewBuffer(body))
	c.Request.Header.Set("Content-Type", "application/json")

	handler := UpdateAnimal(db, nil, &embedding.StubEmbedder{})
	handler(c)

	if w.Code != http.StatusOK {
		t.Errorf("Expected status %d, got %d. Body: %s", http.StatusOK, w.Code, w.Body.String())
	}

	// Check that name history was recorded
	var history []models.AnimalNameHistory
	if err := db.Where("animal_id = ?", animal.ID).Find(&history).Error; err != nil {
		t.Fatalf("Failed to query name history: %v", err)
	}

	if len(history) != 1 {
		t.Errorf("Expected 1 name history record, got %d", len(history))
	}

	if len(history) > 0 {
		if history[0].OldName != "OriginalName" {
			t.Errorf("Expected old name 'OriginalName', got '%s'", history[0].OldName)
		}
		if history[0].NewName != "NewName" {
			t.Errorf("Expected new name 'NewName', got '%s'", history[0].NewName)
		}
		if history[0].ChangedBy != user.ID {
			t.Errorf("Expected changed_by %d, got %d", user.ID, history[0].ChangedBy)
		}
	}
}

// TestUpdateAnimal_IsReturned tests the is_returned flag functionality
func TestUpdateAnimal_IsReturned(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "testuser", "test@example.com", false)
	animal := createTestAnimal(t, db, group.ID, "TestAnimal", "Dog")

	tests := []struct {
		name       string
		status     string
		isReturned *bool
		wantValue  bool
	}{
		{
			name:       "archived with is_returned true",
			status:     "archived",
			isReturned: boolPtr(true),
			wantValue:  true,
		},
		{
			name:       "archived with is_returned false",
			status:     "archived",
			isReturned: boolPtr(false),
			wantValue:  false,
		},
		{
			name:       "archived without is_returned (defaults to false)",
			status:     "archived",
			isReturned: nil,
			wantValue:  false,
		},
		{
			name:       "any status with is_returned true",
			status:     "available",
			isReturned: boolPtr(true),
			wantValue:  true,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			updateReq := map[string]interface{}{
				"name":    "TestAnimal",
				"species": "Dog",
				"breed":   "Mixed",
				"age":     3,
				"status":  tt.status,
			}
			if tt.isReturned != nil {
				updateReq["is_returned"] = *tt.isReturned
			}
			body, _ := json.Marshal(updateReq)

			c, w := setupAnimalTestContext(user.ID, false)
			c.Params = gin.Params{
				{Key: "id", Value: fmt.Sprintf("%d", group.ID)},
				{Key: "animalId", Value: fmt.Sprintf("%d", animal.ID)},
			}
			c.Request = httptest.NewRequest("PUT", fmt.Sprintf("/api/v1/groups/%d/animals/%d", group.ID, animal.ID), bytes.NewBuffer(body))
			c.Request.Header.Set("Content-Type", "application/json")

			handler := UpdateAnimal(db, nil, &embedding.StubEmbedder{})
			handler(c)

			if w.Code != http.StatusOK {
				t.Errorf("Expected status %d, got %d. Body: %s", http.StatusOK, w.Code, w.Body.String())
				return
			}

			// Verify is_returned value
			var updatedAnimal models.Animal
			if err := db.First(&updatedAnimal, animal.ID).Error; err != nil {
				t.Fatalf("Failed to query updated animal: %v", err)
			}

			if updatedAnimal.IsReturned != tt.wantValue {
				t.Errorf("Expected is_returned %v, got %v", tt.wantValue, updatedAnimal.IsReturned)
			}
		})
	}
}

// TestGetAnimals_IncludesMediaCounts verifies that GetAnimals returns image_count and video_count for each animal
func TestGetAnimals_IncludesMediaCounts(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "counter", "counter@example.com", false)

	// One animal with 2 images and 1 video
	rich := createTestAnimal(t, db, group.ID, "Biscuit", "Dog")
	animalIDRef := rich.ID
	db.Create(&models.AnimalImage{AnimalID: &animalIDRef, UserID: user.ID, ImageURL: "/img/1.jpg"})
	db.Create(&models.AnimalImage{AnimalID: &animalIDRef, UserID: user.ID, ImageURL: "/img/2.jpg"})
	db.Create(&models.AnimalVideo{AnimalID: animalIDRef, UserID: user.ID, VideoURL: "/vid/1.mp4", ThumbnailURL: "/img/t.jpg"})

	// One animal with no media
	createTestAnimal(t, db, group.ID, "Mochi", "Cat")

	c, w := setupAnimalTestContext(user.ID, false)
	c.Params = gin.Params{{Key: "id", Value: fmt.Sprintf("%d", group.ID)}}
	c.Request = httptest.NewRequest("GET", fmt.Sprintf("/api/v1/groups/%d/animals?status=all", group.ID), nil)

	GetAnimals(db)(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}

	var animals []animalListItem
	if err := json.Unmarshal(w.Body.Bytes(), &animals); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if len(animals) != 2 {
		t.Fatalf("expected 2 animals, got %d", len(animals))
	}

	// Find Biscuit's entry and dereference counts (nil pointer = field absent = bug)
	var imageCount, videoCount int
	for _, a := range animals {
		if a.ID == rich.ID {
			if a.ImageCount == nil {
				t.Fatal("image_count field missing from response")
			}
			if a.VideoCount == nil {
				t.Fatal("video_count field missing from response")
			}
			imageCount = *a.ImageCount
			videoCount = *a.VideoCount
		}
	}

	if imageCount != 2 {
		t.Errorf("expected image_count 2 for Biscuit, got %d", imageCount)
	}
	if videoCount != 1 {
		t.Errorf("expected video_count 1 for Biscuit, got %d", videoCount)
	}

	// Mochi has no media — verify the fields exist and are zero
	for _, a := range animals {
		if a.ID != rich.ID {
			ic, vc := 0, 0
			if a.ImageCount != nil {
				ic = *a.ImageCount
			}
			if a.VideoCount != nil {
				vc = *a.VideoCount
			}
			if ic != 0 || vc != 0 {
				t.Errorf("expected zero counts for Mochi, got images=%d videos=%d", ic, vc)
			}
		}
	}
}

// TestCreateAnimal_IsReturned tests that is_returned is persisted on animal creation
func TestCreateAnimal_IsReturned(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "createreturned", "createreturned@example.com", false)

	reqBody := map[string]interface{}{
		"name":        "ReturnedDog",
		"species":     "Dog",
		"breed":       "Mixed",
		"age":         3,
		"status":      "available",
		"is_returned": true,
	}
	body, _ := json.Marshal(reqBody)

	c, w := setupAnimalTestContext(user.ID, false)
	c.Params = gin.Params{
		{Key: "id", Value: fmt.Sprintf("%d", group.ID)},
	}
	c.Request = httptest.NewRequest("POST", fmt.Sprintf("/api/v1/groups/%d/animals", group.ID), bytes.NewBuffer(body))
	c.Request.Header.Set("Content-Type", "application/json")

	handler := CreateAnimal(db, nil, &embedding.StubEmbedder{})
	handler(c)

	if w.Code != http.StatusCreated {
		t.Fatalf("Expected status %d, got %d. Body: %s", http.StatusCreated, w.Code, w.Body.String())
	}

	var created models.Animal
	if err := json.Unmarshal(w.Body.Bytes(), &created); err != nil {
		t.Fatalf("Failed to parse response: %v", err)
	}

	if !created.IsReturned {
		t.Errorf("Expected is_returned true, got false")
	}
}

// Helper function to create bool pointer
func boolPtr(b bool) *bool {
	return &b
}

// stringPtr returns a pointer to a string literal.
func stringPtr(s string) *string {
	return &s
}

// --- Quarantine approval status tests ---

// TestIsValidApprovalStatus verifies the helper covers all expected cases.
func TestIsValidApprovalStatus(t *testing.T) {
	cases := []struct {
		input *string
		want  bool
	}{
		{nil, true},
		{stringPtr(""), true},
		{stringPtr("requested"), true},
		{stringPtr("granted"), true},
		{stringPtr("approved"), false},
		{stringPtr("GRANTED"), false},
		{stringPtr("yes"), false},
	}
	for _, tc := range cases {
		label := "nil"
		if tc.input != nil {
			label = *tc.input
		}
		if got := isValidApprovalStatus(tc.input); got != tc.want {
			t.Errorf("isValidApprovalStatus(%q) = %v, want %v", label, got, tc.want)
		}
	}
}

// TestCreateAnimal_WithApprovalStatus verifies that approval status is persisted on create.
func TestCreateAnimal_WithApprovalStatus(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "adminuser", "admin@example.com", false)

	approvalStatus := "requested"
	reqBody := AnimalRequest{
		Name:                     "Fluffy",
		Species:                  "Cat",
		Status:                   "bite_quarantine",
		QuarantineApprovalStatus: &approvalStatus,
	}
	body, _ := json.Marshal(reqBody)

	c, w := setupAnimalTestContext(user.ID, false)
	c.Params = gin.Params{{Key: "id", Value: fmt.Sprintf("%d", group.ID)}}
	c.Request = httptest.NewRequest("POST", "/", bytes.NewBuffer(body))
	c.Request.Header.Set("Content-Type", "application/json")

	CreateAnimal(db, nil, &embedding.StubEmbedder{})(c)

	if w.Code != http.StatusCreated {
		t.Fatalf("Expected 201, got %d: %s", w.Code, w.Body.String())
	}
	var created models.Animal
	json.Unmarshal(w.Body.Bytes(), &created)
	if created.QuarantineApprovalStatus != "requested" {
		t.Errorf("Expected approval_status 'requested', got %q", created.QuarantineApprovalStatus)
	}
	if created.QuarantineApprovalDate == nil {
		t.Error("Expected approval_date to be set, got nil")
	}
}

// TestUpdateAnimal_InvalidApprovalStatus verifies HTTP 400 for bad values.
func TestUpdateAnimal_InvalidApprovalStatus(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "adminuser2", "admin2@example.com", false)
	animal := createTestAnimal(t, db, group.ID, "Rex", "Dog")

	badStatus := "approved"
	reqBody := AnimalRequest{
		Name:                     animal.Name,
		QuarantineApprovalStatus: &badStatus,
	}
	body, _ := json.Marshal(reqBody)

	c, w := setupAnimalTestContext(user.ID, false)
	c.Params = gin.Params{
		{Key: "id", Value: fmt.Sprintf("%d", group.ID)},
		{Key: "animalId", Value: fmt.Sprintf("%d", animal.ID)},
	}
	c.Request = httptest.NewRequest("PUT", "/", bytes.NewBuffer(body))
	c.Request.Header.Set("Content-Type", "application/json")

	UpdateAnimal(db, nil, &embedding.StubEmbedder{})(c)

	if w.Code != http.StatusBadRequest {
		t.Errorf("Expected 400, got %d: %s", w.Code, w.Body.String())
	}
}

// TestUpdateAnimal_ApprovalStatusSet verifies approval date is stamped when status is set.
func TestUpdateAnimal_ApprovalStatusSet(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "adminuser3", "admin3@example.com", false)

	now := time.Now()
	animal := &models.Animal{
		GroupID:             group.ID,
		Name:                "Buddy",
		Species:             "Dog",
		Status:              "bite_quarantine",
		ArrivalDate:         &now,
		LastStatusChange:    &now,
		QuarantineStartDate: &now,
	}
	db.Create(animal)

	newStatus := "granted"
	reqBody := AnimalRequest{
		Name:                     "Buddy",
		Status:                   "bite_quarantine",
		QuarantineApprovalStatus: &newStatus,
	}
	body, _ := json.Marshal(reqBody)

	c, w := setupAnimalTestContext(user.ID, false)
	c.Params = gin.Params{
		{Key: "id", Value: fmt.Sprintf("%d", group.ID)},
		{Key: "animalId", Value: fmt.Sprintf("%d", animal.ID)},
	}
	c.Request = httptest.NewRequest("PUT", "/", bytes.NewBuffer(body))
	c.Request.Header.Set("Content-Type", "application/json")

	UpdateAnimal(db, nil, &embedding.StubEmbedder{})(c)

	if w.Code != http.StatusOK {
		t.Fatalf("Expected 200, got %d: %s", w.Code, w.Body.String())
	}
	var updated models.Animal
	db.First(&updated, animal.ID)
	if updated.QuarantineApprovalStatus != "granted" {
		t.Errorf("Expected approval_status 'granted', got %q", updated.QuarantineApprovalStatus)
	}
	if updated.QuarantineApprovalDate == nil {
		t.Error("Expected approval_date to be set, got nil")
	}
}

// TestUpdateAnimal_ApprovalStatusCleared verifies approval date is cleared when status is reset.
func TestUpdateAnimal_ApprovalStatusCleared(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "adminuser4", "admin4@example.com", false)

	now := time.Now()
	animal := &models.Animal{
		GroupID:                  group.ID,
		Name:                     "Max",
		Species:                  "Dog",
		Status:                   "bite_quarantine",
		ArrivalDate:              &now,
		LastStatusChange:         &now,
		QuarantineStartDate:      &now,
		QuarantineApprovalStatus: "granted",
		QuarantineApprovalDate:   &now,
	}
	db.Create(animal)

	clearStatus := ""
	reqBody := AnimalRequest{
		Name:                     "Max",
		Status:                   "bite_quarantine",
		QuarantineApprovalStatus: &clearStatus,
	}
	body, _ := json.Marshal(reqBody)

	c, w := setupAnimalTestContext(user.ID, false)
	c.Params = gin.Params{
		{Key: "id", Value: fmt.Sprintf("%d", group.ID)},
		{Key: "animalId", Value: fmt.Sprintf("%d", animal.ID)},
	}
	c.Request = httptest.NewRequest("PUT", "/", bytes.NewBuffer(body))
	c.Request.Header.Set("Content-Type", "application/json")

	UpdateAnimal(db, nil, &embedding.StubEmbedder{})(c)

	if w.Code != http.StatusOK {
		t.Fatalf("Expected 200, got %d: %s", w.Code, w.Body.String())
	}
	var updated models.Animal
	db.First(&updated, animal.ID)
	if updated.QuarantineApprovalStatus != "" {
		t.Errorf("Expected approval_status '', got %q", updated.QuarantineApprovalStatus)
	}
	if updated.QuarantineApprovalDate != nil {
		t.Error("Expected approval_date to be nil, got non-nil")
	}
}

// TestUpdateAnimal_ApprovalNotClearedWhenOmitted verifies that omitting the field doesn't clear it.
func TestUpdateAnimal_ApprovalNotClearedWhenOmitted(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "adminuser5", "admin5@example.com", false)

	now := time.Now()
	animal := &models.Animal{
		GroupID:                  group.ID,
		Name:                     "Luna",
		Species:                  "Cat",
		Status:                   "bite_quarantine",
		ArrivalDate:              &now,
		LastStatusChange:         &now,
		QuarantineStartDate:      &now,
		QuarantineApprovalStatus: "requested",
		QuarantineApprovalDate:   &now,
	}
	db.Create(animal)

	// Update description only — no quarantine_approval_status in payload
	reqBody := AnimalRequest{
		Name:        "Luna",
		Status:      "bite_quarantine",
		Description: "Updated description",
		// QuarantineApprovalStatus is nil (omitted)
	}
	body, _ := json.Marshal(reqBody)

	c, w := setupAnimalTestContext(user.ID, false)
	c.Params = gin.Params{
		{Key: "id", Value: fmt.Sprintf("%d", group.ID)},
		{Key: "animalId", Value: fmt.Sprintf("%d", animal.ID)},
	}
	c.Request = httptest.NewRequest("PUT", "/", bytes.NewBuffer(body))
	c.Request.Header.Set("Content-Type", "application/json")

	UpdateAnimal(db, nil, &embedding.StubEmbedder{})(c)

	if w.Code != http.StatusOK {
		t.Fatalf("Expected 200, got %d: %s", w.Code, w.Body.String())
	}
	var updated models.Animal
	db.First(&updated, animal.ID)
	if updated.QuarantineApprovalStatus != "requested" {
		t.Errorf("Expected approval_status to remain 'requested', got %q", updated.QuarantineApprovalStatus)
	}
}

// TestUpdateAnimal_ApprovalClearedOnTransitionToAvailable verifies both fields clear when leaving quarantine.
func TestUpdateAnimal_ApprovalClearedOnTransitionToAvailable(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "adminuser6", "admin6@example.com", false)

	now := time.Now()
	animal := &models.Animal{
		GroupID:                  group.ID,
		Name:                     "Cleo",
		Species:                  "Cat",
		Status:                   "bite_quarantine",
		ArrivalDate:              &now,
		LastStatusChange:         &now,
		QuarantineStartDate:      &now,
		QuarantineApprovalStatus: "granted",
		QuarantineApprovalDate:   &now,
	}
	db.Create(animal)

	reqBody := AnimalRequest{
		Name:   "Cleo",
		Status: "available",
	}
	body, _ := json.Marshal(reqBody)

	c, w := setupAnimalTestContext(user.ID, false)
	c.Params = gin.Params{
		{Key: "id", Value: fmt.Sprintf("%d", group.ID)},
		{Key: "animalId", Value: fmt.Sprintf("%d", animal.ID)},
	}
	c.Request = httptest.NewRequest("PUT", "/", bytes.NewBuffer(body))
	c.Request.Header.Set("Content-Type", "application/json")

	UpdateAnimal(db, nil, &embedding.StubEmbedder{})(c)

	if w.Code != http.StatusOK {
		t.Fatalf("Expected 200, got %d: %s", w.Code, w.Body.String())
	}
	var updated models.Animal
	db.First(&updated, animal.ID)
	if updated.QuarantineApprovalStatus != "" {
		t.Errorf("Expected approval_status '', got %q", updated.QuarantineApprovalStatus)
	}
	if updated.QuarantineApprovalDate != nil {
		t.Error("Expected approval_date to be nil after leaving quarantine, got non-nil")
	}
}

// TestUpdateAnimal_ApprovalClearedOnTransitionToFoster verifies both fields clear on foster transition too.
func TestUpdateAnimal_ApprovalClearedOnTransitionToFoster(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "adminuser7", "admin7@example.com", false)

	now := time.Now()
	animal := &models.Animal{
		GroupID:                  group.ID,
		Name:                     "Biscuit",
		Species:                  "Dog",
		Status:                   "bite_quarantine",
		ArrivalDate:              &now,
		LastStatusChange:         &now,
		QuarantineStartDate:      &now,
		QuarantineApprovalStatus: "requested",
		QuarantineApprovalDate:   &now,
	}
	db.Create(animal)

	reqBody := AnimalRequest{
		Name:   "Biscuit",
		Status: "foster",
	}
	body, _ := json.Marshal(reqBody)

	c, w := setupAnimalTestContext(user.ID, false)
	c.Params = gin.Params{
		{Key: "id", Value: fmt.Sprintf("%d", group.ID)},
		{Key: "animalId", Value: fmt.Sprintf("%d", animal.ID)},
	}
	c.Request = httptest.NewRequest("PUT", "/", bytes.NewBuffer(body))
	c.Request.Header.Set("Content-Type", "application/json")

	UpdateAnimal(db, nil, &embedding.StubEmbedder{})(c)

	if w.Code != http.StatusOK {
		t.Fatalf("Expected 200, got %d: %s", w.Code, w.Body.String())
	}
	var updated models.Animal
	db.First(&updated, animal.ID)
	if updated.QuarantineApprovalStatus != "" {
		t.Errorf("Expected approval_status '' after foster transition, got %q", updated.QuarantineApprovalStatus)
	}
	if updated.QuarantineApprovalDate != nil {
		t.Error("Expected approval_date to be nil after foster transition, got non-nil")
	}
}

// TestCreateAnimal_DefaultApprovalStatusWhenOmitted verifies that creating a bite_quarantine
// animal without an explicit quarantine_approval_status stores "requested" (the GORM default).
func TestCreateAnimal_DefaultApprovalStatusWhenOmitted(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "defaultstatus", "defaultstatus@example.com", false)

	// No QuarantineApprovalStatus field — should default to "requested"
	reqBody := AnimalRequest{
		Name:    "Pepper",
		Species: "Cat",
		Status:  "bite_quarantine",
		// QuarantineApprovalStatus intentionally omitted (nil)
	}
	body, _ := json.Marshal(reqBody)

	c, w := setupAnimalTestContext(user.ID, false)
	c.Params = gin.Params{{Key: "id", Value: fmt.Sprintf("%d", group.ID)}}
	c.Request = httptest.NewRequest("POST", "/", bytes.NewBuffer(body))
	c.Request.Header.Set("Content-Type", "application/json")

	CreateAnimal(db, nil, &embedding.StubEmbedder{})(c)

	if w.Code != http.StatusCreated {
		t.Fatalf("Expected 201, got %d: %s", w.Code, w.Body.String())
	}
	var created models.Animal
	if err := json.Unmarshal(w.Body.Bytes(), &created); err != nil {
		t.Fatalf("Failed to unmarshal response: %v", err)
	}
	if created.QuarantineApprovalStatus != "requested" {
		t.Errorf("Expected default approval_status 'requested', got %q", created.QuarantineApprovalStatus)
	}
	// Date should NOT be set since no explicit status was provided by the handler
	if created.QuarantineApprovalDate != nil {
		t.Error("Expected approval_date to be nil when status defaulted via GORM, got non-nil")
	}
}

func TestCreateAnimal_BiteQuarantine_DefaultEndDate(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "testuser", "test@example.com", false)

	startDate := time.Date(2025, 11, 3, 0, 0, 0, 0, time.UTC) // Monday
	animalReq := AnimalRequest{
		Name:    "Rex",
		Species: "Dog",
		Status:  "bite_quarantine",
		QuarantineStartDate: NullableTime{
			Time:  &startDate,
			Valid: true,
		},
	}
	jsonData, _ := json.Marshal(animalReq)

	c, w := setupAnimalTestContext(user.ID, false)
	c.Params = gin.Params{{Key: "id", Value: fmt.Sprintf("%d", group.ID)}}
	c.Request = httptest.NewRequest("POST", fmt.Sprintf("/api/v1/groups/%d/animals", group.ID), bytes.NewBuffer(jsonData))
	c.Request.Header.Set("Content-Type", "application/json")

	handler := CreateAnimal(db, nil, &embedding.StubEmbedder{})
	handler(c)

	if w.Code != http.StatusCreated {
		t.Fatalf("Expected status %d, got %d. Body: %s", http.StatusCreated, w.Code, w.Body.String())
	}

	var created models.Animal
	if err := json.Unmarshal(w.Body.Bytes(), &created); err != nil {
		t.Fatalf("Failed to unmarshal response: %v", err)
	}

	expectedEnd := time.Date(2025, 11, 13, 0, 0, 0, 0, time.UTC) // Thursday, 10 days later
	if created.QuarantineEndDate == nil {
		t.Fatal("Expected QuarantineEndDate to be set")
	} else if !created.QuarantineEndDate.Equal(expectedEnd) {
		t.Errorf("Expected QuarantineEndDate %v, got %v", expectedEnd, *created.QuarantineEndDate)
	}
}

func TestCreateAnimal_BiteQuarantine_ExplicitEndDate(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "testuser", "test@example.com", false)

	startDate := time.Date(2025, 11, 3, 0, 0, 0, 0, time.UTC)
	endDate := time.Date(2025, 11, 20, 0, 0, 0, 0, time.UTC) // vet-extended end date
	animalReq := AnimalRequest{
		Name:    "Rex",
		Species: "Dog",
		Status:  "bite_quarantine",
		QuarantineStartDate: NullableTime{
			Time:  &startDate,
			Valid: true,
		},
		QuarantineEndDate: NullableTime{
			Time:  &endDate,
			Valid: true,
		},
	}
	jsonData, _ := json.Marshal(animalReq)

	c, w := setupAnimalTestContext(user.ID, false)
	c.Params = gin.Params{{Key: "id", Value: fmt.Sprintf("%d", group.ID)}}
	c.Request = httptest.NewRequest("POST", fmt.Sprintf("/api/v1/groups/%d/animals", group.ID), bytes.NewBuffer(jsonData))
	c.Request.Header.Set("Content-Type", "application/json")

	handler := CreateAnimal(db, nil, &embedding.StubEmbedder{})
	handler(c)

	if w.Code != http.StatusCreated {
		t.Fatalf("Expected status %d, got %d. Body: %s", http.StatusCreated, w.Code, w.Body.String())
	}

	var created models.Animal
	if err := json.Unmarshal(w.Body.Bytes(), &created); err != nil {
		t.Fatalf("Failed to unmarshal response: %v", err)
	}

	if created.QuarantineEndDate == nil {
		t.Fatal("Expected QuarantineEndDate to be set")
	} else if !created.QuarantineEndDate.Equal(endDate) {
		t.Errorf("Expected QuarantineEndDate %v, got %v", endDate, *created.QuarantineEndDate)
	}
}

func TestCreateAnimal_BiteQuarantine_EndDateBeforeStartDate(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "testuser", "test@example.com", false)

	startDate := time.Date(2025, 11, 10, 0, 0, 0, 0, time.UTC)
	endDate := time.Date(2025, 11, 5, 0, 0, 0, 0, time.UTC) // before start
	animalReq := AnimalRequest{
		Name:    "Rex",
		Species: "Dog",
		Status:  "bite_quarantine",
		QuarantineStartDate: NullableTime{
			Time:  &startDate,
			Valid: true,
		},
		QuarantineEndDate: NullableTime{
			Time:  &endDate,
			Valid: true,
		},
	}
	jsonData, _ := json.Marshal(animalReq)

	c, w := setupAnimalTestContext(user.ID, false)
	c.Params = gin.Params{{Key: "id", Value: fmt.Sprintf("%d", group.ID)}}
	c.Request = httptest.NewRequest("POST", fmt.Sprintf("/api/v1/groups/%d/animals", group.ID), bytes.NewBuffer(jsonData))
	c.Request.Header.Set("Content-Type", "application/json")

	handler := CreateAnimal(db, nil, &embedding.StubEmbedder{})
	handler(c)

	if w.Code != http.StatusBadRequest {
		t.Errorf("Expected status %d, got %d. Body: %s", http.StatusBadRequest, w.Code, w.Body.String())
	}
}

func TestUpdateAnimal_BiteQuarantine_DefaultEndDate(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "testuser", "test@example.com", false)
	animal := createTestAnimal(t, db, group.ID, "Rex", "Dog")

	startDate := time.Date(2025, 11, 3, 0, 0, 0, 0, time.UTC) // Monday
	updateReq := AnimalRequest{
		Name:    "Rex",
		Species: "Dog",
		Status:  "bite_quarantine",
		QuarantineStartDate: NullableTime{
			Time:  &startDate,
			Valid: true,
		},
	}
	jsonData, _ := json.Marshal(updateReq)

	c, w := setupAnimalTestContext(user.ID, false)
	c.Params = gin.Params{
		{Key: "id", Value: fmt.Sprintf("%d", group.ID)},
		{Key: "animalId", Value: fmt.Sprintf("%d", animal.ID)},
	}
	c.Request = httptest.NewRequest("PUT", fmt.Sprintf("/api/v1/groups/%d/animals/%d", group.ID, animal.ID), bytes.NewBuffer(jsonData))
	c.Request.Header.Set("Content-Type", "application/json")

	handler := UpdateAnimal(db, nil, &embedding.StubEmbedder{})
	handler(c)

	if w.Code != http.StatusOK {
		t.Fatalf("Expected status %d, got %d. Body: %s", http.StatusOK, w.Code, w.Body.String())
	}

	var updated models.Animal
	if err := json.Unmarshal(w.Body.Bytes(), &updated); err != nil {
		t.Fatalf("Failed to unmarshal response: %v", err)
	}

	expectedEnd := time.Date(2025, 11, 13, 0, 0, 0, 0, time.UTC)
	if updated.QuarantineEndDate == nil {
		t.Fatal("Expected QuarantineEndDate to be set")
	} else if !updated.QuarantineEndDate.Equal(expectedEnd) {
		t.Errorf("Expected QuarantineEndDate %v, got %v", expectedEnd, *updated.QuarantineEndDate)
	}
}

func TestUpdateAnimal_BiteQuarantine_ExplicitEndDate(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "testuser", "test@example.com", false)
	animal := createTestAnimal(t, db, group.ID, "Rex", "Dog")

	startDate := time.Date(2025, 11, 3, 0, 0, 0, 0, time.UTC)
	endDate := time.Date(2025, 11, 20, 0, 0, 0, 0, time.UTC)
	updateReq := AnimalRequest{
		Name:    "Rex",
		Species: "Dog",
		Status:  "bite_quarantine",
		QuarantineStartDate: NullableTime{
			Time:  &startDate,
			Valid: true,
		},
		QuarantineEndDate: NullableTime{
			Time:  &endDate,
			Valid: true,
		},
	}
	jsonData, _ := json.Marshal(updateReq)

	c, w := setupAnimalTestContext(user.ID, false)
	c.Params = gin.Params{
		{Key: "id", Value: fmt.Sprintf("%d", group.ID)},
		{Key: "animalId", Value: fmt.Sprintf("%d", animal.ID)},
	}
	c.Request = httptest.NewRequest("PUT", fmt.Sprintf("/api/v1/groups/%d/animals/%d", group.ID, animal.ID), bytes.NewBuffer(jsonData))
	c.Request.Header.Set("Content-Type", "application/json")

	handler := UpdateAnimal(db, nil, &embedding.StubEmbedder{})
	handler(c)

	if w.Code != http.StatusOK {
		t.Fatalf("Expected status %d, got %d. Body: %s", http.StatusOK, w.Code, w.Body.String())
	}

	var updated models.Animal
	if err := json.Unmarshal(w.Body.Bytes(), &updated); err != nil {
		t.Fatalf("Failed to unmarshal response: %v", err)
	}

	if updated.QuarantineEndDate == nil {
		t.Fatal("Expected QuarantineEndDate to be set")
	} else if !updated.QuarantineEndDate.Equal(endDate) {
		t.Errorf("Expected QuarantineEndDate %v, got %v", endDate, *updated.QuarantineEndDate)
	}
}

func TestUpdateAnimal_BiteQuarantine_EndDateBeforeStartDate(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "testuser", "test@example.com", false)
	animal := createTestAnimal(t, db, group.ID, "Rex", "Dog")

	startDate := time.Date(2025, 11, 10, 0, 0, 0, 0, time.UTC)
	endDate := time.Date(2025, 11, 5, 0, 0, 0, 0, time.UTC)
	updateReq := AnimalRequest{
		Name:    "Rex",
		Species: "Dog",
		Status:  "bite_quarantine",
		QuarantineStartDate: NullableTime{
			Time:  &startDate,
			Valid: true,
		},
		QuarantineEndDate: NullableTime{
			Time:  &endDate,
			Valid: true,
		},
	}
	jsonData, _ := json.Marshal(updateReq)

	c, w := setupAnimalTestContext(user.ID, false)
	c.Params = gin.Params{
		{Key: "id", Value: fmt.Sprintf("%d", group.ID)},
		{Key: "animalId", Value: fmt.Sprintf("%d", animal.ID)},
	}
	c.Request = httptest.NewRequest("PUT", fmt.Sprintf("/api/v1/groups/%d/animals/%d", group.ID, animal.ID), bytes.NewBuffer(jsonData))
	c.Request.Header.Set("Content-Type", "application/json")

	handler := UpdateAnimal(db, nil, &embedding.StubEmbedder{})
	handler(c)

	if w.Code != http.StatusBadRequest {
		t.Errorf("Expected status %d, got %d. Body: %s", http.StatusBadRequest, w.Code, w.Body.String())
	}
}

func TestUpdateAnimal_EditEndDateOnly_WhileInQuarantine(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "testuser", "test@example.com", false)
	animal := createTestAnimal(t, db, group.ID, "Rex", "Dog")

	startDate := time.Date(2025, 11, 3, 0, 0, 0, 0, time.UTC)
	defaultEnd := time.Date(2025, 11, 13, 0, 0, 0, 0, time.UTC)
	if err := db.Model(animal).Updates(map[string]interface{}{
		"status":                "bite_quarantine",
		"quarantine_start_date": startDate,
		"quarantine_end_date":   defaultEnd,
	}).Error; err != nil {
		t.Fatalf("Failed to seed animal into quarantine: %v", err)
	}

	overrideEnd := time.Date(2025, 11, 24, 0, 0, 0, 0, time.UTC) // vet extended quarantine
	updateReq := AnimalRequest{
		Name:    "Rex",
		Species: "Dog",
		Status:  "bite_quarantine",
		QuarantineEndDate: NullableTime{
			Time:  &overrideEnd,
			Valid: true,
		},
	}
	jsonData, _ := json.Marshal(updateReq)

	c, w := setupAnimalTestContext(user.ID, false)
	c.Params = gin.Params{
		{Key: "id", Value: fmt.Sprintf("%d", group.ID)},
		{Key: "animalId", Value: fmt.Sprintf("%d", animal.ID)},
	}
	c.Request = httptest.NewRequest("PUT", fmt.Sprintf("/api/v1/groups/%d/animals/%d", group.ID, animal.ID), bytes.NewBuffer(jsonData))
	c.Request.Header.Set("Content-Type", "application/json")

	handler := UpdateAnimal(db, nil, &embedding.StubEmbedder{})
	handler(c)

	if w.Code != http.StatusOK {
		t.Fatalf("Expected status %d, got %d. Body: %s", http.StatusOK, w.Code, w.Body.String())
	}

	var got models.Animal
	if err := db.First(&got, animal.ID).Error; err != nil {
		t.Fatalf("Failed to reload animal: %v", err)
	}
	if got.QuarantineEndDate == nil || !got.QuarantineEndDate.Equal(overrideEnd) {
		t.Errorf("Expected QuarantineEndDate override %v, got %v", overrideEnd, got.QuarantineEndDate)
	}
	if got.QuarantineStartDate == nil || !got.QuarantineStartDate.Equal(startDate) {
		t.Errorf("Expected QuarantineStartDate to remain %v, got %v", startDate, got.QuarantineStartDate)
	}
}

func TestUpdateAnimal_ChangeStartDate_RecomputesEndDate(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "testuser", "test@example.com", false)
	animal := createTestAnimal(t, db, group.ID, "Rex", "Dog")

	originalStart := time.Date(2025, 11, 3, 0, 0, 0, 0, time.UTC)
	overrideEnd := time.Date(2025, 11, 24, 0, 0, 0, 0, time.UTC) // previously overridden
	if err := db.Model(animal).Updates(map[string]interface{}{
		"status":                "bite_quarantine",
		"quarantine_start_date": originalStart,
		"quarantine_end_date":   overrideEnd,
	}).Error; err != nil {
		t.Fatalf("Failed to seed animal into quarantine: %v", err)
	}

	newStart := time.Date(2025, 11, 10, 0, 0, 0, 0, time.UTC) // Monday, one week later
	updateReq := AnimalRequest{
		Name:    "Rex",
		Species: "Dog",
		Status:  "bite_quarantine",
		QuarantineStartDate: NullableTime{
			Time:  &newStart,
			Valid: true,
		},
	}
	jsonData, _ := json.Marshal(updateReq)

	c, w := setupAnimalTestContext(user.ID, false)
	c.Params = gin.Params{
		{Key: "id", Value: fmt.Sprintf("%d", group.ID)},
		{Key: "animalId", Value: fmt.Sprintf("%d", animal.ID)},
	}
	c.Request = httptest.NewRequest("PUT", fmt.Sprintf("/api/v1/groups/%d/animals/%d", group.ID, animal.ID), bytes.NewBuffer(jsonData))
	c.Request.Header.Set("Content-Type", "application/json")

	handler := UpdateAnimal(db, nil, &embedding.StubEmbedder{})
	handler(c)

	if w.Code != http.StatusOK {
		t.Fatalf("Expected status %d, got %d. Body: %s", http.StatusOK, w.Code, w.Body.String())
	}

	var got models.Animal
	if err := db.First(&got, animal.ID).Error; err != nil {
		t.Fatalf("Failed to reload animal: %v", err)
	}
	expectedEnd := time.Date(2025, 11, 20, 0, 0, 0, 0, time.UTC) // 10 days after new start (Thursday)
	if got.QuarantineEndDate == nil || !got.QuarantineEndDate.Equal(expectedEnd) {
		t.Errorf("Expected recomputed QuarantineEndDate %v, got %v", expectedEnd, got.QuarantineEndDate)
	}
}

func TestUpdateAnimal_EditUnrelatedField_KeepsEndDate(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "testuser", "test@example.com", false)
	animal := createTestAnimal(t, db, group.ID, "Rex", "Dog")

	startDate := time.Date(2025, 11, 3, 0, 0, 0, 0, time.UTC)
	overrideEnd := time.Date(2025, 11, 24, 0, 0, 0, 0, time.UTC)
	if err := db.Model(animal).Updates(map[string]interface{}{
		"status":                "bite_quarantine",
		"quarantine_start_date": startDate,
		"quarantine_end_date":   overrideEnd,
	}).Error; err != nil {
		t.Fatalf("Failed to seed animal into quarantine: %v", err)
	}

	updateReq := AnimalRequest{
		Name:         "Rex",
		Species:      "Dog",
		Status:       "bite_quarantine",
		TrainerNotes: "Needs a muzzle for vet visits.",
	}
	jsonData, _ := json.Marshal(updateReq)

	c, w := setupAnimalTestContext(user.ID, false)
	c.Params = gin.Params{
		{Key: "id", Value: fmt.Sprintf("%d", group.ID)},
		{Key: "animalId", Value: fmt.Sprintf("%d", animal.ID)},
	}
	c.Request = httptest.NewRequest("PUT", fmt.Sprintf("/api/v1/groups/%d/animals/%d", group.ID, animal.ID), bytes.NewBuffer(jsonData))
	c.Request.Header.Set("Content-Type", "application/json")

	handler := UpdateAnimal(db, nil, &embedding.StubEmbedder{})
	handler(c)

	if w.Code != http.StatusOK {
		t.Fatalf("Expected status %d, got %d. Body: %s", http.StatusOK, w.Code, w.Body.String())
	}

	var got models.Animal
	if err := db.First(&got, animal.ID).Error; err != nil {
		t.Fatalf("Failed to reload animal: %v", err)
	}
	if got.QuarantineEndDate == nil || !got.QuarantineEndDate.Equal(overrideEnd) {
		t.Errorf("Expected QuarantineEndDate to remain %v, got %v", overrideEnd, got.QuarantineEndDate)
	}
}

func TestUpdateAnimal_LeaveQuarantine_ClearsEndDate(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "testuser", "test@example.com", false)
	animal := createTestAnimal(t, db, group.ID, "Rex", "Dog")

	startDate := time.Date(2025, 11, 3, 0, 0, 0, 0, time.UTC)
	endDate := time.Date(2025, 11, 13, 0, 0, 0, 0, time.UTC)
	if err := db.Model(animal).Updates(map[string]interface{}{
		"status":                "bite_quarantine",
		"quarantine_start_date": startDate,
		"quarantine_end_date":   endDate,
	}).Error; err != nil {
		t.Fatalf("Failed to seed animal into quarantine: %v", err)
	}

	updateReq := AnimalRequest{
		Name:    "Rex",
		Species: "Dog",
		Status:  "available",
	}
	jsonData, _ := json.Marshal(updateReq)

	c, w := setupAnimalTestContext(user.ID, false)
	c.Params = gin.Params{
		{Key: "id", Value: fmt.Sprintf("%d", group.ID)},
		{Key: "animalId", Value: fmt.Sprintf("%d", animal.ID)},
	}
	c.Request = httptest.NewRequest("PUT", fmt.Sprintf("/api/v1/groups/%d/animals/%d", group.ID, animal.ID), bytes.NewBuffer(jsonData))
	c.Request.Header.Set("Content-Type", "application/json")

	handler := UpdateAnimal(db, nil, &embedding.StubEmbedder{})
	handler(c)

	if w.Code != http.StatusOK {
		t.Fatalf("Expected status %d, got %d. Body: %s", http.StatusOK, w.Code, w.Body.String())
	}

	var got models.Animal
	if err := db.First(&got, animal.ID).Error; err != nil {
		t.Fatalf("Failed to reload animal: %v", err)
	}
	if got.QuarantineEndDate != nil {
		t.Errorf("Expected QuarantineEndDate to be cleared, got %v", got.QuarantineEndDate)
	}
}

// TestUpdateAnimal_LeaveQuarantine_EarlyExit_CapsEndDateAtToday verifies that when an
// animal leaves bite_quarantine before its stored end date has arrived (no explicit
// end date provided), the closed incident is stamped with today, not the future stored
// date.
func TestUpdateAnimal_LeaveQuarantine_EarlyExit_CapsEndDateAtToday(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "testuser", "test@example.com", false)
	animal := createTestAnimal(t, db, group.ID, "Rex", "Dog")

	startDate := time.Now().Add(-2 * 24 * time.Hour)
	futureEndDate := time.Now().Add(7 * 24 * time.Hour) // stored end date still a week out
	if err := db.Model(animal).Updates(map[string]interface{}{
		"status":                "bite_quarantine",
		"quarantine_start_date": startDate,
		"quarantine_end_date":   futureEndDate,
	}).Error; err != nil {
		t.Fatalf("Failed to seed animal into quarantine: %v", err)
	}
	if err := db.Create(&models.AnimalBQIncident{
		AnimalID:  animal.ID,
		StartDate: startDate,
	}).Error; err != nil {
		t.Fatalf("seed incident row: %v", err)
	}

	today := scheduleToday(db)
	updateReq := AnimalRequest{
		Name:    "Rex",
		Species: "Dog",
		Status:  "available",
	}
	jsonData, _ := json.Marshal(updateReq)

	c, w := setupAnimalTestContext(user.ID, false)
	c.Params = gin.Params{
		{Key: "id", Value: fmt.Sprintf("%d", group.ID)},
		{Key: "animalId", Value: fmt.Sprintf("%d", animal.ID)},
	}
	c.Request = httptest.NewRequest("PUT", fmt.Sprintf("/api/v1/groups/%d/animals/%d", group.ID, animal.ID), bytes.NewBuffer(jsonData))
	c.Request.Header.Set("Content-Type", "application/json")

	handler := UpdateAnimal(db, nil, &embedding.StubEmbedder{})
	handler(c)

	if w.Code != http.StatusOK {
		t.Fatalf("Expected status %d, got %d. Body: %s", http.StatusOK, w.Code, w.Body.String())
	}

	var incident models.AnimalBQIncident
	if err := db.Where("animal_id = ?", animal.ID).First(&incident).Error; err != nil {
		t.Fatalf("reload incident row: %v", err)
	}
	if incident.EndDate == nil {
		t.Fatal("Expected EndDate to be stamped, got nil")
	}
	if !incident.EndDate.Equal(today) {
		t.Errorf("Expected EndDate to be capped at today (%v), got %v (stored future end date was %v)", today, *incident.EndDate, futureEndDate)
	}
}

func metricSum(t *testing.T, reader *sdkmetric.ManualReader, name string) int64 {
	t.Helper()
	var rm metricdata.ResourceMetrics
	if err := reader.Collect(context.Background(), &rm); err != nil {
		t.Fatalf("collect: %v", err)
	}
	var total int64
	for _, sm := range rm.ScopeMetrics {
		for _, m := range sm.Metrics {
			if m.Name != name {
				continue
			}
			if sum, ok := m.Data.(metricdata.Sum[int64]); ok {
				for _, dp := range sum.DataPoints {
					total += dp.Value
				}
			}
		}
	}
	return total
}

func TestCreateAnimal_IncrementsAnimalsCreatedCounter(t *testing.T) {
	reader := sdkmetric.NewManualReader()
	mp := sdkmetric.NewMeterProvider(sdkmetric.WithReader(reader))
	prev := otel.GetMeterProvider()
	otel.SetMeterProvider(mp)
	defer otel.SetMeterProvider(prev)

	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "testuser", "test@example.com", false)

	animalReq := AnimalRequest{Name: "Rex", Species: "Dog", Status: "available"}
	jsonData, _ := json.Marshal(animalReq)

	c, w := setupAnimalTestContext(user.ID, false)
	c.Params = gin.Params{{Key: "id", Value: fmt.Sprintf("%d", group.ID)}}
	c.Request = httptest.NewRequest("POST", fmt.Sprintf("/api/v1/groups/%d/animals", group.ID), bytes.NewBuffer(jsonData))
	c.Request.Header.Set("Content-Type", "application/json")

	handler := CreateAnimal(db, nil, &embedding.StubEmbedder{})
	handler(c)

	if w.Code != http.StatusCreated {
		t.Fatalf("expected 201, got %d: %s", w.Code, w.Body.String())
	}

	if total := metricSum(t, reader, "animals.created"); total != 1 {
		t.Fatalf("animals.created = %d, want 1", total)
	}
}

func TestCheckDuplicateNames(t *testing.T) {
	db := setupAnimalTestDB(t)
	member, group := createAnimalTestUser(t, db, "member", "member@example.com", false)
	outsider, otherGroup := createAnimalTestUser(t, db, "outsider", "outsider@example.com", false)
	rex := createTestAnimal(t, db, group.ID, "Rex", "Dog")
	archived := createTestAnimal(t, db, group.ID, "REX", "Dog")
	if err := db.Model(archived).Update("status", "archived").Error; err != nil {
		t.Fatal(err)
	}
	createTestAnimal(t, db, group.ID, "Rexy", "Dog")
	createTestAnimal(t, db, otherGroup.ID, "Rex", "Dog")

	check := func(userID uint, name string) (int, DuplicateNameInfo) {
		t.Helper()
		c, w := setupAnimalTestContext(userID, false)
		c.Params = gin.Params{{Key: "id", Value: fmt.Sprintf("%d", group.ID)}}
		c.Request = httptest.NewRequest("GET", "/check-duplicates?name="+name, nil)
		CheckDuplicateNames(db)(c)
		var found DuplicateNameInfo
		if w.Code == http.StatusOK {
			if err := json.Unmarshal(w.Body.Bytes(), &found); err != nil {
				t.Fatal(err)
			}
		}
		return w.Code, found
	}

	// In any case and with any status, but only in this group and only the whole name.
	code, found := check(member.ID, "rEx")
	if code != http.StatusOK || found.Count != 2 || !found.HasDuplicates || len(found.Animals) != 2 {
		t.Fatalf("got %d %+v, want the two animals named Rex", code, found)
	}
	ids := map[uint]bool{found.Animals[0].ID: true, found.Animals[1].ID: true}
	if !ids[rex.ID] || !ids[archived.ID] {
		t.Errorf("got animals %v, want %d and %d", ids, rex.ID, archived.ID)
	}

	if code, found = check(member.ID, "Rexy"); code != http.StatusOK || found.Count != 1 || found.HasDuplicates {
		t.Errorf("a name that is there once: got %d %+v", code, found)
	}
	if code, _ = check(member.ID, ""); code != http.StatusBadRequest {
		t.Errorf("no name: got %d, want 400", code)
	}
	if code, _ = check(outsider.ID, "Rex"); code != http.StatusForbidden {
		t.Errorf("someone outside the group: got %d, want 403", code)
	}
}
