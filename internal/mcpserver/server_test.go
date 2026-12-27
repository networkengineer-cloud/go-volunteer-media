package mcpserver

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	ld "github.com/launchdarkly/go-server-sdk/v7"
	"github.com/launchdarkly/go-server-sdk/v7/ldcomponents"
	"github.com/launchdarkly/go-server-sdk/v7/testhelpers/ldtestdata"
	"github.com/modelcontextprotocol/go-sdk/auth"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/modelcontextprotocol/go-sdk/oauthex"
	appauth "github.com/networkengineer-cloud/go-volunteer-media/internal/auth"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/featureflag"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/handlers"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/logging"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/middleware"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/ratelimit"
	"gorm.io/gorm"
)

// testApp is the MCP server in an app with the real auth middleware, an
// offline LaunchDarkly and a real HTTP listener.
type testApp struct {
	t      *testing.T
	db     *gorm.DB
	server *Server
	url    string
	flag   *ldtestdata.TestDataSource
	pilot  *models.User
	other  *models.User
}

// setFlag switches the pilot flag, which targets only a.pilot.
func (a *testApp) setFlag(on bool) {
	a.flag.Update(a.flag.Flag(featureflag.MCPPilot).BooleanFlag().On(on).
		ClearTargets().FallthroughVariation(false).VariationForUser(a.pilot.PublicID.String(), true))
}

func newTestDB(t *testing.T) *gorm.DB {
	t.Helper()
	db := handlers.SetupTestDB(t)
	if err := db.AutoMigrate(&models.AnimalImage{}, &models.AnimalVideo{}, &models.AnimalBQIncident{}, &models.Script{},
		&models.RateLimitCounter{}, &models.MCPGrant{}, &models.MCPToken{}); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	return db
}

func newTestApp(t *testing.T, db *gorm.DB) *testApp {
	t.Helper()
	gin.SetMode(gin.TestMode)
	a := &testApp{t: t, db: db, flag: ldtestdata.DataSource()}
	a.pilot = handlers.CreateTestUser(t, db, "pilot", "pilot@example.org", "password123", false)
	a.other = handlers.CreateTestUser(t, db, "other", "other@example.org", "password123", true)
	a.setFlag(true)
	flags, err := featureflag.New("test-key", ld.Config{DataSource: a.flag, Events: ldcomponents.NoEvents(), Logging: ldcomponents.NoLogging()})
	if err != nil {
		t.Fatalf("featureflag.New: %v", err)
	}
	t.Cleanup(flags.Close)
	for deadline := time.Now().Add(5 * time.Second); !flags.IsOn(featureflag.MCPPilot); time.Sleep(time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("the test flag didn't come on")
		}
	}

	router := gin.New()
	listener := httptest.NewServer(router)
	t.Cleanup(listener.Close)
	a.url = listener.URL
	if a.server, err = New(db, flags, ratelimit.New(db), a.url); err != nil {
		t.Fatalf("New: %v", err)
	}
	authRequired := middleware.AuthRequired(db)
	router.GET("/api/me", authRequired, handlers.GetCurrentUser(db, flags))
	a.server.RegisterRoutes(router, authRequired, func(c *gin.Context) { c.String(http.StatusOK, "page") })
	return a
}

func (a *testApp) appToken(u *models.User) string {
	a.t.Helper()
	token, err := appauth.GenerateToken(u.ID, u.IsAdmin, u.TokenVersion)
	if err != nil {
		a.t.Fatal(err)
	}
	return token
}

// do sends a request and returns the status, headers and decoded JSON body.
func (a *testApp) do(method, path, bearer, contentType, body string) (int, http.Header, map[string]any) {
	a.t.Helper()
	req, err := http.NewRequest(method, a.url+path, strings.NewReader(body))
	if err != nil {
		a.t.Fatal(err)
	}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	req.Header.Set("Accept", "application/json, text/event-stream")
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		a.t.Fatal(err)
	}
	defer func() { _ = res.Body.Close() }()
	raw, _ := io.ReadAll(res.Body)
	var out map[string]any
	_ = json.Unmarshal(raw, &out)
	return res.StatusCode, res.Header, out
}

const testVerifier = "a-verifier-that-is-long-enough-for-pkce-0123456789"

func authorizeParams() map[string]string {
	return map[string]string{
		"response_type":         "code",
		"client_id":             ClientID,
		"redirect_uri":          claudeCallback,
		"code_challenge":        challengeOf(testVerifier),
		"code_challenge_method": "S256",
		"state":                 "st&te",
	}
}

// decide answers the approval page as u and returns the redirect's query.
func (a *testApp) decide(bearer string, params map[string]string, approve bool) (int, url.Values) {
	a.t.Helper()
	body := map[string]any{"approve": approve}
	for k, v := range params {
		body[k] = v
	}
	raw, _ := json.Marshal(body)
	status, _, res := a.do("POST", "/api/oauth/authorize", bearer, "application/json", string(raw))
	to, _ := res["redirect_url"].(string)
	u, err := url.Parse(to)
	if err != nil {
		a.t.Fatal(err)
	}
	return status, u.Query()
}

func (a *testApp) code() string {
	a.t.Helper()
	status, q := a.decide(a.appToken(a.pilot), authorizeParams(), true)
	if status != 200 || q.Get("code") == "" || q.Get("state") != "st&te" {
		a.t.Fatalf("approve: %d %v", status, q)
	}
	return q.Get("code")
}

func (a *testApp) token(form url.Values) (int, map[string]any) {
	a.t.Helper()
	status, _, body := a.do("POST", "/oauth/token", "", "application/x-www-form-urlencoded", form.Encode())
	return status, body
}

func codeForm(code string) url.Values {
	return url.Values{"grant_type": {"authorization_code"}, "client_id": {ClientID}, "code": {code},
		"redirect_uri": {claudeCallback}, "code_verifier": {testVerifier}}
}

func refreshForm(token string) url.Values {
	return url.Values{"grant_type": {"refresh_token"}, "client_id": {ClientID}, "refresh_token": {token}}
}

// connect signs the pilot in and returns an access and a refresh token.
func (a *testApp) connect() (access, refresh string) {
	a.t.Helper()
	status, body := a.token(codeForm(a.code()))
	if status != 200 {
		a.t.Fatalf("token: %d %v", status, body)
	}
	return body["access_token"].(string), body["refresh_token"].(string)
}

const listToolsCall = `{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}`

func (a *testApp) mcpStatus(bearer string) int {
	a.t.Helper()
	status, _, _ := a.do("POST", "/mcp", bearer, "application/json", listToolsCall)
	return status
}

func TestAccess_WhoGetsWhat(t *testing.T) {
	a := newTestApp(t, newTestDB(t))

	// Before sign-in, with the flag on: 401 that says where to sign in.
	status, header, _ := a.do("POST", "/mcp", "", "application/json", listToolsCall)
	if status != 401 || !strings.Contains(header.Get("WWW-Authenticate"), a.url+"/.well-known/oauth-protected-resource/mcp") {
		t.Errorf("not signed in: got %d %q", status, header.Get("WWW-Authenticate"))
	}
	access, refresh := a.connect()
	if got := a.mcpStatus(access); got != 200 {
		t.Fatalf("pilot: got %d", got)
	}

	// A signed-in user outside the pilot, even a site admin, sees nothing.
	otherToken := a.appToken(a.other)
	if status, _ := a.decide(otherToken, authorizeParams(), true); status != 404 {
		t.Errorf("approval by another user: got %d, want 404", status)
	}
	if status, _, _ := a.do("GET", "/api/oauth/authorize?"+values(authorizeParams()), otherToken, "", ""); status != 404 {
		t.Errorf("approval page for another user: got %d, want 404", status)
	}

	// Taken out of the pilot while the flag stays on: also 404.
	pilot := a.pilot
	a.pilot = a.other
	a.setFlag(true)
	a.pilot = pilot
	if got := a.mcpStatus(access); got != 404 {
		t.Errorf("no longer a pilot: got %d, want 404", got)
	}
	if status, _ := a.token(refreshForm(refresh)); status != 404 {
		t.Errorf("refresh when no longer a pilot: got %d, want 404", status)
	}

	// Switched off in the middle of a session: the next call is a 404, with
	// or without a token.
	a.setFlag(true)
	if got := a.mcpStatus(access); got != 200 {
		t.Fatalf("back in the pilot: got %d", got)
	}
	a.setFlag(false)
	for _, bearer := range []string{access, ""} {
		if got := a.mcpStatus(bearer); got != 404 {
			t.Errorf("flag off: got %d, want 404", got)
		}
	}
	if status, _ := a.token(refreshForm(refresh)); status != 404 {
		t.Errorf("refresh with the flag off: got %d, want 404", status)
	}

	// Being hidden for a while didn't use up the refresh token.
	a.setFlag(true)
	if status, body := a.token(refreshForm(refresh)); status != 200 {
		t.Errorf("refresh once the flag is back on: got %d %v", status, body)
	}
}

func TestAccess_UserWithoutPublicID(t *testing.T) {
	a := newTestApp(t, newTestDB(t))
	access, _ := a.connect()
	if err := a.db.Exec("UPDATE users SET public_id = NULL WHERE id = ?", a.pilot.ID).Error; err != nil {
		t.Fatal(err)
	}
	if got := a.mcpStatus(access); got != 404 {
		t.Errorf("got %d, want 404", got)
	}
	if status, _ := a.decide(a.appToken(a.pilot), authorizeParams(), true); status != 404 {
		t.Errorf("approval: got %d, want 404", status)
	}
}

func TestTokens_WorkOnlyWhereTheyBelong(t *testing.T) {
	a := newTestApp(t, newTestDB(t))
	access, refresh := a.connect()
	app := a.appToken(a.pilot)
	generated, err := appauth.GenerateAPIToken()
	if err != nil {
		t.Fatal(err)
	}
	if err := a.db.Create(&models.APIToken{UserID: a.pilot.ID, Name: "t", TokenHash: generated.Hash,
		TokenPrefix: generated.DisplayPrefix, ExpiresAt: time.Now().Add(time.Hour)}).Error; err != nil {
		t.Fatal(err)
	}

	for name, tt := range map[string]struct {
		token    string
		mcp, api int
	}{
		"MCP access token":  {access, 200, 401},
		"MCP refresh token": {refresh, 401, 401},
		"app login token":   {app, 401, 200},
		"API token":         {generated.Token, 401, 200},
		"made-up token":     {"mcpa_nope", 401, 401},
	} {
		if got := a.mcpStatus(tt.token); got != tt.mcp {
			t.Errorf("%s on /mcp: got %d, want %d", name, got, tt.mcp)
		}
		if got, _, _ := a.do("GET", "/api/me", tt.token, "", ""); got != tt.api {
			t.Errorf("%s on the API: got %d, want %d", name, got, tt.api)
		}
	}
	// Nor may an API token approve a connection that would outlive it.
	if status, _ := a.decide(generated.Token, authorizeParams(), true); status != 403 {
		t.Errorf("approval with an API token: got %d, want 403", status)
	}
}

func TestAccess_DeletedUserIsDeniedImmediately(t *testing.T) {
	a := newTestApp(t, newTestDB(t))
	access, refresh := a.connect()
	if err := a.db.Delete(a.pilot).Error; err != nil {
		t.Fatal(err)
	}
	if got := a.mcpStatus(access); got != 401 {
		t.Errorf("access token: got %d, want 401", got)
	}
	if status, body := a.token(refreshForm(refresh)); status != 400 || body["error"] != "invalid_grant" {
		t.Errorf("refresh token: got %d %v", status, body)
	}
}

func TestAuthorize_RejectsBadRequests(t *testing.T) {
	a := newTestApp(t, newTestDB(t))
	bearer := a.appToken(a.pilot)
	for name, change := range map[string][2]string{
		"client ID":            {"client_id", "someone-else"},
		"redirect elsewhere":   {"redirect_uri", "https://evil.example/api/mcp/auth_callback"},
		"redirect lookalike":   {"redirect_uri", claudeCallback + "/../x"},
		"redirect user info":   {"redirect_uri", "http://localhost@evil.example/callback"},
		"redirect subdomain":   {"redirect_uri", "http://localhost.evil.example/callback"},
		"redirect other path":  {"redirect_uri", "http://localhost:1/elsewhere"},
		"redirect not http(s)": {"redirect_uri", "javascript:alert(1)"},
		"response type":        {"response_type", "token"},
		"no PKCE":              {"code_challenge", ""},
		"plain PKCE":           {"code_challenge_method", "plain"},
		"other resource":       {"resource", "https://evil.example/mcp"},
	} {
		params := authorizeParams()
		params[change[0]] = change[1]
		if status, _ := a.decide(bearer, params, true); status != 400 {
			t.Errorf("%s: approving got %d, want 400", name, status)
		}
		if status, _, _ := a.do("GET", "/api/oauth/authorize?"+values(params), bearer, "", ""); status != 400 {
			t.Errorf("%s: the page got %d, want 400", name, status)
		}
	}
	var grants int64
	a.db.Model(&models.MCPGrant{}).Count(&grants)
	if grants != 0 {
		t.Errorf("%d grants were created", grants)
	}

	if status, _ := a.decide("", authorizeParams(), true); status != 401 {
		t.Errorf("not signed in: got %d, want 401", status)
	}
	if status, q := a.decide(bearer, authorizeParams(), false); status != 200 || q.Get("error") != "access_denied" || q.Has("code") {
		t.Errorf("cancel: got %d %v", status, q)
	}

	params := authorizeParams()
	params["redirect_uri"] = "http://127.0.0.1:49152/callback"
	params["resource"] = a.url + "/mcp"
	status, _, body := a.do("GET", "/api/oauth/authorize?"+values(params), bearer, "", "")
	if status != 200 || body["is_local"] != true || body["redirect_host"] != "127.0.0.1:49152" || body["username"] != "pilot" {
		t.Errorf("Claude Code's callback: got %d %v", status, body)
	}
}

func TestToken_CodeChecks(t *testing.T) {
	a := newTestApp(t, newTestDB(t))
	for name, tt := range map[string]struct {
		field, value, wantError string
	}{
		"wrong verifier":     {"code_verifier", "wrong", "invalid_grant"},
		"wrong redirect":     {"redirect_uri", "http://localhost/callback", "invalid_grant"},
		"wrong code":         {"code", "mcpc_wrong", "invalid_grant"},
		"wrong client":       {"client_id", "x", "invalid_client"},
		"wrong resource":     {"resource", "https://evil.example/mcp", "invalid_target"},
		"unknown grant type": {"grant_type", "password", "unsupported_grant_type"},
	} {
		form := codeForm(a.code())
		form.Set(tt.field, tt.value)
		if status, body := a.token(form); status != 400 || body["error"] != tt.wantError {
			t.Errorf("%s: got %d %v", name, status, body)
		}
	}

	expired := a.code()
	a.server.now = func() time.Time { return time.Now().Add(codeLife + time.Second) }
	if status, body := a.token(codeForm(expired)); status != 400 || body["error"] != "invalid_grant" {
		t.Errorf("expired code: got %d %v", status, body)
	}
}

func TestToken_ReuseRevokesTheConnection(t *testing.T) {
	a := newTestApp(t, newTestDB(t))
	_, first := a.connect()
	status, body := a.token(refreshForm(first))
	if status != 200 {
		t.Fatalf("refresh: %d %v", status, body)
	}
	access, second := body["access_token"].(string), body["refresh_token"].(string)

	// Straight away it may be a retry: refused, but the connection lives on.
	if status, _ := a.token(refreshForm(first)); status != 400 {
		t.Errorf("reuse: got %d, want 400", status)
	}
	if got := a.mcpStatus(access); got != 200 {
		t.Errorf("after an immediate retry: got %d, want 200", got)
	}
	// Later it looks stolen, so everything from that approval stops working.
	a.server.now = func() time.Time { return time.Now().Add(2 * replayGrace) }
	if status, _ := a.token(refreshForm(first)); status != 400 {
		t.Errorf("late reuse: got %d, want 400", status)
	}
	if got := a.mcpStatus(access); got != 401 {
		t.Errorf("access token after late reuse: got %d, want 401", got)
	}
	if status, _ := a.token(refreshForm(second)); status != 400 {
		t.Errorf("newer refresh token after late reuse: got %d, want 400", status)
	}
}

func TestTokens_AreStoredHashedAndCleanedUp(t *testing.T) {
	a := newTestApp(t, newTestDB(t))
	code := a.code()
	_, body := a.token(codeForm(code))
	secrets := []string{code, body["access_token"].(string), body["refresh_token"].(string)}
	var rows []models.MCPToken
	a.db.Find(&rows)
	if len(rows) != 3 {
		t.Fatalf("got %d tokens, want 3", len(rows))
	}
	for i, r := range rows {
		if r.TokenHash != appauth.HashAPIToken(secrets[i]) || strings.Contains(fmt.Sprintf("%+v", r), secrets[i]) {
			t.Errorf("token %d isn't stored as its hash only", i)
		}
	}

	a.server.now = func() time.Time { return time.Now().Add(refreshTokenLife + 2*expiredTokenRetention) }
	a.server.deleteExpired(context.Background())
	var tokens, grants int64
	a.db.Model(&models.MCPToken{}).Count(&tokens)
	a.db.Model(&models.MCPGrant{}).Count(&grants)
	if tokens != 0 || grants != 0 {
		t.Errorf("left %d tokens and %d grants", tokens, grants)
	}
}

func TestNew_RejectsABaseURLThatIsNotAnOrigin(t *testing.T) {
	for _, bad := range []string{"", "www.example.org", "https://example.org/app", "ftp://example.org"} {
		if _, err := New(nil, nil, nil, bad); err == nil {
			t.Errorf("%q was accepted", bad)
		}
	}
}

// signIn runs the MCP SDK's own OAuth client, which follows the MCP
// specification from the 401 on, with the pilot approving in the "browser".
func (a *testApp) signIn() *mcp.ClientSession {
	a.t.Helper()
	handler, err := auth.NewAuthorizationCodeHandler(&auth.AuthorizationCodeHandlerConfig{
		PreregisteredClient: &oauthex.ClientCredentials{ClientID: ClientID},
		RedirectURL:         "http://localhost:3118/callback",
		AuthorizationCodeFetcher: func(_ context.Context, args *auth.AuthorizationArgs) (*auth.AuthorizationResult, error) {
			u, err := url.Parse(args.URL)
			if err != nil {
				return nil, err
			}
			if status, _, _ := a.do("GET", u.RequestURI(), "", "", ""); status != 200 {
				return nil, fmt.Errorf("the approval page answered %d", status)
			}
			params := map[string]string{}
			for k := range u.Query() {
				params[k] = u.Query().Get(k)
			}
			status, q := a.decide(a.appToken(a.pilot), params, true)
			if status != 200 {
				return nil, fmt.Errorf("approving answered %d", status)
			}
			return &auth.AuthorizationResult{Code: q.Get("code"), State: q.Get("state")}, nil
		},
	})
	if err != nil {
		a.t.Fatal(err)
	}
	client := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "1"}, nil)
	session, err := client.Connect(context.Background(), &mcp.StreamableClientTransport{Endpoint: a.url + "/mcp", OAuthHandler: handler}, nil)
	if err != nil {
		a.t.Fatalf("connect: %v", err)
	}
	a.t.Cleanup(func() { _ = session.Close() })
	return session
}

// The whole thing with a real MCP client: sign-in, every tool, and the audit
// log, which must say who called what and when but nothing about the content.
func TestClientSignsInAndUsesEveryTool(t *testing.T) {
	a := newTestApp(t, newTestDB(t))
	group := &models.Group{Name: "Dogs", SchedulingEnabled: true}
	must(t, a.db.Create(group).Error)
	handlers.AddUserToGroupWithAdmin(t, a.db, a.pilot.ID, group.ID, false)
	animal := handlers.CreateTestAnimal(t, a.db, group.ID, "Biscuit", "Dog")
	must(t, a.db.Create(&models.AnimalComment{AnimalID: animal.ID, UserID: a.other.ID, Content: "chewed the leash"}).Error)
	must(t, a.db.Create(&models.AnimalImage{AnimalID: &animal.ID, UserID: a.other.ID, ImageURL: "/api/images/one"}).Error)
	must(t, a.db.Create(&models.Update{GroupID: group.ID, UserID: a.other.ID, Title: "News", Content: "Open day"}).Error)
	for day := range 7 {
		for _, u := range []*models.User{a.pilot, a.other} {
			must(t, a.db.Create(&models.ShiftSlot{UserID: u.ID, GroupID: group.ID, DayOfWeek: day, Hour: 10, Cadence: "weekly"}).Error)
		}
	}
	must(t, a.db.Create(&models.ShiftCoverageRequest{GroupID: group.ID, RequestedByUserID: a.other.ID, Hour: 10, Priority: "normal",
		Date: time.Now().UTC().Truncate(24*time.Hour).AddDate(0, 0, 3), Status: models.CoverageRequestOpen}).Error)
	// Contact details are never returned, hidden or not.
	const phone = "555-0142-7788"
	must(t, a.db.Model(&models.User{}).Where("id IN ?", []uint{a.pilot.ID, a.other.ID}).Update("phone_number", phone).Error)

	var logs bytes.Buffer
	previous := logging.GetDefaultLogger()
	logging.SetDefaultLogger(logging.New(logging.INFO, &logs, true))
	defer logging.SetDefaultLogger(previous)

	session := a.signIn()
	ctx := context.Background()
	tools, err := session.ListTools(ctx, nil)
	must(t, err)
	calls := map[string]struct {
		args map[string]any
		want string
	}{
		"get_animal":        {map[string]any{"name": "biscuit"}, "chewed the leash"},
		"list_animals":      {map[string]any{"group": "dogs"}, "chewed the leash"},
		"list_changes":      {map[string]any{"since": "2020-01-01"}, "chewed the leash"},
		"pre_shift_summary": {map[string]any{}, `"last_shift"`},
		"list_shifts":       {map[string]any{}, `"is_you":true`},
	}
	if len(tools.Tools) != len(calls) {
		t.Errorf("got %d tools, want %d", len(tools.Tools), len(calls))
	}
	for _, tool := range tools.Tools {
		if tool.Annotations == nil || !tool.Annotations.ReadOnlyHint {
			t.Errorf("%s isn't marked read-only", tool.Name)
		}
		call, ok := calls[tool.Name]
		if !ok {
			t.Errorf("unexpected tool %s", tool.Name)
			continue
		}
		result, err := session.CallTool(ctx, &mcp.CallToolParams{Name: tool.Name, Arguments: call.args})
		must(t, err)
		text := result.Content[0].(*mcp.TextContent).Text
		if result.IsError || !strings.Contains(text, call.want) {
			t.Errorf("%s: error %v, got %s", tool.Name, result.IsError, text)
		}
		if raw, err := json.Marshal(result); err != nil || strings.Contains(string(raw), "@example.org") || strings.Contains(string(raw), phone) {
			t.Errorf("%s returned contact details (%v)", tool.Name, err)
		}
		if !strings.Contains(text, a.other.Username) {
			t.Errorf("%s doesn't name the other volunteer, so it can't show their contact details are left out: %s", tool.Name, text)
		}
	}
	// Calls that fail are logged as well.
	result, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "get_animal", Arguments: map[string]any{"name": "Nosuchdog"}})
	if err != nil || !result.IsError {
		t.Errorf("unknown animal: %v %v", result, err)
	}
	if _, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "Secretname"}); err == nil {
		t.Error("an unknown tool should fail")
	}

	logged := map[string]int{}
	for _, line := range strings.Split(strings.TrimSpace(logs.String()), "\n") {
		var entry struct {
			UserID any            `json:"user_id"`
			Fields map[string]any `json:"fields"`
		}
		must(t, json.Unmarshal([]byte(line), &entry))
		if entry.Fields["audit_event"] != string(logging.AuditEventMCPToolCall) {
			continue
		}
		logged[fmt.Sprintf("%v %v", entry.Fields["tool"], entry.Fields["succeeded"])]++
		if fmt.Sprint(entry.UserID) != fmt.Sprint(a.pilot.ID) {
			t.Errorf("logged user %v, want %d", entry.UserID, a.pilot.ID)
		}
		if at, err := time.Parse(time.RFC3339, fmt.Sprint(entry.Fields["called_at"])); err != nil || time.Since(at) > time.Minute {
			t.Errorf("logged time %v", entry.Fields["called_at"])
		}
	}
	for name := range calls {
		if logged[name+" true"] != 1 {
			t.Errorf("%s was logged %d times, want once", name, logged[name+" true"])
		}
	}
	if logged["get_animal false"] != 1 || logged["unknown false"] != 1 {
		t.Errorf("failed calls logged: %v", logged)
	}
	for _, private := range []string{"iscuit", "leash", "Nosuchdog", "Secretname", "mcpa_", "mcpr_", "mcpc_", "@example.org"} {
		if strings.Contains(logs.String(), private) {
			t.Errorf("the log contains %q", private)
		}
	}
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func values(params map[string]string) string {
	v := url.Values{}
	for k, s := range params {
		v.Set(k, s)
	}
	return v.Encode()
}
