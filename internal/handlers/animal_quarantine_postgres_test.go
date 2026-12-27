package handlers

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"gorm.io/gorm"
)

// Edits of the same animals at the same moment, which SQLite can't run. The rows
// have to be committed for that, so they are deleted afterwards.

func postgresAnimals(t *testing.T, db *gorm.DB, names ...string) (*models.User, *models.Group, []*models.Animal) {
	t.Helper()
	unique := fmt.Sprintf("race-%d", time.Now().UnixNano())
	user, group := createAnimalTestUser(t, db, unique, unique+"@example.com", true)
	var animals []*models.Animal
	for _, name := range names {
		animals = append(animals, createTestAnimal(t, db, group.ID, name, "Dog"))
	}
	t.Cleanup(func() {
		mine := db.Unscoped().Model(&models.Animal{}).Select("id").Where("group_id = ?", group.ID)
		db.Where("animal_id IN (?)", mine).Delete(&models.AnimalBQIncident{})
		db.Where("animal_id IN (?)", mine).Delete(&models.AnimalNameHistory{})
		db.Unscoped().Where("group_id = ?", group.ID).Delete(&models.Animal{})
		db.Where("group_id = ?", group.ID).Delete(&models.UserGroup{})
		db.Unscoped().Delete(user)
		db.Unscoped().Delete(group)
	})
	return user, group, animals
}

func TestBulkUpdateAnimals_PostgresTwoAtOnceDontDeadlock(t *testing.T) {
	db := openSearchTestPostgres(t)
	_, group, animals := postgresAnimals(t, db, strings.Split(strings.Repeat("Rex ", 20), " ")[:20]...)
	ids := make([]uint, len(animals))
	for i, a := range animals {
		ids[i] = a.ID
	}
	for round := range 40 {
		// Rewriting the rows stores them in reverse, so that an update without
		// an order goes through them the other way round from ORDER BY id.
		for i := len(ids) - 1; i >= 0; i-- {
			db.Exec("UPDATE animals SET breed = ? WHERE id = ?", fmt.Sprint(round), ids[i])
		}
		status := []string{"bite_quarantine", "available"}[round%2]
		errs := make([]error, 2)
		var wg sync.WaitGroup
		for i, req := range []BulkUpdateAnimalsRequest{{AnimalIDs: ids, GroupID: &group.ID}, {AnimalIDs: ids, Status: &status}} {
			wg.Go(func() {
				errs[i] = db.Transaction(func(tx *gorm.DB) error { return bulkUpdateAnimals(tx, req, time.Now()) })
			})
		}
		wg.Wait()
		for _, err := range errs {
			if err != nil {
				t.Fatalf("round %d: %v", round, err)
			}
		}
	}
}

// A bulk status change that arrives while a single-animal edit is between
// reading and saving must not be undone, nor leave bite incidents that disagree
// with the animal's status.
func TestUpdateAnimal_PostgresBulkEditInBetween(t *testing.T) {
	db := openSearchTestPostgres(t)
	start := time.Now().AddDate(0, 0, -3)
	for name, tt := range map[string]struct {
		from, bulk, edit string
		open, closed     int
	}{
		"release during a description edit":    {"bite_quarantine", "available", `{"name":"Rex","description":"new"}`, 0, 1},
		"release while the form says the same": {"bite_quarantine", "available", `{"name":"Rex","description":"new","status":"bite_quarantine"}`, 0, 1},
		"quarantine during a description edit": {"available", "bite_quarantine", `{"name":"Rex","description":"new"}`, 1, 0},
		"both put it in quarantine":            {"available", "bite_quarantine", `{"name":"Rex","description":"new","status":"bite_quarantine"}`, 1, 0},
	} {
		for _, route := range []string{"group", "admin"} {
			t.Run(name+"/"+route, func(t *testing.T) {
				user, group, animals := postgresAnimals(t, db, "Rex")
				id := animals[0].ID
				if tt.from == "bite_quarantine" {
					db.Model(animals[0]).Updates(map[string]any{"status": tt.from, "quarantine_start_date": start})
					db.Create(&models.AnimalBQIncident{AnimalID: id, StartDate: start})
				}

				// The handler has its own connection pool, with a hook that starts
				// the bulk edit once the animal has been read, and gives it time to
				// finish if nothing holds it back.
				edited := openSearchTestPostgres(t)
				bulkDone := make(chan error, 1)
				var once sync.Once
				err := edited.Callback().Query().After("gorm:after_query").Register("test:bulk_in_between", func(q *gorm.DB) {
					if q.Statement.Table != "animals" {
						return
					}
					once.Do(func() {
						finished := make(chan struct{})
						go func() {
							defer close(finished)
							bulkDone <- db.Transaction(func(tx *gorm.DB) error {
								return bulkUpdateAnimals(tx, BulkUpdateAnimalsRequest{AnimalIDs: []uint{id}, Status: &tt.bulk}, time.Now())
							})
						}()
						select {
						case <-finished:
						case <-time.After(300 * time.Millisecond):
						}
					})
				})
				if err != nil {
					t.Fatal(err)
				}

				handler := map[string]gin.HandlerFunc{"group": UpdateAnimal(edited, nil, nil), "admin": UpdateAnimalAdmin(edited, nil, nil)}[route]
				c, w := setupAnimalTestContext(user.ID, true)
				c.Params = gin.Params{{Key: "id", Value: fmt.Sprint(group.ID)}, {Key: "animalId", Value: fmt.Sprint(id)}}
				c.Request = httptest.NewRequest("PUT", "/", strings.NewReader(tt.edit))
				c.Request.Header.Set("Content-Type", "application/json")
				handler(c)
				if w.Code != http.StatusOK {
					t.Fatalf("edit: %d %s", w.Code, w.Body)
				}
				if err := <-bulkDone; err != nil {
					t.Fatalf("bulk edit: %v", err)
				}

				var a models.Animal
				if err := db.Preload("BQIncidents").First(&a, id).Error; err != nil {
					t.Fatal(err)
				}
				open, closed := 0, 0
				for _, b := range a.BQIncidents {
					if b.EndDate == nil {
						open++
					} else {
						closed++
					}
				}
				if a.Status != tt.bulk || a.Description != "new" || open != tt.open || closed != tt.closed {
					t.Errorf("got status %s, description %q, %d open and %d closed incidents; want %s, \"new\", %d and %d",
						a.Status, a.Description, open, closed, tt.bulk, tt.open, tt.closed)
				}
			})
		}
	}
}
