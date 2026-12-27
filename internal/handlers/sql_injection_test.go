package handlers

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/embedding"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
)

// GORM runs a non-numeric string condition, as in First(&user, "1=1"), as raw
// SQL. Handlers that look a row up by a path parameter must therefore reject
// anything but a number before the query.
func TestPathIDsAreNotRunAsSQL(t *testing.T) {
	db := setupAnimalTestDB(t)
	admin, group := createAnimalTestUser(t, db, "admin", "admin@example.com", true)
	victim, _ := createAnimalTestUser(t, db, "victim", "victim@example.com", false)
	animal := createTestAnimal(t, db, group.ID, "Rex", "Dog")

	const groupBody = `{"name":"Changed","description":"Changed"}`
	handlers := []struct {
		name, param, body string
		handler           gin.HandlerFunc
	}{
		{"GetGroup", "id", "", GetGroup(db)},
		{"UpdateGroup", "id", groupBody, UpdateGroup(db)},
		{"DeleteGroup", "id", "", DeleteGroup(db)},
		{"PromoteUser", "userId", "", PromoteUser(db)},
		{"DemoteUser", "userId", "", DemoteUser(db)},
		{"RestoreUser", "userId", "", RestoreUser(db)},
		{"AdminDeleteUser", "userId", "", AdminDeleteUser(db)},
		{"GroupAdminDeleteUser", "userId", "", GroupAdminDeleteUser(db)},
		{"UpdateAnimalAdmin", "animalId", `{"name":"Changed"}`, UpdateAnimalAdmin(db, nil, &embedding.StubEmbedder{})},
	}
	// "1=1" matches a row and "1=2" matches none. Any
	// difference between the two answers lets a caller read the database.
	ids := []string{
		"1=1",
		"1=2",
		"1 OR 1=1",
		"-1",
		"abc",
	}

	for _, h := range handlers {
		for _, id := range ids {
			t.Run(h.name+"/"+id, func(t *testing.T) {
				c, w := setupAnimalTestContext(admin.ID, true)
				c.Params = gin.Params{{Key: h.param, Value: id}}
				c.Request = httptest.NewRequest(http.MethodPost, "/", strings.NewReader(h.body))
				c.Request.Header.Set("Content-Type", "application/json")

				h.handler(c)

				if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "Invalid") {
					t.Errorf("got %d %s, want 400 for an invalid ID", w.Code, w.Body.String())
				}
			})
		}
	}

	var gotVictim models.User
	if err := db.First(&gotVictim, victim.ID).Error; err != nil || gotVictim.IsAdmin {
		t.Errorf("victim was changed: err=%v is_admin=%v", err, gotVictim.IsAdmin)
	}
	var gotGroup models.Group
	if err := db.First(&gotGroup, group.ID).Error; err != nil || gotGroup.Name != group.Name {
		t.Errorf("group was changed: err=%v name=%q", err, gotGroup.Name)
	}
	var gotAnimal models.Animal
	if err := db.First(&gotAnimal, animal.ID).Error; err != nil || gotAnimal.Name != "Rex" {
		t.Errorf("animal was changed: err=%v name=%q", err, gotAnimal.Name)
	}
}
