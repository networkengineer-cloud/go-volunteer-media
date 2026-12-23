package main

import (
	"net/http"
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

func (f fakeFlags) IsOn(string) bool                   { return bool(f) }
func (f fakeFlags) EnabledFor(string, *uuid.UUID) bool { return bool(f) }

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

// While the flag is off nothing may show that the feature exists.
func TestMCPRoutes_404WhileTheFlagIsOff(t *testing.T) {
	router := gin.New()
	registerTestMCPRoutes(t, router, false)
	for _, r := range []struct{ method, path string }{
		{http.MethodPost, "/mcp"},
		{http.MethodGet, "/mcp"},
		{http.MethodDelete, "/mcp"},
		{http.MethodGet, "/.well-known/oauth-protected-resource"},
		{http.MethodGet, "/.well-known/oauth-protected-resource/mcp"},
		{http.MethodGet, "/.well-known/oauth-authorization-server"},
		{http.MethodPost, "/oauth/token"},
		{http.MethodGet, "/oauth/authorize"},
		{http.MethodHead, "/oauth/authorize"},
		{http.MethodGet, "/oauth/authorize/"},
		{http.MethodHead, "/oauth/authorize/"},
		{http.MethodGet, "/api/oauth/authorize"},
		{http.MethodPost, "/api/oauth/authorize"},
	} {
		if w := doRequest(router, r.method, r.path); w.Code != http.StatusNotFound {
			t.Errorf("%s %s: got %d, want 404", r.method, r.path, w.Code)
		}
	}
	if len(router.Routes()) != 13 {
		t.Errorf("%d routes are registered; add new ones to this test", len(router.Routes()))
	}
}
