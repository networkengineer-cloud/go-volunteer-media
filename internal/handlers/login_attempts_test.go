package handlers

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/auth"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"gorm.io/gorm"
)

// testClientIP is the address httptest.NewRequest calls from.
const testClientIP = "192.0.2.1"

// failLogins records n failed sign-ins to username from ip.
func failLogins(t *testing.T, db *gorm.DB, username, ip string, n int) {
	t.Helper()
	for range n {
		if _, err := countLoginAttempt(db, username, ip); err != nil {
			t.Fatal(err)
		}
	}
}

func loginFrom(db *gorm.DB, ip, username, password string) (int, map[string]any) {
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	body, _ := json.Marshal(map[string]string{"username": username, "password": password})
	c.Request = httptest.NewRequest(http.MethodPost, "/api/login", strings.NewReader(string(body)))
	c.Request.RemoteAddr = ip + ":1234"
	Login(db)(c)
	var resp map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &resp)
	return w.Code, resp
}

// TestLoginDoesNotRevealAccounts makes the same wrong guesses at an ordinary
// account, one awaiting password setup and one that doesn't exist, and expects
// the same answers, through to the lockout and beyond.
func TestLoginDoesNotRevealAccounts(t *testing.T) {
	db := setupTestDB(t)
	createTestUser(t, db, "volunteer", "v@example.com", "password123", false)
	pending := createTestUser(t, db, "invited", "i@example.com", "password123", false)
	db.Model(pending).Update("requires_password_setup", true)

	answer := func(username string) string {
		code, resp := loginFrom(db, "198.51.100.7", username, "wrongpassword")
		if _, ok := resp["locked_until"]; ok {
			resp["locked_until"] = "a time"
		}
		return fmt.Sprint(code, resp)
	}
	for i := 1; i <= MaxFailedLoginAttempts+2; i++ {
		want := answer("nobody")
		for _, username := range []string{"volunteer", "invited"} {
			if got := answer(username); got != want {
				t.Errorf("attempt %d as %s: %s\nas a user who doesn't exist: %s", i, username, got, want)
			}
		}
	}

	// Whoever has the password may be told that setup is pending.
	if code, resp := loginFrom(db, "198.51.100.8", "invited", "password123"); code != http.StatusForbidden || resp["token"] != nil {
		t.Errorf("signing in before setup: %d %v, want 403 and no token", code, resp)
	}
}

func TestLoginLockoutIsPerSource(t *testing.T) {
	db := setupTestDB(t)
	createTestUser(t, db, "volunteer", "v@example.com", "password123", false)

	for range 3 * MaxFailedLoginAttempts {
		loginFrom(db, "198.51.100.7", "volunteer", "wrongpassword")
	}
	if code, _ := loginFrom(db, "198.51.100.7", "Volunteer", "password123"); code != http.StatusForbidden {
		t.Errorf("right password from the locked-out address: %d, want 403", code)
	}
	if code, resp := loginFrom(db, "203.0.113.9", "volunteer", "password123"); code != http.StatusOK {
		t.Errorf("right password from elsewhere: %d %v, want 200", code, resp)
	}
	if code, _ := loginFrom(db, "198.51.100.7", "volunteer", "password123"); code != http.StatusForbidden {
		t.Errorf("the owner signing in elsewhere ended the lockout: %d, want 403", code)
	}

	// All of an IPv6 customer's addresses are one source.
	for i := range MaxFailedLoginAttempts {
		loginFrom(db, fmt.Sprintf("[2001:db8:1:2::%d]", i+1), "volunteer", "wrongpassword")
	}
	if code, _ := loginFrom(db, "[2001:db8:1:2:ffff::1]", "volunteer", "password123"); code != http.StatusForbidden {
		t.Errorf("another address in a locked-out IPv6 network: %d, want 403", code)
	}
}

func TestLoginCeilingAcrossSources(t *testing.T) {
	db := setupTestDB(t)
	createTestUser(t, db, "volunteer", "v@example.com", "password123", false)

	sources := MaxFailedLoginAttemptsAllSources / MaxFailedLoginAttempts
	for i := range sources {
		// Attempts past a source's own lockout must not add to the ceiling.
		failLogins(t, db, "volunteer", fmt.Sprintf("198.51.100.%d", i+1), MaxFailedLoginAttempts)
	}
	if code, _ := loginFrom(db, "203.0.113.9", "volunteer", "password123"); code != http.StatusForbidden {
		t.Errorf("after %d failures from %d addresses: %d, want 403", MaxFailedLoginAttemptsAllSources, sources, code)
	}
	if code, _ := loginFrom(db, "203.0.113.9", "other", "password123"); code != http.StatusUnauthorized {
		t.Errorf("another username: %d, want 401", code)
	}
}

// TestLoginCeilingIsNotProlonged locks a username everywhere and has its owner
// keep trying from home, which must not count against them.
func TestLoginCeilingIsNotProlonged(t *testing.T) {
	db := setupTestDB(t)
	createTestUser(t, db, "volunteer", "v@example.com", "password123", false)
	for i := range MaxFailedLoginAttemptsAllSources / MaxFailedLoginAttempts {
		failLogins(t, db, "volunteer", fmt.Sprintf("198.51.100.%d", i+1), MaxFailedLoginAttempts)
	}
	// The first address's failures end first, and with them the lockout.
	ends := time.Now().UTC().Add(5 * time.Minute)
	db.Model(&models.LoginAttempt{}).Where("source_hash = ?", hashLoginSubject("198.51.100.1")).Update("expires_at", ends)

	const home = "203.0.113.9"
	for range 2 * MaxFailedLoginAttempts {
		state, err := countLoginAttempt(db, "volunteer", home)
		if err != nil || !state.Refused || !state.ExpiresAt.Equal(ends) {
			t.Fatalf("got %+v, %v; want refused until %v", state, err, ends)
		}
	}
	// An address locked out for longer is told so.
	if state, _ := countLoginAttempt(db, "volunteer", "198.51.100.2"); !state.Refused || !state.ExpiresAt.After(ends) {
		t.Errorf("got %+v, want refused for longer than %v", state, ends)
	}

	db.Model(&models.LoginAttempt{}).Where("source_hash = ?", hashLoginSubject("198.51.100.1")).Update("expires_at", time.Now().UTC().Add(-time.Second))
	if code, resp := loginFrom(db, home, "volunteer", "password123"); code != http.StatusOK {
		t.Errorf("right password after the lockout: %d %v, want 200", code, resp)
	}
	if code, _ := loginFrom(db, "198.51.100.2", "volunteer", "password123"); code != http.StatusForbidden {
		t.Errorf("an address with its own lockout: %d, want 403", code)
	}

	// Below the ceiling again, guesses are counted and it takes hold again.
	failLogins(t, db, "volunteer", home, MaxFailedLoginAttempts)
	if code, _ := loginFrom(db, "203.0.113.10", "volunteer", "password123"); code != http.StatusForbidden {
		t.Errorf("after as many failures as before: %d, want 403", code)
	}
}

// TestUserListShowsLockouts checks what admins see against who can sign in.
func TestUserListShowsLockouts(t *testing.T) {
	db := setupTestDB(t)
	admin := createTestUser(t, db, "admin", "a@example.com", "password123", true)
	for _, name := range []string{"Shelter", "spread", "fine"} {
		createTestUser(t, db, name, name+"@example.com", "password123", false)
	}
	list := func() map[string]adminUserResponse {
		w := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(w)
		c.Request = httptest.NewRequest(http.MethodGet, "/", nil)
		c.Set("user_id", admin.ID)
		c.Set("is_admin", true)
		GetAllUsers(db)(c)
		var resp struct{ Data []adminUserResponse }
		if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil || w.Code != http.StatusOK {
			t.Fatalf("%d %v", w.Code, err)
		}
		users := map[string]adminUserResponse{}
		for _, u := range resp.Data {
			users[u.Username] = u
		}
		return users
	}

	// Locked out at the shelter, then signed in from elsewhere.
	for range MaxFailedLoginAttempts {
		loginFrom(db, "198.51.100.7", "shelter", "wrongpassword")
	}
	if code, _ := loginFrom(db, "203.0.113.9", "shelter", "password123"); code != http.StatusOK {
		t.Fatalf("signing in elsewhere: %d", code)
	}
	// Locked out everywhere, without any one address reaching its own limit.
	for i := range MaxFailedLoginAttemptsAllSources {
		failLogins(t, db, "spread", fmt.Sprintf("198.51.100.%d", i), 1)
	}
	failLogins(t, db, "fine", "198.51.100.7", 2)

	for name, want := range map[string]struct {
		locked bool
		failed int
	}{"Shelter": {true, MaxFailedLoginAttempts}, "spread": {true, MaxFailedLoginAttemptsAllSources}, "fine": {false, 2}, "admin": {false, 0}} {
		got := list()[name]
		if (got.LockedUntil != nil) != want.locked || got.FailedLoginAttempts != want.failed {
			t.Errorf("%s: locked until %v with %d failures, want locked %v with %d", name, got.LockedUntil, got.FailedLoginAttempts, want.locked, want.failed)
		}
		if got.LockedUntil != nil && !got.LockedUntil.After(time.Now()) {
			t.Errorf("%s: locked until %v, which has passed", name, got.LockedUntil)
		}
	}

	if err := clearLoginAttempts(db, "Shelter"); err != nil {
		t.Fatal(err)
	}
	if got := list()["Shelter"]; got.LockedUntil != nil || got.FailedLoginAttempts != 0 {
		t.Errorf("after unlocking: %+v", got)
	}
}

func TestLoginLockoutEndsOnTime(t *testing.T) {
	db := setupTestDB(t)
	failLogins(t, db, "volunteer", testClientIP, MaxFailedLoginAttempts)
	var before, after models.LoginAttempt
	db.First(&before)
	failLogins(t, db, "volunteer", testClientIP, 20)
	db.First(&after)
	if !after.ExpiresAt.Equal(before.ExpiresAt) {
		t.Errorf("attempts during the lockout moved its end from %v to %v", before.ExpiresAt, after.ExpiresAt)
	}
	if left := time.Until(before.ExpiresAt); left < AccountLockoutDuration-time.Minute || left > AccountLockoutDuration {
		t.Errorf("locked out for %v, want %v", left, AccountLockoutDuration)
	}
}

// TestParallelLoginsAreAllCounted sends more guesses at once than are allowed,
// the right password last. All but the allowed number must be refused unread.
func TestParallelLoginsAreAllCounted(t *testing.T) {
	db := setupTestDB(t)
	createTestUser(t, db, "volunteer", "v@example.com", "password123", false)

	var wg sync.WaitGroup
	var mu sync.Mutex
	checked := 0
	for range 4 * MaxFailedLoginAttempts {
		wg.Go(func() {
			_, resp := loginFrom(db, "198.51.100.7", "volunteer", "wrongpassword")
			if msg, _ := resp["error"].(string); !strings.Contains(msg, "temporarily locked") {
				mu.Lock()
				checked++
				mu.Unlock()
			}
		})
	}
	wg.Wait()
	if checked != MaxFailedLoginAttempts {
		t.Errorf("%d passwords were checked, want %d", checked, MaxFailedLoginAttempts)
	}
}

// TestPasswordChangeEndsOtherAccess covers a reset by link and a change by the
// user: both must end web sessions, API tokens and Claude connections.
func TestPasswordChangeEndsOtherAccess(t *testing.T) {
	const newPassword = "a new password"
	change := map[string]func(*gorm.DB, *models.User) *httptest.ResponseRecorder{
		"reset by link": func(db *gorm.DB, u *models.User) *httptest.ResponseRecorder {
			token, _ := generateSecureToken()
			hash, _ := auth.HashPassword(token)
			db.Model(u).Updates(map[string]any{
				"reset_token": hash, "reset_token_lookup": token[:TokenLookupPrefixLength], "reset_token_expiry": time.Now().Add(time.Hour),
			})
			w := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(w)
			c.Request = httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"token":"`+token+`","new_password":"`+newPassword+`"}`))
			ResetPassword(db)(c)
			return w
		},
		"changed by the user": func(db *gorm.DB, u *models.User) *httptest.ResponseRecorder {
			w := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(w)
			c.Request = httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"current_password":"password123","new_password":"`+newPassword+`"}`))
			c.Params = gin.Params{{Key: "userId", Value: fmt.Sprint(u.ID)}}
			c.Set("user_id", u.ID)
			AdminResetUserPassword(db)(c)
			return w
		},
	}
	for name, do := range change {
		t.Run(name, func(t *testing.T) {
			db := setupTestDB(t)
			u := createTestUser(t, db, "volunteer", "v@example.com", "password123", false)
			other := createTestUser(t, db, "other", "o@example.com", "password123", false)
			for _, user := range []*models.User{u, other} {
				db.Create(&models.APIToken{UserID: user.ID, Name: "t", TokenHash: fmt.Sprint(user.ID), TokenPrefix: "pat_", ExpiresAt: time.Now().Add(time.Hour)})
				db.Create(&models.MCPGrant{UserID: user.ID, RedirectURI: "x", CodeChallenge: "x"})
			}
			failLogins(t, db, "volunteer", testClientIP, MaxFailedLoginAttempts)

			w := do(db, u)
			if w.Code != http.StatusOK {
				t.Fatalf("got %d: %s", w.Code, w.Body)
			}

			for _, user := range []*models.User{u, other} {
				want := int64(1)
				wantVersion := uint(0)
				if user == u {
					want, wantVersion = 0, 1
				}
				var tokens, grants int64
				db.Model(&models.APIToken{}).Where("user_id = ?", user.ID).Count(&tokens)
				db.Model(&models.MCPGrant{}).Where("user_id = ? AND revoked_at IS NULL", user.ID).Count(&grants)
				var now models.User
				db.First(&now, user.ID)
				if tokens != want || grants != want || now.TokenVersion != wantVersion {
					t.Errorf("%s: %d API tokens, %d grants, token version %d; want %d, %d, %d",
						user.Username, tokens, grants, now.TokenVersion, want, want, wantVersion)
				}
			}

			var resp struct{ Token string }
			_ = json.Unmarshal(w.Body.Bytes(), &resp)
			if name == "changed by the user" {
				claims, err := auth.ValidateToken(resp.Token)
				if err != nil || claims.UserID != u.ID || claims.TokenVersion != 1 {
					t.Errorf("new token: claims %+v, err %v; want one that works for this user", claims, err)
				}
			}
			if code, _ := loginFrom(db, testClientIP, "volunteer", newPassword); code != http.StatusOK {
				t.Errorf("signing in with the new password: %d, want 200 (the lockout should have ended)", code)
			}
		})
	}
}

func TestAdminResetGivesNoToken(t *testing.T) {
	db := setupTestDB(t)
	admin := createTestUser(t, db, "admin", "a@example.com", "password123", true)
	u := createTestUser(t, db, "volunteer", "v@example.com", "password123", false)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"new_password":"a new password"}`))
	c.Params = gin.Params{{Key: "userId", Value: fmt.Sprint(u.ID)}}
	c.Set("user_id", admin.ID)
	c.Set("is_admin", true)
	AdminResetUserPassword(db)(c)
	if w.Code != http.StatusOK || strings.Contains(w.Body.String(), "token") {
		t.Errorf("got %d %s, want 200 without a token for the volunteer's account", w.Code, w.Body)
	}
}

func TestPasswordResetEmailCooldown(t *testing.T) {
	db := setupTestDB(t)
	u := createTestUser(t, db, "volunteer", "v@example.com", "password123", false)
	service := createTestEmailService(true, nil)
	token := func() string {
		var now models.User
		db.First(&now, u.ID)
		return now.ResetToken
	}
	sendPasswordReset(t.Context(), db, service, u.Email, testClientIP)
	first := token()
	sendPasswordReset(t.Context(), db, service, u.Email, testClientIP)
	if first == "" || token() != first {
		t.Error("a second request straight after the first should be ignored")
	}
	db.Model(u).Update("reset_token_expiry", time.Now().Add(PasswordResetTokenExpiry-2*PasswordResetCooldown))
	sendPasswordReset(t.Context(), db, service, u.Email, testClientIP)
	if token() == first {
		t.Error("a request after the cooldown should make a new token")
	}
}
