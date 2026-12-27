package handlers

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// Every response that describes a user carries public_id next to the numeric
// id, whatever the caller's role.
func TestUserResponsesIncludePublicID(t *testing.T) {
	gin.SetMode(gin.TestMode)
	db := SetupTestDB(t)
	require.NoError(t, db.AutoMigrate(&models.UserSkillTag{}))

	siteAdmin := CreateTestUser(t, db, "siteadmin", "sa@example.com", "password123", true)
	groupAdmin := CreateTestUser(t, db, "groupadmin", "ga@example.com", "password123", false)
	member := CreateTestUser(t, db, "member", "m@example.com", "password123", false)
	peer := CreateTestUser(t, db, "peer", "p@example.com", "password123", false)
	group := CreateTestGroup(t, db, "Dogs", "")
	AddUserToGroupWithAdmin(t, db, groupAdmin.ID, group.ID, true)
	AddUserToGroupWithAdmin(t, db, member.ID, group.ID, false)
	AddUserToGroupWithAdmin(t, db, peer.ID, group.ID, false)

	call := func(t *testing.T, handler func(*gorm.DB) gin.HandlerFunc, caller *models.User, method, id, body string, out any) {
		t.Helper()
		w := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(w)
		c.Set("user_id", caller.ID)
		c.Set("is_admin", caller.IsAdmin)
		c.Params = gin.Params{{Key: "id", Value: id}}
		c.Request = httptest.NewRequest(method, "/", strings.NewReader(body))
		c.Request.Header.Set("Content-Type", "application/json")
		handler(db)(c)
		require.Equal(t, http.StatusOK, w.Code, w.Body.String())
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), out))
	}
	type userBody struct {
		ID       uint   `json:"id"`
		PublicID string `json:"public_id"`
	}
	assertMember := func(t *testing.T, got userBody) {
		t.Helper()
		assert.Equal(t, userBody{ID: member.ID, PublicID: member.PublicID.String()}, got)
	}

	t.Run("GET /me", func(t *testing.T) {
		var got userBody
		getCurrentUser := func(db *gorm.DB) gin.HandlerFunc { return GetCurrentUser(db, noFlags) }
		call(t, getCurrentUser, member, http.MethodGet, "", "", &got)
		assertMember(t, got)
	})
	t.Run("PUT /me/profile", func(t *testing.T) {
		var got userBody
		call(t, UpdateCurrentUserProfile, member, http.MethodPut, "", `{"first_name":"Mia","last_name":"Example","email":"m@example.com"}`, &got)
		assertMember(t, got)
	})
	for name, caller := range map[string]*models.User{"own": member, "peer": peer, "group admin": groupAdmin, "site admin": siteAdmin} {
		t.Run("profile as "+name, func(t *testing.T) {
			var got userBody
			call(t, GetUserProfile, caller, http.MethodGet, itoa(member.ID), "", &got)
			assertMember(t, got)
		})
	}
	t.Run("group members", func(t *testing.T) {
		var got []struct {
			UserID   uint   `json:"user_id"`
			PublicID string `json:"public_id"`
		}
		call(t, GetGroupMembers, peer, http.MethodGet, itoa(group.ID), "", &got)
		ids := map[uint]string{}
		for _, m := range got {
			ids[m.UserID] = m.PublicID
		}
		assert.Equal(t, map[uint]string{
			groupAdmin.ID: groupAdmin.PublicID.String(),
			member.ID:     member.PublicID.String(),
			peer.ID:       peer.PublicID.String(),
		}, ids)
	})
}
