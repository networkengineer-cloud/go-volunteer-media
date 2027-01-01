package handlers

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/auth"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// The link in an invitation sets a password once, in time, and only for an account that has
// none. It can't be used to reset a password, nor the other way around.
func TestSetupPassword(t *testing.T) {
	const token, chosen = "0123456789abcdef0123456789abcdef", "a new password"
	hash, err := auth.HashPassword(token)
	require.NoError(t, err)
	lookup := token[:TokenLookupPrefixLength]
	later, before := time.Now().Add(time.Hour), time.Now().Add(-time.Minute)
	invited := map[string]any{"setup_token": hash, "setup_token_lookup": lookup, "setup_token_expiry": later, "requires_password_setup": true}
	with := func(key string, value any) map[string]any {
		changed := map[string]any{key: value}
		for k, v := range invited {
			if k != key {
				changed[k] = v
			}
		}
		return changed
	}

	for _, tt := range []struct {
		name, path, token, password string
		user                        map[string]any
		want                        int
		message                     string
	}{
		{"the link works", "/setup", token, chosen, invited, http.StatusOK, ""},
		{"expired", "/setup", token, chosen, with("setup_token_expiry", before), http.StatusBadRequest, "expired"},
		{"no expiry", "/setup", token, chosen, with("setup_token_expiry", nil), http.StatusBadRequest, "expired"},
		{"already set up", "/setup", token, chosen, with("requires_password_setup", false), http.StatusBadRequest, "already been set up"},
		{"another token that starts the same", "/setup", lookup + "ffffffffffffffff", chosen, invited, http.StatusBadRequest, "Invalid or expired setup token"},
		{"too short a token", "/setup", "0123", chosen, invited, http.StatusBadRequest, "Invalid or expired setup token"},
		{"too short a password", "/setup", token, "short", invited, http.StatusBadRequest, ""},
		{"an invitation is not a reset", "/reset", token, chosen, invited, http.StatusBadRequest, "Invalid or expired reset token"},
		{"a reset is not an invitation", "/setup", token, chosen,
			map[string]any{"reset_token": hash, "reset_token_lookup": lookup, "reset_token_expiry": later, "requires_password_setup": true},
			http.StatusBadRequest, "Invalid or expired setup token"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			db := SetupTestDB(t)
			user := CreateTestUser(t, db, "user", "user@example.com", "password123", false)
			require.NoError(t, db.Model(user).Updates(tt.user).Error)
			router := gin.New()
			router.POST("/setup", SetupPassword(db))
			router.POST("/reset", ResetPassword(db))
			post := func() *httptest.ResponseRecorder {
				body, err := json.Marshal(map[string]string{"token": tt.token, "new_password": tt.password})
				require.NoError(t, err)
				req := httptest.NewRequest(http.MethodPost, tt.path, bytes.NewReader(body))
				req.Header.Set("Content-Type", "application/json")
				w := httptest.NewRecorder()
				router.ServeHTTP(w, req)
				return w
			}

			w := post()
			require.Equal(t, tt.want, w.Code, w.Body.String())
			assert.Contains(t, w.Body.String(), tt.message)
			var after models.User
			require.NoError(t, db.First(&after, user.ID).Error)
			if tt.want != http.StatusOK {
				assert.NoError(t, auth.CheckPassword(after.Password, "password123"), "the password must not change")
				return
			}
			assert.NoError(t, auth.CheckPassword(after.Password, chosen))
			assert.False(t, after.RequiresPasswordSetup)
			assert.Equal(t, http.StatusBadRequest, post().Code, "the link works only once")
		})
	}
}
