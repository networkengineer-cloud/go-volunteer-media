package main

import (
	"io/fs"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/trace"
)

// unmatchedRoute is the http.route value recorded for requests that match no
// registered Gin route, so dashboards and alerts can count them instead of
// seeing a series with no route label at all.
const unmatchedRoute = "unmatched"

// spaRoutePrefixes are the first path segments of the client-side routes in
// frontend/src/App.tsx. Only extensionless GET/HEAD paths under one of these
// are answered with index.html; everything else unmatched is a real 404.
// TestSPAFallback_ServesEveryAppRoute parses App.tsx, so adding a client
// route under a new prefix without updating this list fails that test.
var spaRoutePrefixes = map[string]bool{
	"":               true, // "/" itself (GET has its own route; this covers HEAD)
	"login":          true,
	"reset-password": true,
	"setup-password": true,
	"dashboard":      true,
	"groups":         true,
	"settings":       true,
	"users":          true,
	"admin":          true,
}

// registerFrontendRoutes serves the embedded SPA: the shell, the known static
// files, /assets, and the NoRoute fallback. Factored out of main() so the
// tests exercise the same routing main() uses.
func registerFrontendRoutes(router *gin.Engine, distFS fs.FS, indexBytes []byte, assetsFS fs.FS) {
	// Serve frontend from embedded filesystem (guarantees correct MIME types)
	router.GET("/", func(c *gin.Context) {
		c.Data(http.StatusOK, "text/html; charset=utf-8", indexBytes)
	})
	router.GET("/favicon.svg", func(c *gin.Context) {
		c.FileFromFS("favicon.svg", http.FS(distFS))
	})
	router.GET("/vite.svg", func(c *gin.Context) {
		c.FileFromFS("vite.svg", http.FS(distFS))
	})
	router.StaticFS("/assets", http.FS(assetsFS))

	// Serve index.html for client-side routes (SPA deep links); 404 for
	// everything else, including unknown /api paths and scanner probes.
	router.NoRoute(spaFallback(indexBytes))
}

// isSPAPath reports whether an unmatched path should load the SPA shell.
// Dotfiles (/.env, /.git/config), anything with a file extension (*.php,
// /config.json, missing /assets files) and unknown top-level paths are not
// client routes.
func isSPAPath(path string) bool {
	segments := strings.Split(strings.Trim(path, "/"), "/")
	for _, s := range segments {
		if strings.Contains(s, ".") {
			return false
		}
	}
	return spaRoutePrefixes[segments[0]]
}

// spaFallback is the router's NoRoute handler. It serves index.html for
// client-side routes (deep links such as /groups/1) and a 404 for everything
// else, so scanner probes show up as 404s rather than as successful page loads.
func spaFallback(indexBytes []byte) gin.HandlerFunc {
	return func(c *gin.Context) {
		// Static routes (/assets, /uploads) also fall through to NoRoute on a
		// missing file; those keep their own route label.
		if c.FullPath() == "" {
			trace.SpanFromContext(c.Request.Context()).SetAttributes(attribute.String("http.route", unmatchedRoute))
		}

		path := c.Request.URL.Path
		if path == "/api" || strings.HasPrefix(path, "/api/") {
			c.JSON(http.StatusNotFound, gin.H{"error": "Not found"})
			return
		}
		if (c.Request.Method == http.MethodGet || c.Request.Method == http.MethodHead) && isSPAPath(path) {
			c.Data(http.StatusOK, "text/html; charset=utf-8", indexBytes)
			return
		}
		c.String(http.StatusNotFound, "404 page not found")
	}
}

// unmatchedRouteMetricAttrs gives otelgin's HTTP server metrics an
// http.route of "unmatched" when no route matched. otelgin omits the label
// when c.FullPath() is empty; for matched requests it appends the real route
// after these attributes, which takes precedence.
func unmatchedRouteMetricAttrs(c *gin.Context) []attribute.KeyValue {
	if c.FullPath() == "" {
		return []attribute.KeyValue{attribute.String("http.route", unmatchedRoute)}
	}
	return nil
}
