package handlers

import (
	"fmt"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
)

// TestCountLoginAttempt_Postgres races more attempts than are allowed on one
// username over separate connections. Exactly the allowed number may go ahead,
// and what they leave behind must match what SQLite does in the other tests.
func TestCountLoginAttempt_Postgres(t *testing.T) {
	db := openSearchTestPostgres(t)
	if err := db.AutoMigrate(&models.LoginAttempt{}); err != nil {
		t.Fatal(err)
	}
	username := fmt.Sprintf("pgtest-%d", time.Now().UnixNano())
	t.Cleanup(func() { _ = clearLoginAttempts(db, username) })

	var allowed atomic.Int64
	var wg sync.WaitGroup
	for range 4 * MaxFailedLoginAttempts {
		wg.Go(func() {
			state, err := countLoginAttempt(db, username, "192.0.2.1")
			if err != nil {
				t.Error(err)
			} else if !state.Refused {
				allowed.Add(1)
			}
		})
	}
	wg.Wait()
	if got := allowed.Load(); got != MaxFailedLoginAttempts {
		t.Errorf("%d attempts went ahead, want %d", got, MaxFailedLoginAttempts)
	}

	state, err := countLoginAttempt(db, username, "192.0.2.1")
	if err != nil || !state.Refused || time.Until(state.ExpiresAt) > AccountLockoutDuration || time.Until(state.ExpiresAt) < AccountLockoutDuration-time.Minute {
		t.Errorf("after the race: %+v, %v; want a lockout of %v", state, err, AccountLockoutDuration)
	}
	if err := clearLoginAttempts(db, username); err != nil {
		t.Fatal(err)
	}
	if state, err := countLoginAttempt(db, username, "192.0.2.1"); err != nil || state.Count != 1 || state.Refused {
		t.Errorf("after clearing: %+v, %v; want a first attempt", state, err)
	}
}
