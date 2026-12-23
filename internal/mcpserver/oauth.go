package mcpserver

import (
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strings"

	"github.com/gin-gonic/gin"
	appauth "github.com/networkengineer-cloud/go-volunteer-media/internal/auth"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/logging"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/middleware"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
)

const (
	// ClientID is the only OAuth client: Claude. It is typed into Claude's
	// connector settings and is not a secret. There is no client registration.
	ClientID = "myhaws-claude"

	// claudeCallback is where Claude's web, desktop and mobile apps receive
	// the authorization code.
	claudeCallback = "https://claude.ai/api/mcp/auth_callback"

	scope = "mcp:read"
)

func (s *Server) protectedResourceMetadata(c *gin.Context) {
	c.JSON(http.StatusOK, gin.H{
		"resource":                 s.resourceURL(),
		"authorization_servers":    []string{s.baseURL},
		"scopes_supported":         []string{scope},
		"bearer_methods_supported": []string{"header"},
	})
}

func (s *Server) authorizationServerMetadata(c *gin.Context) {
	c.JSON(http.StatusOK, gin.H{
		"issuer":                                s.baseURL,
		"authorization_endpoint":                s.baseURL + "/oauth/authorize",
		"token_endpoint":                        s.baseURL + "/oauth/token",
		"scopes_supported":                      []string{scope},
		"response_types_supported":              []string{"code"},
		"grant_types_supported":                 []string{"authorization_code", "refresh_token"},
		"code_challenge_methods_supported":      []string{"S256"},
		"token_endpoint_auth_methods_supported": []string{"none"},
	})
}

// authorizationRequest is the query Claude sends the browser to
// /oauth/authorize with. The page passes it on unchanged.
type authorizationRequest struct {
	ResponseType        string `form:"response_type" json:"response_type"`
	ClientID            string `form:"client_id" json:"client_id"`
	RedirectURI         string `form:"redirect_uri" json:"redirect_uri"`
	CodeChallenge       string `form:"code_challenge" json:"code_challenge"`
	CodeChallengeMethod string `form:"code_challenge_method" json:"code_challenge_method"`
	State               string `form:"state" json:"state"`
	Resource            string `form:"resource" json:"resource"`
}

var codeChallengePattern = regexp.MustCompile(`^[A-Za-z0-9_-]{43}$`)

// problem returns what is wrong with the request, or "". Nothing is sent to
// redirect_uri when there is a problem, since it may be the problem.
func (r authorizationRequest) problem(s *Server) string {
	switch {
	case r.ClientID != ClientID:
		return "This connection uses an unknown client ID. Check the client ID in Claude's connector settings."
	case !allowedRedirect(r.RedirectURI):
		return "This connection would send you to an address that isn't Claude's."
	case r.ResponseType != "code":
		return "This connection asked for an unsupported response type."
	case r.CodeChallengeMethod != "S256" || !codeChallengePattern.MatchString(r.CodeChallenge):
		return "This connection didn't include a valid PKCE challenge."
	case !s.validResource(r.Resource):
		return "This connection was meant for a different server. Check the URL in Claude's connector settings."
	}
	return ""
}

// validResource accepts a missing resource: there is only one here.
func (s *Server) validResource(resource string) bool {
	return resource == "" || strings.TrimRight(resource, "/") == s.resourceURL()
}

// allowedRedirect accepts Claude's hosted callback, and Claude Code's, which
// listens on this computer on a port that varies (RFC 8252 section 7.3).
func allowedRedirect(raw string) bool {
	return raw == claudeCallback || isLoopbackRedirect(raw)
}

func isLoopbackRedirect(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "http" || u.User != nil || u.Path != "/callback" || u.RawQuery != "" || u.Fragment != "" {
		return false
	}
	return u.Hostname() == "localhost" || net.ParseIP(u.Hostname()).Equal(net.IPv4(127, 0, 0, 1))
}

// pilotUser returns the signed-in user, or writes the response and returns nil.
func (s *Server) pilotUser(c *gin.Context) *models.User {
	id, ok := middleware.GetUserID(c)
	if !ok {
		notFound(c)
		return nil
	}
	user, err := s.loadUser(c.Request.Context(), id)
	if err != nil && !errors.Is(err, errNoUser) {
		middleware.GetLogger(c).Error("Failed to load the user for an MCP approval", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to load your account"})
		return nil
	}
	if user == nil || !s.isPilot(user) {
		notFound(c)
		return nil
	}
	// An API token must not be able to turn itself into a longer-lived
	// connection: approving takes a person who signed in.
	if appauth.IsAPIToken(strings.TrimPrefix(c.GetHeader("Authorization"), "Bearer ")) {
		c.JSON(http.StatusForbidden, gin.H{"error": "Sign in with your username and password to approve this"})
		return nil
	}
	return user
}

// describeAuthorization checks the request for the approval page and says what
// to show on it.
func (s *Server) describeAuthorization(c *gin.Context) {
	user := s.pilotUser(c)
	if user == nil {
		return
	}
	var req authorizationRequest
	if err := c.ShouldBindQuery(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid request"})
		return
	}
	if msg := req.problem(s); msg != "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": msg})
		return
	}
	u, _ := url.Parse(req.RedirectURI) // allowedRedirect parsed it
	c.JSON(http.StatusOK, gin.H{
		"username":      user.Username,
		"redirect_host": u.Host,
		"is_local":      isLoopbackRedirect(req.RedirectURI),
	})
}

// decideAuthorization records the user's decision and returns the address the
// page sends the browser to next.
func (s *Server) decideAuthorization(c *gin.Context) {
	user := s.pilotUser(c)
	if user == nil {
		return
	}
	var req struct {
		authorizationRequest
		Approve bool `json:"approve"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid request"})
		return
	}
	if msg := req.problem(s); msg != "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": msg})
		return
	}

	params := url.Values{}
	if req.State != "" {
		params.Set("state", req.State)
	}
	if req.Approve {
		code, err := s.createGrant(c.Request.Context(), user.ID, req.RedirectURI, req.CodeChallenge)
		if err != nil {
			middleware.GetLogger(c).Error("Failed to create an MCP authorization code", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to approve the connection"})
			return
		}
		params.Set("code", code)
		logging.LogMCPAccessApproved(c.Request.Context(), user.ID, c.ClientIP())
	} else {
		params.Set("error", "access_denied")
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, gin.H{"redirect_url": req.RedirectURI + "?" + params.Encode()})
}

// token is the OAuth token endpoint (RFC 6749 section 3.2).
func (s *Server) token(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	fail := func(code, description string) {
		c.JSON(http.StatusBadRequest, gin.H{"error": code, "error_description": description})
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 64<<10)
	if err := c.Request.ParseForm(); err != nil {
		fail("invalid_request", "The body must be form-encoded.")
		return
	}
	form := c.Request.PostForm
	if form.Get("client_id") != ClientID {
		fail("invalid_client", "Unknown client_id.")
		return
	}
	if !s.validResource(form.Get("resource")) {
		fail("invalid_target", "Unknown resource.")
		return
	}

	var issued *issuedTokens
	var err error
	switch form.Get("grant_type") {
	case "authorization_code":
		issued, err = s.redeem(c.Request.Context(), models.MCPTokenCode, form.Get("code"), func(g models.MCPGrant) bool {
			return form.Get("redirect_uri") == g.RedirectURI && verifiesChallenge(form.Get("code_verifier"), g.CodeChallenge)
		})
	case "refresh_token":
		issued, err = s.redeem(c.Request.Context(), models.MCPTokenRefresh, form.Get("refresh_token"), nil)
	default:
		fail("unsupported_grant_type", "Use authorization_code or refresh_token.")
		return
	}
	switch {
	case errors.Is(err, errInvalidGrant):
		fail("invalid_grant", "The code or refresh token is invalid, expired or already used.")
	case errors.Is(err, errNotPilot):
		notFound(c)
	case err != nil:
		middleware.GetLogger(c).Error("Failed to issue MCP tokens", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "server_error"})
	default:
		c.JSON(http.StatusOK, gin.H{
			"access_token":  issued.access,
			"token_type":    "Bearer",
			"expires_in":    int(accessTokenLife.Seconds()),
			"refresh_token": issued.refresh,
			"scope":         scope,
		})
	}
}

// verifiesChallenge is PKCE's S256 check (RFC 7636 section 4.6).
func verifiesChallenge(verifier, challenge string) bool {
	return subtle.ConstantTimeCompare([]byte(challengeOf(verifier)), []byte(challenge)) == 1
}

func challengeOf(verifier string) string {
	sum := sha256.Sum256([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}
