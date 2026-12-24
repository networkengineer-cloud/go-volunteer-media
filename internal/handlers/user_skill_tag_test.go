package handlers

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestAssignUserSkillTags(t *testing.T) {
	db := SetupTestDB(t)
	require.NoError(t, db.AutoMigrate(&models.UserSkillTag{}))

	admin := CreateTestUser(t, db, "groupadmin", "ga@example.com", "password123", false)
	member := CreateTestUser(t, db, "member", "m@example.com", "password123", false)
	outsider := CreateTestUser(t, db, "outsider", "o@example.com", "password123", false)
	dogs := CreateTestGroup(t, db, "Dogs", "")
	cats := CreateTestGroup(t, db, "Cats", "")
	AddUserToGroupWithAdmin(t, db, admin.ID, dogs.ID, true)
	AddUserToGroupWithAdmin(t, db, member.ID, dogs.ID, false)
	AddUserToGroupWithAdmin(t, db, member.ID, cats.ID, false)
	AddUserToGroupWithAdmin(t, db, outsider.ID, cats.ID, false)

	leash := models.UserSkillTag{GroupID: dogs.ID, Name: "Leash trained"}
	agility := models.UserSkillTag{GroupID: dogs.ID, Name: "Agility"}
	litter := models.UserSkillTag{GroupID: cats.ID, Name: "Litter duty"}
	for _, tag := range []*models.UserSkillTag{&leash, &agility, &litter} {
		require.NoError(t, db.Create(tag).Error)
	}
	require.NoError(t, db.Model(member).Association("SkillTags").Append(&litter))

	// The steps share the member's tags and run in order.
	steps := []struct {
		name     string
		caller   uint
		target   uint
		tagIDs   string
		status   int
		wantTags []string // the member's tags afterwards, in every group
	}{
		{"a member can't assign tags", member.ID, member.ID, fmt.Sprintf("[%d]", leash.ID), http.StatusForbidden, []string{"Litter duty"}},
		{"assign to a member", admin.ID, member.ID, fmt.Sprintf("[%d,%d]", leash.ID, leash.ID), http.StatusOK, []string{"Leash trained", "Litter duty"}},
		{"replace", admin.ID, member.ID, fmt.Sprintf("[%d]", agility.ID), http.StatusOK, []string{"Agility", "Litter duty"}},
		{"a tag from another group", admin.ID, member.ID, fmt.Sprintf("[%d]", litter.ID), http.StatusBadRequest, []string{"Agility", "Litter duty"}},
		{"someone outside the group", admin.ID, outsider.ID, fmt.Sprintf("[%d]", leash.ID), http.StatusNotFound, []string{"Agility", "Litter duty"}},
		{"clear", admin.ID, member.ID, "[]", http.StatusOK, []string{"Litter duty"}},
	}
	for _, step := range steps {
		t.Run(step.name, func(t *testing.T) {
			gin.SetMode(gin.TestMode)
			w := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(w)
			c.Set("user_id", step.caller)
			c.Set("is_admin", false)
			c.Params = gin.Params{{Key: "id", Value: itoa(dogs.ID)}, {Key: "userId", Value: itoa(step.target)}}
			c.Request = httptest.NewRequest(http.MethodPut, "/", strings.NewReader(`{"tag_ids":`+step.tagIDs+`}`))
			c.Request.Header.Set("Content-Type", "application/json")
			AssignUserSkillTags(db)(c)

			assert.Equal(t, step.status, w.Code, w.Body.String())
			var tags []models.UserSkillTag
			require.NoError(t, db.Model(member).Order("name").Association("SkillTags").Find(&tags))
			names := make([]string, 0, len(tags))
			for _, tag := range tags {
				names = append(names, tag.Name)
			}
			assert.Equal(t, step.wantTags, names)
		})
	}
	assert.Zero(t, db.Model(outsider).Association("SkillTags").Count())
}
