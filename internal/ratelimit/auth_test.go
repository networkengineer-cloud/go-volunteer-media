package ratelimit

import (
	"bytes"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
)

// authRouter wires the four auth routes with NewAuthChecks, as main.go does.
func authRouter(l *Limiter, lim AuthLimits) *gin.Engine {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	checks := NewAuthChecks(lim)
	ok := func(c *gin.Context) { c.Status(http.StatusOK) }
	r.POST("/login", Middleware(l, checks.Login...), ok)
	r.POST("/request-password-reset", Middleware(l, checks.RequestPasswordReset...), ok)
	r.POST("/reset-password", Middleware(l, checks.ResetPassword...), ok)
	r.POST("/setup-password", Middleware(l, checks.SetupPassword...), ok)
	return r
}

func post(r *gin.Engine, path, ip, body string) int {
	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, path, bytes.NewBufferString(body))
	req.Header.Set("Content-Type", "application/json")
	req.RemoteAddr = ip + ":12345"
	r.ServeHTTP(w, req)
	return w.Code
}

// One IP must not be able to send a password-reset email to a different
// address every request at the loose login rate. The bound is absolute, not
// relative to DefaultAuthLimits, so loosening the default fails here.
func TestAuthChecks_ResetRequestsCappedPerIPAcrossEmails(t *testing.T) {
	const maxResetEmailsPerIPPerMinute = 10

	l, _ := newTestLimiter(t, openSQLite(t))
	r := authRouter(l, AuthLimits{})
	ip := "192.0.2.10"

	allowed := 0
	for i := 1; i <= 60; i++ {
		if post(r, "/request-password-reset", ip, fmt.Sprintf(`{"email":"user%d@example.com"}`, i)) == http.StatusOK {
			allowed++
		}
	}
	if allowed == 0 || allowed > maxResetEmailsPerIPPerMinute {
		t.Fatalf("60 reset requests for 60 addresses from one IP in a minute: %d allowed, want 1..%d", allowed, maxResetEmailsPerIPPerMinute)
	}
	// Another IP is unaffected.
	if code := post(r, "/request-password-reset", "198.51.100.7", `{"email":"user1@example.com"}`); code != http.StatusOK {
		t.Fatalf("other IP: got %d, want 200", code)
	}
}

// The recovery routes share one per-IP counter: spreading attempts across
// them doesn't buy more. Login keeps its own budget.
func TestAuthChecks_RecoveryRoutesShareOneCeiling(t *testing.T) {
	l, _ := newTestLimiter(t, openSQLite(t))
	r := authRouter(l, DefaultAuthLimits)
	ip := "192.0.2.20"

	paths := []string{"/reset-password", "/setup-password", "/request-password-reset"}
	for i := 0; i < DefaultAuthLimits.RecoveryPerIPPerMinute; i++ {
		p := paths[i%len(paths)]
		if code := post(r, p, ip, fmt.Sprintf(`{"token":"t%d","email":"e%d@example.com","password":"x"}`, i, i)); code != http.StatusOK {
			t.Fatalf("attempt %d (%s): got %d, want 200", i+1, p, code)
		}
	}
	for _, p := range paths {
		if code := post(r, p, ip, `{"token":"another","email":"another@example.com","password":"x"}`); code != http.StatusTooManyRequests {
			t.Errorf("%s after the shared ceiling: got %d, want 429", p, code)
		}
	}
	if code := post(r, "/login", ip, `{"username":"alice","password":"x"}`); code != http.StatusOK {
		t.Errorf("login from the same IP: got %d, want 200 (separate budget)", code)
	}
}

// The hourly cap holds even when each minute stays under the per-minute cap.
func TestAuthChecks_RecoveryHourlyCap(t *testing.T) {
	l, clock := newTestLimiter(t, openSQLite(t))
	lim := AuthLimits{RecoveryPerIPPerMinute: 2, RecoveryPerIPPerHour: 3}
	r := authRouter(l, lim)
	ip := "192.0.2.30"

	codes := []int{}
	for i := 0; i < 4; i++ {
		codes = append(codes, post(r, "/reset-password", ip, `{"token":"t","password":"x"}`))
		clock.t = clock.t.Add(2 * time.Minute) // a fresh minute window each time
	}
	want := []int{200, 200, 200, 429}
	for i := range want {
		if codes[i] != want[i] {
			t.Fatalf("hourly cap: codes = %v, want %v", codes, want)
		}
	}
}

func TestNewAuthChecks_ZeroFieldsUseDefaults(t *testing.T) {
	c := NewAuthChecks(AuthLimits{})
	if got := c.Login[1].Rule.Limit; got != DefaultAuthLimits.LoginPerIPPerMinute {
		t.Errorf("login per-IP = %d, want %d", got, DefaultAuthLimits.LoginPerIPPerMinute)
	}
	if got := c.ResetPassword[0].Rule.Limit; got != DefaultAuthLimits.RecoveryPerIPPerMinute {
		t.Errorf("recovery per-IP = %d, want %d", got, DefaultAuthLimits.RecoveryPerIPPerMinute)
	}
}
