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

// TestLoginCeiling_Postgres races attempts on one username from many addresses.
// However they interleave, no more than the ceiling may go ahead.
func TestLoginCeiling_Postgres(t *testing.T) {
	db := openSearchTestPostgres(t)
	username := fmt.Sprintf("pgtest-all-%d", time.Now().UnixNano())
	t.Cleanup(func() { _ = clearLoginAttempts(db, username) })

	var allowed atomic.Int64
	var wg sync.WaitGroup
	limit := make(chan struct{}, 20) // connections
	for i := range 3 * MaxFailedLoginAttemptsAllSources {
		wg.Go(func() {
			limit <- struct{}{}
			defer func() { <-limit }()
			state, err := countLoginAttempt(db, username, fmt.Sprintf("source %d", i))
			if err != nil {
				t.Error(err)
			} else if !state.Refused {
				allowed.Add(1)
			}
		})
	}
	wg.Wait()
	if got := allowed.Load(); got > MaxFailedLoginAttemptsAllSources || got == 0 {
		t.Errorf("%d attempts went ahead, want at most %d", got, MaxFailedLoginAttemptsAllSources)
	}
	users := []models.User{{Username: username}}
	if err := fillLoginLockouts(db, users); err != nil || users[0].LockedUntil == nil {
		t.Errorf("locked until %v (%v), want a lockout", users[0].LockedUntil, err)
	}
}
