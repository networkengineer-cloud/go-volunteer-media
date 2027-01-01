package handlers

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"regexp"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/auth"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/email"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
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
		{"too short a password", "/setup", token, "short", invited, http.StatusBadRequest, "at least 8"},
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
			assert.Empty(t, after.SetupToken)
			assert.Empty(t, after.SetupTokenLookup)
			assert.Nil(t, after.SetupTokenExpiry)
			assert.Equal(t, http.StatusBadRequest, post().Code, "the link works only once")
		})
	}
}

// An invitation's email has a link that sets the password of the account it was made for,
// which can't be used until then.
func TestInvitation_LinkSetsPassword(t *testing.T) {
	f := newExposureFixture(t)
	for name, tt := range map[string]struct {
		by     *models.User
		create func(*gorm.DB, *email.Service) gin.HandlerFunc
	}{
		"bysiteadmin":  {f.siteAdmin, AdminCreateUser},
		"bygroupadmin": {f.moderator, GroupAdminCreateUser},
	} {
		t.Run(name, func(t *testing.T) {
			mail := &recordingEmailProvider{}
			body := `{"username":"` + name + `","email":"` + name + `@example.org","send_setup_email":true,"group_ids":[` + itoa(f.group.ID) + `]}`
			f.call(t, tt.by, http.MethodPost, "/users", "/users", bytes.NewBufferString(body), "application/json", tt.create(f.db, email.NewServiceWithProvider(mail, f.db)))

			require.Len(t, mail.sends, 1)
			assert.Equal(t, name+"@example.org", mail.sends[0].to)
			link := regexp.MustCompile(`/setup-password\?token=([0-9A-Za-z%_-]+)`).FindStringSubmatch(mail.sends[0].body)
			require.NotNil(t, link, "the email has the link")

			var user models.User
			require.NoError(t, f.db.Where("username = ?", name).First(&user).Error)
			assert.True(t, user.RequiresPasswordSetup)
			require.NotNil(t, user.SetupTokenExpiry)
			assert.WithinDuration(t, time.Now().Add(SetupTokenExpiry), *user.SetupTokenExpiry, time.Minute)
			assert.NotContains(t, user.SetupToken, link[1], "the token is only stored hashed")

			const chosen = "a new password"
			body = `{"token":"` + link[1] + `","new_password":"` + chosen + `"}`
			f.call(t, &user, http.MethodPost, "/setup", "/setup", bytes.NewBufferString(body), "application/json", SetupPassword(f.db))
			require.NoError(t, f.db.First(&user, user.ID).Error)
			assert.NoError(t, auth.CheckPassword(user.Password, chosen))
		})
	}
}
