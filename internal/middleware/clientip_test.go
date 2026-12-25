package middleware

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/auth"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
)

func TestClientIPBehindProxies(t *testing.T) {
	const (
		ingress    = "100.100.0.12:4000"
		cloudflare = "172.70.1.1"
		client     = "203.0.113.9"
	)
	tests := []struct {
		name, trusted, remote string
		header                http.Header
		want                  string
	}{
		{"through Cloudflare", "", ingress, http.Header{"X-Forwarded-For": {client + ", " + cloudflare}}, client},
		{"straight to the ingress", "", ingress, http.Header{"X-Forwarded-For": {client}}, client},
		{"made-up address through Cloudflare", "", ingress, http.Header{"X-Forwarded-For": {"1.2.3.4, " + client + ", " + cloudflare}}, client},
		{"made-up address and Cloudflare hop", "", ingress, http.Header{"X-Forwarded-For": {"1.2.3.4, " + cloudflare + ", " + client}}, client},
		{"made-up address in a second header", "", ingress, http.Header{"X-Forwarded-For": {"1.2.3.4", client}}, client},
		{"made-up X-Real-IP", "", ingress, http.Header{"X-Real-Ip": {"1.2.3.4"}}, "100.100.0.12"},
		{"no proxy", "", client + ":5000", http.Header{"X-Forwarded-For": {"1.2.3.4"}}, client},
		{"TRUSTED_PROXIES", "192.0.2.0/24", "192.0.2.5:80", http.Header{"X-Forwarded-For": {client}}, client},
		{"TRUSTED_PROXIES replaces the default", "192.0.2.0/24", ingress, http.Header{"X-Forwarded-For": {client}}, "100.100.0.12"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Setenv("TRUSTED_PROXIES", tt.trusted)
			router := gin.New()
			if err := ConfigureTrustedProxies(router); err != nil {
				t.Fatal(err)
			}
			router.GET("/", func(c *gin.Context) { c.String(http.StatusOK, c.ClientIP()) })
			req := httptest.NewRequest(http.MethodGet, "/", nil)
			req.RemoteAddr = tt.remote
			req.Header = tt.header
			w := httptest.NewRecorder()
			router.ServeHTTP(w, req)
			if got := w.Body.String(); got != tt.want {
				t.Errorf("client IP = %s, want %s", got, tt.want)
			}
		})
	}

	t.Setenv("TRUSTED_PROXIES", "not a network")
	if err := ConfigureTrustedProxies(gin.New()); err == nil {
		t.Error("an invalid TRUSTED_PROXIES should be an error")
	}
}

func TestClientSource(t *testing.T) {
	for remote, want := range map[string]string{
		"203.0.113.9:1":             "203.0.113.9",
		"[::ffff:203.0.113.9]:1":    "203.0.113.9",
		"[2001:db8:1:2:3:4:5:6]:1":  "2001:db8:1:2::/64",
		"[2001:db8:1:2:ffff::1]:99": "2001:db8:1:2::/64",
	} {
		c, _ := gin.CreateTestContext(httptest.NewRecorder())
		c.Request = httptest.NewRequest(http.MethodGet, "/", nil)
		c.Request.RemoteAddr = remote
		if got := ClientSource(c); got != want {
			t.Errorf("ClientSource(%s) = %s, want %s", remote, got, want)
		}
	}
}

// TestJWTFollowsAccount checks that a token stops working, or loses its admin
// rights, as soon as the account behind it changes.
func TestJWTFollowsAccount(t *testing.T) {
	admin, _ := auth.GenerateToken(2, true, 0)
	tests := []struct {
		name   string
		change map[string]any
		delete bool
		want   int
	}{
		{name: "unchanged", want: http.StatusOK},
		{name: "demoted", change: map[string]any{"is_admin": false}, want: http.StatusForbidden},
		{name: "password changed", change: map[string]any{"token_version": 1}, want: http.StatusUnauthorized},
		{name: "deleted", delete: true, want: http.StatusUnauthorized},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			db := addTestUsers(t, newMiddlewareTestDB(t))
			if tt.change != nil {
				db.Model(&models.User{}).Where("id = 2").Updates(tt.change)
			}
			if tt.delete {
				db.Delete(&models.User{}, 2)
			}
			router := gin.New()
			router.GET("/", AuthRequired(db), AdminRequired(), func(c *gin.Context) { c.Status(http.StatusOK) })
			req := httptest.NewRequest(http.MethodGet, "/", nil)
			req.Header.Set("Authorization", "Bearer "+admin)
			w := httptest.NewRecorder()
			router.ServeHTTP(w, req)
			if w.Code != tt.want {
				t.Errorf("got %d, want %d", w.Code, tt.want)
			}
		})
	}

	t.Run("database down", func(t *testing.T) {
		db := newMiddlewareTestDB(t)
		sqlDB, _ := db.DB()
		sqlDB.Close()
		router := gin.New()
		router.GET("/", AuthRequired(db), func(c *gin.Context) { c.Status(http.StatusOK) })
		req := httptest.NewRequest(http.MethodGet, "/", nil)
		req.Header.Set("Authorization", "Bearer "+admin)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		if w.Code != http.StatusServiceUnavailable {
			t.Errorf("got %d, want 503: a 401 would sign everyone out", w.Code)
		}
	})
}

func TestRedactQuery(t *testing.T) {
	for raw, want := range map[string]string{
		"":                            "",
		"limit=10&q=rex":              "limit=10&q=rex",
		"token=abc":                   "token=REDACTED",
		"a=1&TOKEN=abc&b=2":           "a=1&TOKEN=REDACTED&b=2",
		"%74oken=abc":                 "%74oken=REDACTED",
		"code=abc&state=def&x=%20":    "code=REDACTED&state=REDACTED&x=%20",
		"%zz=abc":                     "REDACTED",
		"token=abc;def&token=another": "token=REDACTED&token=REDACTED",
	} {
		if got := redactQuery(raw); got != want {
			t.Errorf("redactQuery(%q) = %q, want %q", raw, got, want)
		}
	}
}
