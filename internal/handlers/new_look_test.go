package handlers

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	ld "github.com/launchdarkly/go-server-sdk/v7"
	"github.com/launchdarkly/go-server-sdk/v7/interfaces"
	"github.com/launchdarkly/go-server-sdk/v7/ldcomponents"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/featureflag"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// noFlags is what main() has without a LaunchDarkly SDK key.
var noFlags = (*featureflag.Client)(nil)

// targeted serves true for one flag and one user, by public ID.
type targeted struct {
	flag     string
	publicID uuid.UUID
}

func (f targeted) EnabledFor(flag string, publicID *uuid.UUID) bool {
	return flag == f.flag && publicID != nil && *publicID == f.publicID
}

func TestGetCurrentUserNewLookAvailable(t *testing.T) {
	gin.SetMode(gin.TestMode)
	db := SetupTestDB(t)
	user := CreateTestUser(t, db, "member", "m@example.com", "password123", false)
	other := CreateTestUser(t, db, "other", "o@example.com", "password123", true)

	// A real client that can't reach LaunchDarkly.
	const nowhere = "http://127.0.0.1:1"
	unreachable, err := featureflag.New("test-key", ld.Config{
		ServiceEndpoints: interfaces.ServiceEndpoints{Streaming: nowhere, Polling: nowhere, Events: nowhere},
		Events:           ldcomponents.NoEvents(),
		Logging:          ldcomponents.NoLogging(),
	})
	require.NoError(t, err)
	t.Cleanup(unreachable.Close)

	for name, tt := range map[string]struct {
		flags UserFlags
		want  bool
	}{
		"targeted user":            {targeted{"new-look-toggle", *user.PublicID}, true},
		"someone else is targeted": {targeted{"new-look-toggle", *other.PublicID}, false},
		"only in the MCP pilot":    {targeted{featureflag.MCPPilot, *user.PublicID}, false},
		"no SDK key":               {noFlags, false},
		"LaunchDarkly unreachable": {unreachable, false},
	} {
		t.Run(name, func(t *testing.T) {
			w := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(w)
			c.Request = httptest.NewRequest(http.MethodGet, "/api/me", nil)
			c.Set("user_id", user.ID)
			GetCurrentUser(db, tt.flags)(c)

			require.Equal(t, http.StatusOK, w.Code, w.Body.String())
			var got map[string]any
			require.NoError(t, json.Unmarshal(w.Body.Bytes(), &got))
			assert.Equal(t, tt.want, got["new_look_available"])
			assert.Equal(t, "member", got["username"])
		})
	}
}
