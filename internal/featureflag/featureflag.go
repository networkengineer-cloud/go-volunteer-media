// Package featureflag evaluates the LaunchDarkly flags that decide who may use
// a feature. It is for per-user rollouts; features that are on or off for
// everyone use an env var (embedding.OptInEnvFlag).
//
// Everything fails closed: no SDK key, no connection to LaunchDarkly, a
// missing flag or an evaluation error all mean "off".
//
// LaunchDarkly only ever receives User.PublicID and the username, or the fixed
// key "anonymous" when nobody is signed in: never the numeric ID, a real name or
// an email. The ID is the key, because an admin can change someone's username.
// The username is there to recognize people by, and to target them with.
package featureflag

import (
	"os"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/launchdarkly/go-sdk-common/v3/ldcontext"
	"github.com/launchdarkly/go-sdk-common/v3/ldlog"
	"github.com/launchdarkly/go-sdk-common/v3/ldreason"
	ld "github.com/launchdarkly/go-server-sdk/v7"
	"github.com/launchdarkly/go-server-sdk/v7/interfaces"
	"github.com/launchdarkly/go-server-sdk/v7/ldcomponents"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/logging"
)

// MCPPilot is the flag that lets a user connect Claude through internal/mcpserver.
const MCPPilot = "mcp-pilot"

// NewLook is the flag that offers a user the "Try the new look" switch in
// their settings. GET /api/me reports it as new_look_available.
const NewLook = "new-look-toggle"

// maxOutage is how long the last known flag values are trusted after the
// connection to LaunchDarkly drops. The SDK reconnects its stream routinely,
// so a short gap must not switch a feature off, but during a longer one a flag
// that has been turned off would still look on. The time runs from when the SDK
// notices: a connection that dies silently takes it up to 5 minutes (its stream
// read timeout), so a flag can look on for up to about 7 minutes.
const maxOutage = 2 * time.Minute

// Client evaluates flags. A nil Client is valid and reports every flag off.
type Client struct {
	ld *ld.LDClient
}

// NewFromEnv connects with LAUNCHDARKLY_SDK_KEY, the server-side SDK key. It
// returns nil when the key is unset. It never blocks startup: the connection
// is made in the background, and flags are off until it is up.
func NewFromEnv() *Client {
	key := strings.TrimSpace(os.Getenv("LAUNCHDARKLY_SDK_KEY"))
	if key == "" {
		return nil
	}
	c, err := New(key, ld.Config{
		DiagnosticOptOut: true,
		Logging:          ldcomponents.Logging().MinLevel(ldlog.Warn),
	})
	if err != nil {
		logging.Error("Failed to create the LaunchDarkly client; its flags are off", err)
		return nil
	}
	return c
}

// New creates a Client with an explicit configuration.
func New(sdkKey string, cfg ld.Config) (*Client, error) {
	client, err := ld.MakeCustomClient(sdkKey, cfg, 0)
	if client == nil {
		return nil, err
	}
	return &Client{ld: client}, nil
}

// Close flushes pending events and disconnects.
func (c *Client) Close() {
	if c == nil {
		return
	}
	if err := c.ld.Close(); err != nil {
		logging.WithField("error", err.Error()).Warn("Failed to close the LaunchDarkly client")
	}
}

// IsOn reports whether the flag's targeting is switched on at all, whoever it
// targets. It is for requests made before anyone has signed in.
func (c *Client) IsOn(flag string) bool {
	_, on := c.evaluate(flag, anonymousContext())
	return on
}

// EnabledFor reports whether the flag is on and serves true to this user.
// A user without a public ID is never enabled.
func (c *Client) EnabledFor(flag string, publicID *uuid.UUID, username string) bool {
	if publicID == nil || *publicID == uuid.Nil {
		return false
	}
	value, on := c.evaluate(flag, userContext(*publicID, username))
	return on && value
}

func anonymousContext() ldcontext.Context {
	return ldcontext.NewBuilder("anonymous").Anonymous(true).Build()
}

// userContext has the username as its "name", which is what LaunchDarkly's
// dashboard shows people by.
func userContext(publicID uuid.UUID, username string) ldcontext.Context {
	return ldcontext.NewBuilder(publicID.String()).Name(username).Build()
}

// evaluate returns the flag's value and whether its targeting is on. The value
// alone isn't enough: a flag that is switched off serves its "off variation",
// which someone could have set to true.
func (c *Client) evaluate(flag string, ctx ldcontext.Context) (value, on bool) {
	if c == nil || !c.connected() {
		return false, false
	}
	value, detail, err := c.ld.BoolVariationDetail(flag, ctx, false)
	if err != nil {
		return false, false
	}
	switch detail.Reason.GetKind() {
	case ldreason.EvalReasonFallthrough, ldreason.EvalReasonTargetMatch, ldreason.EvalReasonRuleMatch:
		return value, true
	default:
		return false, false
	}
}

func (c *Client) connected() bool {
	return usable(c.ld.GetDataSourceStatusProvider().GetStatus(), time.Now())
}

func usable(status interfaces.DataSourceStatus, now time.Time) bool {
	switch status.State {
	case interfaces.DataSourceStateValid:
		return true
	case interfaces.DataSourceStateInterrupted:
		return now.Sub(status.StateSince) < maxOutage
	default:
		return false
	}
}
