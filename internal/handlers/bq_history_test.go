package handlers

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/shelterclock"
)

func TestBQHistory(t *testing.T) {
	chicago, err := shelterclock.ParseZone("America/Chicago")
	if err != nil {
		t.Fatal(err)
	}
	// Each bite is "start end", in the order recorded; a date is what people
	// pick, a time is what "now" fills in, and "-" is an open incident.
	for _, tt := range []struct {
		name, status string
		bites        []string
		want         string
	}{
		{"one after another", "available", []string{"2026-01-05 2026-01-15", "2026-07-01 2026-07-10"}, "2026-01-15, 2026-07-10"},
		{"both given the second one's end", "available", []string{"2026-01-05 2026-07-10", "2026-07-01 2026-07-10"}, "unknown, 2026-07-10"},
		{"all three given the last one's end", "available", []string{"2026-01-05 2026-07-10", "2026-03-01 2026-07-10", "2026-07-01 2026-07-10"}, "unknown, unknown, 2026-07-10"},
		{"wrong end, and in quarantine again", "bite_quarantine", []string{"2026-01-05 2026-07-10", "2026-07-01 -"}, "unknown, ongoing"},
		{"left open", "available", []string{"2026-01-05 -"}, "unknown"},
		{"left open, then in quarantine again", "bite_quarantine", []string{"2026-01-05 -", "2026-07-01 -"}, "unknown, ongoing"},
		{"bitten again on the day it was released", "available", []string{"2026-01-05 2026-07-01", "2026-07-01 2026-07-10"}, "2026-07-01, 2026-07-10"},
		// 11pm in Chicago on 1 July is 2 July in UTC.
		{"released late that same evening", "available", []string{"2026-06-21 2026-07-02T04:00:00Z", "2026-07-01 2026-07-10"}, "2026-07-02, 2026-07-10"},
		{"a later bite with an earlier date", "available", []string{"2026-07-01 2026-07-10", "2026-01-05 2026-01-15"}, "2026-07-10, 2026-01-15"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			at := func(s string) time.Time {
				for _, layout := range []string{time.DateOnly, time.RFC3339} {
					if v, err := time.Parse(layout, s); err == nil {
						return v
					}
				}
				t.Fatalf("bad time %q", s)
				return time.Time{}
			}
			a := models.Animal{Status: tt.status}
			for i, bite := range tt.bites {
				start, end, _ := strings.Cut(bite, " ")
				b := models.AnimalBQIncident{ID: uint(i + 1), StartDate: at(start)}
				if end != "-" {
					e := at(end)
					b.EndDate = &e
				}
				// The database may return them in any order.
				a.BQIncidents = append([]models.AnimalBQIncident{b}, a.BQIncidents...)
			}
			history, ongoing := BQHistory(a, chicago)
			var got []string
			for _, b := range history {
				switch {
				case b.ID == ongoing:
					got = append(got, "ongoing")
				case b.EndDate == nil:
					got = append(got, "unknown")
				default:
					got = append(got, b.EndDate.Format(time.DateOnly))
				}
			}
			if got := strings.Join(got, ", "); got != tt.want {
				t.Errorf("got %s, want %s", got, tt.want)
			}
		})
	}
}

// An animal an old bulk edit released, leaving its bite open, that is then
// quarantined and released again: staff must see both bites.
func TestGetAnimal_KeepsOldOpenBiteInHistory(t *testing.T) {
	db := setupAnimalTestDB(t)
	user, group := createAnimalTestUser(t, db, "admin", "admin@example.com", true)
	animal := createTestAnimal(t, db, group.ID, "Rex", "Dog")
	db.Create(&models.AnimalBQIncident{AnimalID: animal.ID, StartDate: time.Now().AddDate(0, -6, 0), IncidentDetails: "old bite"})

	request := func(handler gin.HandlerFunc, method, body string) models.Animal {
		t.Helper()
		c, w := setupAnimalTestContext(user.ID, true)
		c.Params = gin.Params{{Key: "id", Value: fmt.Sprint(group.ID)}, {Key: "animalId", Value: fmt.Sprint(animal.ID)}}
		c.Request = httptest.NewRequest(method, "/", strings.NewReader(body))
		c.Request.Header.Set("Content-Type", "application/json")
		handler(c)
		if w.Code != http.StatusOK {
			t.Fatalf("%s: %d %s", body, w.Code, w.Body)
		}
		var a models.Animal
		if err := json.Unmarshal(w.Body.Bytes(), &a); err != nil {
			t.Fatal(err)
		}
		return a
	}
	for _, step := range []struct{ edit, want string }{
		{`{"name":"Rex","status":"bite_quarantine","quarantine_incident_details":"new bite"}`, "old bite: unknown"},
		{`{"name":"Rex","status":"available"}`, "old bite: unknown, new bite: ended"},
	} {
		request(UpdateAnimal(db, nil, nil), "PUT", step.edit)
		var got []string
		for _, b := range request(GetAnimal(db), "GET", "").BQIncidents {
			end := "unknown"
			if b.EndDate != nil {
				end = "ended"
			}
			got = append(got, b.IncidentDetails+": "+end)
		}
		if got := strings.Join(got, ", "); got != step.want {
			t.Errorf("after %s: got %q, want %q", step.edit, got, step.want)
		}
	}
}
