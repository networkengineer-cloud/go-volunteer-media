package handlers

import (
	"bytes"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/auth"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/logging"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Each way of changing a password leaves an audit entry, without the password or
// the token.
func TestPasswordChanges_AreAudited(t *testing.T) {
	var log bytes.Buffer
	old := logging.GetDefaultLogger()
	logging.SetDefaultLogger(logging.New(logging.INFO, &log, true))
	defer logging.SetDefaultLogger(old)

	const token, password = "0123456789abcdef0123456789abcdef", "a new password"
	hash, err := auth.HashPassword(token)
	require.NoError(t, err)
	db := SetupTestDB(t)
	admin := CreateTestUser(t, db, "admin", "admin@example.com", "password123", true)
	user := CreateTestUser(t, db, "user", "user@example.com", "password123", false)
	later := time.Now().Add(time.Hour)

	router := gin.New()
	router.POST("/reset", ResetPassword(db))
	router.POST("/setup", SetupPassword(db))
	router.POST("/users/:userId/password", func(c *gin.Context) { c.Set("user_id", admin.ID); c.Set("is_admin", true) }, AdminResetUserPassword(db))

	for _, tt := range []struct {
		path, event string
		set         map[string]any
	}{
		{"/reset", "password_reset_success", map[string]any{"reset_token": hash, "reset_token_lookup": token[:TokenLookupPrefixLength], "reset_token_expiry": later}},
		{"/setup", "password_setup", map[string]any{"setup_token": hash, "setup_token_lookup": token[:TokenLookupPrefixLength], "setup_token_expiry": later, "requires_password_setup": true}},
		{fmt.Sprintf("/users/%d/password", user.ID), "password_changed", nil},
	} {
		log.Reset()
		if tt.set != nil {
			require.NoError(t, db.Model(user).Updates(tt.set).Error)
		}
		for i, body := range []string{`{"token":"` + token + `","new_password":"` + password + `"}`, `{"token":"` + token + `x","new_password":""}`} {
			if i == 1 {
				log.Reset() // a refused attempt is not a change
			}
			w := httptest.NewRecorder()
			req := httptest.NewRequest(http.MethodPost, tt.path, bytes.NewBufferString(body))
			req.Header.Set("Content-Type", "application/json")
			router.ServeHTTP(w, req)
			if i == 1 {
				assert.NotEqual(t, http.StatusOK, w.Code)
				assert.NotContains(t, log.String(), tt.event)
				continue
			}
			require.Equal(t, http.StatusOK, w.Code, w.Body.String())
			assert.Contains(t, log.String(), `"audit_event":"`+tt.event+`"`)
			assert.Regexp(t, fmt.Sprintf(`user_id":"?%d\b`, user.ID), log.String())
			assert.NotContains(t, log.String(), password)
			assert.NotContains(t, log.String(), token)
		}
	}
}
