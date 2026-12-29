package featureflag

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/launchdarkly/go-sdk-common/v3/ldvalue"
	ld "github.com/launchdarkly/go-server-sdk/v7"
	"github.com/launchdarkly/go-server-sdk/v7/interfaces"
	"github.com/launchdarkly/go-server-sdk/v7/ldcomponents"
	"github.com/launchdarkly/go-server-sdk/v7/testhelpers/ldtestdata"
)

func newTestClient(t *testing.T, td *ldtestdata.TestDataSource) *Client {
	t.Helper()
	c, err := New("test-key", ld.Config{
		DataSource: td,
		Events:     ldcomponents.NoEvents(),
		Logging:    ldcomponents.NoLogging(),
	})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	t.Cleanup(c.Close)
	if !c.ld.GetDataSourceStatusProvider().WaitFor(interfaces.DataSourceStateValid, 5*time.Second) {
		t.Fatal("test data source did not become valid")
	}
	return c
}

func TestTargetsOnlyThePilotUser(t *testing.T) {
	pilot, other := uuid.New(), uuid.New()
	td := ldtestdata.DataSource()
	flag := func(on bool) *ldtestdata.FlagBuilder {
		return td.Flag(MCPPilot).BooleanFlag().On(on).FallthroughVariation(false).VariationForUser(pilot.String(), true)
	}
	td.Update(flag(true))
	c := newTestClient(t, td)

	if !c.IsOn(MCPPilot) || !c.EnabledFor(MCPPilot, &pilot, "terry") {
		t.Error("the flag should be on, and enabled for the targeted user")
	}
	if c.EnabledFor(MCPPilot, &other, "other") || c.EnabledFor(MCPPilot, nil, "terry") || c.EnabledFor(MCPPilot, &uuid.Nil, "terry") {
		t.Error("only the targeted user may be enabled")
	}

	// Off means off for everyone, even with a careless "off variation" of true.
	td.Update(flag(false).OffVariation(true))
	if c.IsOn(MCPPilot) || c.EnabledFor(MCPPilot, &pilot, "terry") {
		t.Error("a flag that is switched off must disable everyone at once")
	}
}

func TestTargetsByUsername(t *testing.T) {
	td := ldtestdata.DataSource()
	td.Update(td.Flag(NewLook).BooleanFlag().On(true).FallthroughVariation(false).
		IfMatch("name", ldvalue.String("terry"), ldvalue.String("sam")).ThenReturn(true))
	c := newTestClient(t, td)

	id := uuid.New()
	if !c.EnabledFor(NewLook, &id, "terry") || !c.EnabledFor(NewLook, &id, "sam") {
		t.Error("a rule on the name should enable the users it lists")
	}
	if c.EnabledFor(NewLook, &id, "other") || c.EnabledFor(NewLook, nil, "terry") {
		t.Error("only the users in the rule may be enabled, and only with a public ID")
	}
}

func TestFailsClosed(t *testing.T) {
	id := uuid.New()
	t.Setenv("LAUNCHDARKLY_SDK_KEY", " ")
	if c := NewFromEnv(); c != nil || c.IsOn(MCPPilot) || c.EnabledFor(MCPPilot, &id, "terry") {
		t.Error("no SDK key must mean off")
	}
	if c := newTestClient(t, ldtestdata.DataSource()); c.IsOn(MCPPilot) || c.EnabledFor(MCPPilot, &id, "terry") {
		t.Error("a flag that doesn't exist must mean off")
	}
}

func TestUsable_StopsTrustingOldValuesDuringAnOutage(t *testing.T) {
	now := time.Now()
	for _, tt := range []struct {
		state interfaces.DataSourceState
		since time.Duration
		want  bool
	}{
		{interfaces.DataSourceStateValid, time.Hour, true},
		{interfaces.DataSourceStateInterrupted, 5 * time.Second, true},
		{interfaces.DataSourceStateInterrupted, maxOutage + time.Second, false},
		{interfaces.DataSourceStateInitializing, time.Second, false},
		{interfaces.DataSourceStateOff, time.Second, false},
	} {
		got := usable(interfaces.DataSourceStatus{State: tt.state, StateSince: now.Add(-tt.since)}, now)
		if got != tt.want {
			t.Errorf("%s for %s: got %v, want %v", tt.state, tt.since, got, tt.want)
		}
	}
}

// Everything the SDK could send about a person is in the context.
func TestContextsCarryOnlyTheKeyAndUsername(t *testing.T) {
	id := uuid.New()
	user, _ := json.Marshal(userContext(id, "terry"))
	if want := `{"kind":"user","key":"` + id.String() + `","name":"terry"}`; string(user) != want {
		t.Errorf("user context = %s, want %s", user, want)
	}
	anon, _ := json.Marshal(anonymousContext())
	if want := `{"kind":"user","key":"anonymous","anonymous":true}`; string(anon) != want {
		t.Errorf("anonymous context = %s, want %s", anon, want)
	}
}
