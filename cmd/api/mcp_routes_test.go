package main

import (
	"net/http"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"

	"github.com/networkengineer-cloud/go-volunteer-media/internal/featureflag"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/mcpserver"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/middleware"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/ratelimit"
)

type fakeFlags bool

func (f fakeFlags) IsOn(string) bool                           { return bool(f) }
func (f fakeFlags) EnabledFor(string, *uuid.UUID, string) bool { return bool(f) }

func registerTestMCPRoutes(t *testing.T, router *gin.Engine, on bool) {
	t.Helper()
	var flags mcpserver.Flags = fakeFlags(true)
	if !on {
		flags = (*featureflag.Client)(nil) // what main() has without an SDK key
	}
	db, err := gorm.Open(sqlite.Open("file:"+uuid.NewString()+"?mode=memory&cache=shared"), &gorm.Config{})
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	if err := db.AutoMigrate(&models.RateLimitCounter{}, &models.MCPGrant{}, &models.MCPToken{}); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	server, err := mcpserver.New(db, flags, ratelimit.New(db), "https://portal.example.org")
	if err != nil {
		t.Fatalf("mcpserver.New: %v", err)
	}
	server.RegisterRoutes(router, middleware.AuthRequired(db), spaShell([]byte(testIndexHTML)))
}

// While the flag is off nothing may show that the feature exists. That includes
// Gin's own redirects for stray slashes, which run before any handler.
func TestMCPRoutes_404WhileTheFlagIsOff(t *testing.T) {
	router := gin.New()
	registerTestMCPRoutes(t, router, false)
	router.NoRoute(spaFallback([]byte(testIndexHTML)))
	routes := []struct{ method, path string }{
		{http.MethodPost, "/mcp"},
		{http.MethodGet, "/mcp"},
		{http.MethodDelete, "/mcp"},
		{http.MethodGet, "/.well-known/oauth-protected-resource"},
		{http.MethodGet, "/.well-known/oauth-authorization-server"},
		{http.MethodPost, "/oauth/token"},
		{http.MethodGet, "/oauth/authorize"},
		{http.MethodHead, "/oauth/authorize"},
		{http.MethodGet, "/api/oauth/authorize"},
		{http.MethodPost, "/api/oauth/authorize"},
	}
	for _, r := range routes {
		for _, below := range []string{"", "/", "//", "/mcp", "/mcp/", "/mcp//"} {
			unknown := "/no-such-page"
			if strings.HasPrefix(r.path, "/api/") {
				unknown = "/api/no-such-route"
			}
			w, want := doRequest(router, r.method, r.path+below), doRequest(router, r.method, unknown)
			if w.Code != http.StatusNotFound {
				t.Errorf("%s %s: got %d, want 404", r.method, r.path+below, w.Code)
			}
			if w.Body.String() != want.Body.String() || w.Header().Get("Content-Type") != want.Header().Get("Content-Type") {
				t.Errorf("%s %s: got %q, unlike an unknown address (%q)", r.method, r.path+below, w.Body, want.Body)
			}
			if got, unknown := w.Header().Get("Cache-Control"), want.Header().Get("Cache-Control"); got != unknown {
				t.Errorf("%s %s: Cache-Control is %q, but %q for an unknown address", r.method, r.path+below, got, unknown)
			}
		}
	}
	// Each path is registered twice: itself, and everything below it.
	if len(router.Routes()) != 2*len(routes) {
		t.Errorf("%d routes are registered; add new ones to this test", len(router.Routes()))
	}
}

func TestMCPRoutes_StraySlashesWhileTheFlagIsOn(t *testing.T) {
	router := gin.New()
	registerTestMCPRoutes(t, router, true)
	for _, r := range []struct {
		method, path string
		want         int
	}{
		{http.MethodPost, "/mcp", http.StatusUnauthorized},
		{http.MethodPost, "/mcp/", http.StatusUnauthorized},
		{http.MethodPost, "/mcp/other", http.StatusNotFound},
		{http.MethodGet, "/.well-known/oauth-protected-resource", http.StatusOK},
		{http.MethodGet, "/.well-known/oauth-protected-resource/", http.StatusOK},
		{http.MethodGet, "/.well-known/oauth-protected-resource/mcp", http.StatusOK},
		{http.MethodGet, "/.well-known/oauth-protected-resource/mcp/", http.StatusOK},
		{http.MethodGet, "/.well-known/oauth-protected-resource/other", http.StatusNotFound},
		{http.MethodGet, "/oauth/authorize/", http.StatusOK},
		{http.MethodGet, "/oauth/authorize/other", http.StatusNotFound},
		{http.MethodGet, "/api/oauth/authorize/", http.StatusUnauthorized},
	} {
		if w := doRequest(router, r.method, r.path); w.Code != r.want {
			t.Errorf("%s %s: got %d, want %d", r.method, r.path, w.Code, r.want)
		}
	}
}
