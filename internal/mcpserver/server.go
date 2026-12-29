// Package mcpserver lets Claude read the portal on behalf of a signed-in user,
// over the Model Context Protocol (Streamable HTTP at /mcp).
//
// It is a pilot. Every route is behind the LaunchDarkly flag "mcp-pilot"
// (internal/featureflag), checked on each request:
//
//   - flag off, or LaunchDarkly unavailable: every route is a 404
//   - flag on, not signed in: 401, which is what makes Claude start sign-in
//   - signed in, but not a user the flag targets: 404
//
// Sign-in is OAuth 2.1 (oauth.go) with the app's own login behind it. The
// tokens it issues work only here, and the app's own tokens don't work here.
// All tools are read-only and see exactly the groups the user can see in the
// app (internal/authz). See docs/MCP.md for setup.
package mcpserver

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/modelcontextprotocol/go-sdk/auth"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/authz"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/featureflag"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/logging"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/middleware"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/ratelimit"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/version"
	"gorm.io/gorm"
)

// Flags is the part of featureflag.Client this package needs.
type Flags interface {
	IsOn(flag string) bool
	EnabledFor(flag string, publicID *uuid.UUID, username string) bool
}

// Server holds the MCP endpoint and its OAuth authorization server.
type Server struct {
	db      *gorm.DB
	flags   Flags
	limiter *ratelimit.Limiter
	baseURL string
	now     func() time.Time
	mcp     http.Handler
}

// BaseURL is the public origin the app is served from, FRONTEND_URL.
func BaseURL() string {
	if v := strings.TrimRight(strings.TrimSpace(os.Getenv("FRONTEND_URL")), "/"); v != "" {
		return v
	}
	return "http://localhost:5173"
}

// New builds the server. baseURL is the app's public origin without a trailing
// slash; OAuth metadata and links to photos are built from it.
func New(db *gorm.DB, flags Flags, limiter *ratelimit.Limiter, baseURL string) (*Server, error) {
	u, err := url.Parse(baseURL)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" || strings.Trim(u.Path, "/") != "" {
		return nil, fmt.Errorf("mcpserver: base URL %q must be an origin such as https://www.example.org", baseURL)
	}
	s := &Server{db: db, flags: flags, limiter: limiter, baseURL: strings.TrimRight(baseURL, "/"), now: time.Now}

	server := mcp.NewServer(
		&mcp.Implementation{Name: "myhaws", Title: "MyHAWS Volunteer Portal", Version: version.GitSHA},
		&mcp.ServerOptions{Instructions: instructions},
	)
	server.AddReceivingMiddleware(s.auditToolCalls)
	s.addTools(server)

	// Stateless, so any replica can answer any request. The SDK's localhost
	// protection guards servers that trust whoever can reach them; this one
	// requires a token, and may sit behind a proxy on the same host.
	streamable := mcp.NewStreamableHTTPHandler(
		func(*http.Request) *mcp.Server { return server },
		&mcp.StreamableHTTPOptions{
			Stateless:                  true,
			JSONResponse:               true,
			DisableLocalhostProtection: true,
			MaxRequestBodyBytes:        1 << 20,
		},
	)
	s.mcp = auth.RequireBearerToken(s.verifyAccessToken, &auth.RequireBearerTokenOptions{
		ResourceMetadataURL: s.baseURL + "/.well-known/oauth-protected-resource/mcp",
		Scopes:              []string{scope},
	})(s.pilotOnly(streamable))
	return s, nil
}

func (s *Server) resourceURL() string { return s.baseURL + "/mcp" }

// Limits per client IP. Claude's hosted apps call from a few shared addresses.
var (
	mcpLimit     = ratelimit.Check{Rule: ratelimit.Rule{Name: "mcp:ip", Limit: 300, Window: time.Minute}}
	tokenLimit   = ratelimit.Check{Rule: ratelimit.Rule{Name: "mcp_token:ip", Limit: 60, Window: time.Minute}}
	approveLimit = ratelimit.Check{Rule: ratelimit.Rule{Name: "mcp_authorize:ip", Limit: 30, Window: time.Minute}}
)

// RegisterRoutes adds every route. authRequired is middleware.AuthRequired,
// for the approval page's API; it runs after the flag check, since its 401
// would show that the route exists. approvalPage serves the SPA shell.
func (s *Server) RegisterRoutes(router gin.IRouter, authRequired, approvalPage gin.HandlerFunc) {
	on := s.RequireFlagOn()

	// Gin redirects a path with a stray trailing slash before any handler runs,
	// which would give the route away while the flag is off. So take everything
	// below each path too: below names what is served there besides "/", and
	// the rest is a 404.
	handle := func(methods []string, path string, below []string, handlers ...gin.HandlerFunc) {
		known := func(c *gin.Context) {
			if rest := c.Param("rest"); rest != "/" && !slices.Contains(below, rest) {
				notFound(c)
			}
		}
		for _, method := range methods {
			router.Handle(method, path, append([]gin.HandlerFunc{on}, handlers...)...)
			router.Handle(method, path+"/*rest", append([]gin.HandlerFunc{on, known}, handlers...)...)
		}
	}
	get, post := []string{http.MethodGet}, []string{http.MethodPost}

	handle([]string{http.MethodGet, http.MethodPost, http.MethodDelete}, "/mcp", nil,
		ratelimit.Middleware(s.limiter, mcpLimit), gin.WrapH(s.mcp))
	handle(get, "/.well-known/oauth-protected-resource", []string{"/mcp", "/mcp/"}, s.protectedResourceMetadata)
	handle(get, "/.well-known/oauth-authorization-server", nil, s.authorizationServerMetadata)
	handle(post, "/oauth/token", nil, middleware.SmallBody(), ratelimit.Middleware(s.limiter, tokenLimit), s.token)

	// The page is a client route, but it isn't in spaRoutePrefixes: it must be
	// a 404 while the flag is off.
	handle([]string{http.MethodGet, http.MethodHead}, "/oauth/authorize", nil, approvalPage)
	handle(get, "/api/oauth/authorize", nil, authRequired, s.describeAuthorization)
	handle(post, "/api/oauth/authorize", nil, authRequired, ratelimit.Middleware(s.limiter, approveLimit), s.decideAuthorization)
}

// RequireFlagOn answers 404 unless the pilot flag is on.
func (s *Server) RequireFlagOn() gin.HandlerFunc {
	return func(c *gin.Context) {
		if !s.flags.IsOn(featureflag.MCPPilot) {
			notFound(c)
			return
		}
		c.Next()
	}
}

// notFound answers like the app does for an unknown address (spaFallback in
// cmd/api), so that the answer doesn't show that the route exists.
func notFound(c *gin.Context) {
	c.Abort()
	if strings.HasPrefix(c.Request.URL.Path, "/api/") {
		c.JSON(http.StatusNotFound, gin.H{"error": "Not found"})
		return
	}
	c.String(http.StatusNotFound, "404 page not found")
}

// errNoUser means the account behind a token no longer exists.
var errNoUser = errors.New("mcpserver: user not found")

// loadUser reads the account as it is now, so that a deleted or demoted user
// loses access at once.
func (s *Server) loadUser(ctx context.Context, id uint) (*models.User, error) {
	var user models.User
	err := s.db.WithContext(ctx).First(&user, id).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, errNoUser
	}
	if err != nil {
		return nil, err
	}
	return &user, nil
}

func (s *Server) isPilot(user *models.User) bool {
	return s.flags.EnabledFor(featureflag.MCPPilot, user.PublicID, user.Username)
}

const userKey = "user"

// verifyAccessToken accepts only access tokens issued by this package.
func (s *Server) verifyAccessToken(ctx context.Context, token string, _ *http.Request) (*auth.TokenInfo, error) {
	row, err := s.findToken(s.db.WithContext(ctx), models.MCPTokenAccess, token)
	if err != nil {
		return nil, s.verifyError(ctx, err)
	}
	if row == nil || row.Grant.RevokedAt != nil {
		return nil, auth.ErrInvalidToken
	}
	user, err := s.loadUser(ctx, row.Grant.UserID)
	if errors.Is(err, errNoUser) {
		return nil, auth.ErrInvalidToken
	}
	if err != nil {
		return nil, s.verifyError(ctx, err)
	}
	return &auth.TokenInfo{
		Scopes:     []string{scope},
		Expiration: row.ExpiresAt,
		UserID:     fmt.Sprint(user.ID),
		Extra:      map[string]any{userKey: user},
	}, nil
}

// verifyError logs err and returns one without its details: the SDK sends the
// text to the client.
func (s *Server) verifyError(ctx context.Context, err error) error {
	logging.WithContext(ctx).Error("Failed to verify an MCP access token", err)
	return errors.New("could not verify the token")
}

func userFromToken(info *auth.TokenInfo) *models.User {
	if info == nil {
		return nil
	}
	user, _ := info.Extra[userKey].(*models.User)
	return user
}

// pilotOnly hides the endpoint from signed-in users the flag doesn't target.
func (s *Server) pilotOnly(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		user := userFromToken(auth.TokenInfoFromContext(r.Context()))
		if user == nil || !s.isPilot(user) {
			http.Error(w, "Not found", http.StatusNotFound)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// auditToolCalls logs who called which tool and when, including calls that
// fail. It sits outside argument validation so that no call is missed.
func (s *Server) auditToolCalls(next mcp.MethodHandler) mcp.MethodHandler {
	return func(ctx context.Context, method string, req mcp.Request) (mcp.Result, error) {
		call, ok := req.(*mcp.CallToolRequest)
		if !ok {
			return next(ctx, method, req)
		}
		tool := "unknown" // the client chooses the name, so only log real ones
		if toolNames[call.Params.Name] {
			tool = call.Params.Name
		}
		var userID uint
		if user := userFromToken(call.Extra.TokenInfo); user != nil {
			userID = user.ID
		}
		start := time.Now()
		result, err := next(ctx, method, req)
		toolResult, _ := result.(*mcp.CallToolResult)
		logging.LogMCPToolCall(ctx, userID, tool, start, err == nil && toolResult != nil && !toolResult.IsError)
		return result, err
	}
}

func subjectOf(user *models.User) authz.Subject {
	return authz.Subject{UserID: user.ID, IsSiteAdmin: user.IsAdmin}
}
