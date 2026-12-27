package handlers

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/shelterclock"
	"gorm.io/gorm"
)

// Quarantine dates are the shelter's calendar dates, stored as UTC midnight. At
// 8 pm Central it is already tomorrow in UTC.

func onlyIncident(t *testing.T, db *gorm.DB, animalID uint) models.AnimalBQIncident {
	t.Helper()
	var rows []models.AnimalBQIncident
	if err := db.Where("animal_id = ?", animalID).Find(&rows).Error; err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 {
		t.Fatalf("want one incident, got %+v", rows)
	}
	return rows[0]
}

// wantDate checks for exactly midnight UTC, so a stored time of day fails too.
func wantDate(t *testing.T, what string, got *time.Time, want string) {
	t.Helper()
	if got == nil || got.UTC().Format(time.RFC3339) != want+"T00:00:00Z" {
		t.Errorf("%s: got %v, want %s", what, got, want)
	}
}

func TestBulkUpdateAnimals_EveningUsesShelterDate(t *testing.T) {
	db := setupAnimalTestDB(t)
	_, group := createAnimalTestUser(t, db, "testuser", "test@example.com", true)
	chicago, err := shelterclock.ParseZone("America/Chicago")
	if err != nil {
		t.Fatal(err)
	}
	db.Create(&models.SiteSetting{Key: shelterclock.SettingKey, Value: "America/Chicago"})
	bulk := func(t *testing.T, id uint, status, date string) time.Time {
		t.Helper()
		day, err := time.ParseInLocation(time.DateOnly, date, chicago)
		if err != nil {
			t.Fatal(err)
		}
		now := day.Add(20 * time.Hour)
		if err := bulkUpdateAnimals(db, BulkUpdateAnimalsRequest{AnimalIDs: []uint{id}, Status: &status}, now); err != nil {
			t.Fatal(err)
		}
		return now
	}
	reload := func(t *testing.T, id uint) models.Animal {
		t.Helper()
		var a models.Animal
		if err := db.First(&a, id).Error; err != nil {
			t.Fatal(err)
		}
		return a
	}

	for _, tt := range []struct{ name, start, end string }{
		{"Tuesday ends on Friday, not moved to Monday", "2026-07-07", "2026-07-17"},
		{"Wednesday would end on Saturday, so Monday", "2026-07-08", "2026-07-20"},
		{"Thursday would end on Sunday, so Monday", "2026-07-09", "2026-07-20"},
		{"Friday ends on Monday, not Tuesday", "2026-07-10", "2026-07-20"},
		{"Tuesday in winter", "2026-01-06", "2026-01-16"},
	} {
		t.Run("in/"+tt.name, func(t *testing.T) {
			animal := createTestAnimal(t, db, group.ID, "Rex", "Dog")
			now := bulk(t, animal.ID, "bite_quarantine", tt.start)
			a := reload(t, animal.ID)
			wantDate(t, "start", a.QuarantineStartDate, tt.start)
			wantDate(t, "end", a.QuarantineEndDate, tt.end)
			if a.LastStatusChange == nil || !a.LastStatusChange.Equal(now) {
				t.Errorf("last_status_change must be the real time: got %v, want %v", a.LastStatusChange, now)
			}
			incident := onlyIncident(t, db, animal.ID)
			wantDate(t, "incident start", &incident.StartDate, tt.start)
		})
	}

	// In on Tuesday 7 July, so planned to end on Friday 17 July.
	for _, tt := range []struct{ name, released, want string }{
		{"the same evening", "2026-07-07", "2026-07-07"},
		{"early", "2026-07-10", "2026-07-10"},
		{"the evening before the planned end", "2026-07-16", "2026-07-16"},
		{"on the planned end", "2026-07-17", "2026-07-17"},
		{"late", "2026-07-21", "2026-07-17"},
	} {
		t.Run("out/"+tt.name, func(t *testing.T) {
			animal := createTestAnimal(t, db, group.ID, "Rex", "Dog")
			bulk(t, animal.ID, "bite_quarantine", "2026-07-07")
			now := bulk(t, animal.ID, "available", tt.released)
			wantDate(t, "incident end", onlyIncident(t, db, animal.ID).EndDate, tt.want)
			if a := reload(t, animal.ID); a.LastStatusChange == nil || !a.LastStatusChange.Equal(now) {
				t.Errorf("last_status_change must be the real time: got %v, want %v", a.LastStatusChange, now)
			}
		})
	}

	t.Run("out/no planned end on record", func(t *testing.T) {
		animal := createTestAnimal(t, db, group.ID, "Rex", "Dog")
		db.Model(animal).Update("status", "bite_quarantine") // as a CSV import leaves it
		db.Create(&models.AnimalBQIncident{AnimalID: animal.ID, StartDate: time.Date(2026, 7, 1, 0, 0, 0, 0, time.UTC)})
		bulk(t, animal.ID, "available", "2026-07-07")
		wantDate(t, "incident end", onlyIncident(t, db, animal.ID).EndDate, "2026-07-07")
	})
}

// The single-animal handlers read the clock themselves, so this uses zones that
// between them are always on another date than UTC, instead of a fixed time.
func TestSingleAnimalEdits_DefaultToShelterDate(t *testing.T) {
	ran := false
	for _, zone := range []string{"Pacific/Pago_Pago", "Pacific/Kiritimati"} { // UTC-11, UTC+14
		loc, err := shelterclock.ParseZone(zone)
		if err != nil {
			t.Fatal(err)
		}
		today := shelterclock.Today(loc)
		if today.Equal(shelterclock.Today(time.UTC)) {
			continue
		}
		ran = true
		for _, route := range []string{"create", "group", "admin"} {
			t.Run(zone+"/"+route, func(t *testing.T) {
				db := setupAnimalTestDB(t)
				user, group := createAnimalTestUser(t, db, "testuser", "test@example.com", true)
				db.Create(&models.SiteSetting{Key: shelterclock.SettingKey, Value: zone})
				send := func(handler gin.HandlerFunc, animalID uint, body string) {
					t.Helper()
					c, w := setupAnimalTestContext(user.ID, true)
					c.Params = gin.Params{{Key: "id", Value: fmt.Sprint(group.ID)}, {Key: "animalId", Value: fmt.Sprint(animalID)}}
					c.Request = httptest.NewRequest("PUT", "/", strings.NewReader(body))
					c.Request.Header.Set("Content-Type", "application/json")
					handler(c)
					if w.Code != http.StatusOK && w.Code != http.StatusCreated {
						t.Fatalf("%d %s", w.Code, w.Body)
					}
				}

				update := UpdateAnimal(db, nil, nil)
				if route == "admin" {
					update = UpdateAnimalAdmin(db, nil, nil)
				}
				const in = `{"name":"Rex","status":"bite_quarantine"}`
				if route == "create" {
					send(CreateAnimal(db, nil, nil), 0, in)
				} else {
					send(update, createTestAnimal(t, db, group.ID, "Rex", "Dog").ID, in)
				}
				var a models.Animal
				if err := db.First(&a).Error; err != nil {
					t.Fatal(err)
				}
				entered := onlyIncident(t, db, a.ID)
				send(update, a.ID, `{"name":"Rex","status":"available"}`)
				left := onlyIncident(t, db, a.ID)
				if !shelterclock.Today(loc).Equal(today) {
					t.Skip("the date changed during the test")
				}

				want := today.Format(time.DateOnly)
				wantDate(t, "start", a.QuarantineStartDate, want)
				wantDate(t, "end", a.QuarantineEndDate, models.ComputeQuarantineEndDate(&today).Format(time.DateOnly))
				wantDate(t, "incident start", &entered.StartDate, want)
				wantDate(t, "incident end", left.EndDate, want)
				if a.LastStatusChange == nil || time.Since(*a.LastStatusChange).Abs() > time.Minute {
					t.Errorf("last_status_change must be the real time, got %v", a.LastStatusChange)
				}
			})
		}
	}
	if !ran {
		t.Fatal("expected at least one zone to be on another date than UTC")
	}
}
