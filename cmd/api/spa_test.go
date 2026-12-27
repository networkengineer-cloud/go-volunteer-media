package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/gin-gonic/gin"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	sdkmetric "go.opentelemetry.io/otel/sdk/metric"
	"go.opentelemetry.io/otel/sdk/metric/metricdata"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/sdk/trace/tracetest"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
)

const testIndexHTML = "<!doctype html><div id=\"root\"></div>"

// newFrontendTestRouter builds a router the way main() does: core middleware,
// a real API route, then the embedded-frontend routes with a fake dist.
func newFrontendTestRouter(t *testing.T) *gin.Engine {
	t.Helper()
	gin.SetMode(gin.TestMode)
	dist := fstest.MapFS{
		"index.html":       {Data: []byte(testIndexHTML)},
		"favicon.svg":      {Data: []byte("<svg/>")},
		"vite.svg":         {Data: []byte("<svg/>")},
		"assets/index.js":  {Data: []byte("console.log(1)")},
		"assets/index.css": {Data: []byte("body{}")},
	}
	assets := fstest.MapFS{
		"index.js":  dist["assets/index.js"],
		"index.css": dist["assets/index.css"],
	}
	router := gin.New()
	registerCoreMiddleware(router, "test-service")
	router.GET("/api/settings", func(c *gin.Context) { c.JSON(http.StatusOK, gin.H{}) })
	registerTestMCPRoutes(t, router, true)
	registerFrontendRoutes(router, dist, []byte(testIndexHTML), assets)
	return router
}

func doRequest(router *gin.Engine, method, path string) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	router.ServeHTTP(w, httptest.NewRequest(method, path, nil))
	return w
}

func TestSPAFallback_ProbesGet404(t *testing.T) {
	router := newFrontendTestRouter(t)
	probes := []string{
		"/.env",
		"/2023/.env",
		"/.aws/.env",
		"/.git/config",
		"/.git/HEAD",
		"/.well-known/security.txt",
		"/wp-login.php",
		"/admin/config.php",
		"/groups/1/.env",
		"/groups/../.env",
		"/config.json",
		"/phpinfo",
		"/wp-admin/",
		"/assets/",
		"/assets/missing.js",
		"/assets/missing",
		"/uploads/x.jpg",
	}
	for _, p := range probes {
		w := doRequest(router, http.MethodGet, p)
		if w.Code != http.StatusNotFound {
			t.Errorf("GET %s: expected 404, got %d", p, w.Code)
		}
		if strings.Contains(w.Body.String(), testIndexHTML) {
			t.Errorf("GET %s: served index.html", p)
		}
		if strings.Contains(w.Body.String(), "index.js") {
			t.Errorf("GET %s: listed the assets directory", p)
		}
	}
}

func TestSPAFallback_UnknownAPIPathIsJSON404(t *testing.T) {
	router := newFrontendTestRouter(t)
	for _, p := range []string{"/api", "/api/nope", "/api/v1/.env"} {
		for _, m := range []string{http.MethodGet, http.MethodPost} {
			w := doRequest(router, m, p)
			if w.Code != http.StatusNotFound {
				t.Errorf("%s %s: expected 404, got %d", m, p, w.Code)
			}
			if ct := w.Header().Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
				t.Errorf("%s %s: expected JSON, got %q", m, p, ct)
			}
		}
	}
}

func TestSPAFallback_NonGetToClientRouteIs404(t *testing.T) {
	router := newFrontendTestRouter(t)
	if w := doRequest(router, http.MethodPost, "/login"); w.Code != http.StatusNotFound {
		t.Fatalf("POST /login: expected 404, got %d", w.Code)
	}
}

func TestSPAFallback_StaticFilesAndShell(t *testing.T) {
	router := newFrontendTestRouter(t)
	for _, p := range []string{"/", "/favicon.svg", "/vite.svg", "/assets/index.js", "/assets/index.css", "/api/settings"} {
		if w := doRequest(router, http.MethodGet, p); w.Code != http.StatusOK {
			t.Errorf("GET %s: expected 200, got %d", p, w.Code)
		}
	}
	if w := doRequest(router, http.MethodHead, "/"); w.Code != http.StatusOK {
		t.Errorf("HEAD /: expected 200, got %d", w.Code)
	}
}

// A browser that keeps an old index.html asks for /assets files the last deploy
// removed, and shows a blank page.
func TestFrontend_CacheHeaders(t *testing.T) {
	router := newFrontendTestRouter(t)
	for path, want := range map[string]string{
		"/":                  "no-cache",
		"/groups/1":          "no-cache",
		"/assets/index.js":   "public, max-age=31536000, immutable",
		"/assets/missing.js": "no-store",
	} {
		w := doRequest(router, http.MethodGet, path)
		if got := w.Header().Values("Cache-Control"); len(got) != 1 || got[0] != want {
			t.Errorf("GET %s: Cache-Control = %q, want %q", path, got, want)
		}
	}
}

func TestSPAFallback_ClientRoutesIgnoreCase(t *testing.T) {
	router := newFrontendTestRouter(t)
	for _, p := range []string{"/Login", "/DASHBOARD", "/Groups/1", "/Admin/Users"} {
		w := doRequest(router, http.MethodGet, p)
		if w.Code != http.StatusOK || w.Body.String() != testIndexHTML {
			t.Errorf("GET %s: expected 200 with index.html, got %d", p, w.Code)
		}
	}
}

func TestHealthAndStaticFiles_AnswerHead(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	router := newFrontendTestRouter(t)
	registerHealthRoutes(router, db)
	for _, p := range []string{"/health", "/healthz", "/ready", "/favicon.svg", "/vite.svg", "/assets/index.js"} {
		for _, m := range []string{http.MethodGet, http.MethodHead} {
			if w := doRequest(router, m, p); w.Code != http.StatusOK {
				t.Errorf("%s %s: expected 200, got %d", m, p, w.Code)
			}
		}
	}
}

// TestSPAFallback_ServesEveryAppRoute reads the client routes out of
// App.tsx and checks each one deep-links to index.html, so a new client route
// under a prefix missing from spaRoutePrefixes fails here, not in prod.
func TestSPAFallback_ServesEveryAppRoute(t *testing.T) {
	src, err := os.ReadFile("../../frontend/src/App.tsx")
	if err != nil {
		t.Fatalf("read App.tsx: %v", err)
	}
	matches := regexp.MustCompile(`path="([^"]+)"`).FindAllStringSubmatch(string(src), -1)
	if len(matches) < 10 {
		t.Fatalf("expected to find App.tsx routes, found %d", len(matches))
	}
	// A path written any other way (path={...}, single quotes) would be skipped
	// silently, so refuse it rather than leave that route unchecked.
	if all := regexp.MustCompile(`\bpath\s*[=:]`).FindAllString(string(src), -1); len(all) != len(matches) {
		t.Fatalf("App.tsx has %d paths but only %d are written as path=\"...\"; use that form so this test can check them", len(all), len(matches))
	}
	param := regexp.MustCompile(`:[A-Za-z]+`)
	router := newFrontendTestRouter(t)
	for _, m := range matches {
		path := param.ReplaceAllString(m[1], "42")
		for _, p := range []string{path, path + "?token=abc", strings.TrimSuffix(path, "/") + "/"} {
			for _, method := range []string{http.MethodGet, http.MethodHead} {
				w := doRequest(router, method, p)
				if w.Code != http.StatusOK {
					t.Errorf("%s %s (route %s): expected 200, got %d", method, p, m[1], w.Code)
					continue
				}
				if method == http.MethodGet && w.Body.String() != testIndexHTML {
					t.Errorf("GET %s: expected index.html body", p)
				}
			}
		}
	}
}

func TestUnmatchedRequests_GetUnmatchedHTTPRoute(t *testing.T) {
	reader := sdkmetric.NewManualReader()
	mp := sdkmetric.NewMeterProvider(sdkmetric.WithReader(reader))
	exporter := tracetest.NewInMemoryExporter()
	tp := sdktrace.NewTracerProvider(sdktrace.WithSyncer(exporter))
	otel.SetMeterProvider(mp)
	otel.SetTracerProvider(tp)
	t.Cleanup(func() {
		_ = mp.Shutdown(context.Background())
		_ = tp.Shutdown(context.Background())
	})

	router := newFrontendTestRouter(t)
	doRequest(router, http.MethodGet, "/.env")
	doRequest(router, http.MethodGet, "/groups/1")
	doRequest(router, http.MethodGet, "/api/settings")

	var rm metricdata.ResourceMetrics
	if err := reader.Collect(context.Background(), &rm); err != nil {
		t.Fatalf("collect: %v", err)
	}
	routesByStatus := map[int64]map[string]bool{}
	found := false
	for _, sm := range rm.ScopeMetrics {
		for _, m := range sm.Metrics {
			if m.Name != "http.server.request.duration" {
				continue
			}
			found = true
			hist, ok := m.Data.(metricdata.Histogram[float64])
			if !ok {
				t.Fatalf("unexpected data type %T", m.Data)
			}
			for _, dp := range hist.DataPoints {
				route, _ := dp.Attributes.Value(attribute.Key("http.route"))
				status, _ := dp.Attributes.Value(attribute.Key("http.response.status_code"))
				if routesByStatus[status.AsInt64()] == nil {
					routesByStatus[status.AsInt64()] = map[string]bool{}
				}
				routesByStatus[status.AsInt64()][route.AsString()] = true
			}
		}
	}
	if !found {
		t.Fatal("http.server.request.duration not recorded")
	}
	if !routesByStatus[404][unmatchedRoute] {
		t.Errorf("expected 404 with http.route=%q, got %v", unmatchedRoute, routesByStatus)
	}
	// The SPA deep link also matches no Gin route, so it is "unmatched" too.
	if !routesByStatus[200][unmatchedRoute] {
		t.Errorf("expected SPA deep link 200 with http.route=%q, got %v", unmatchedRoute, routesByStatus)
	}
	if !routesByStatus[200]["/api/settings"] {
		t.Errorf("matched route lost its http.route, got %v", routesByStatus)
	}

	spanRoutes := map[string]bool{}
	for _, s := range exporter.GetSpans() {
		for _, a := range s.Attributes {
			if a.Key == "http.route" {
				spanRoutes[a.Value.AsString()] = true
			}
		}
	}
	if !spanRoutes[unmatchedRoute] || !spanRoutes["/api/settings"] {
		t.Errorf("expected span http.route values for unmatched and /api/settings, got %v", spanRoutes)
	}
}
