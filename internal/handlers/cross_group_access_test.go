package handlers

import (
	"encoding/csv"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/groupme"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// crossGroupFixture is two groups, each with an animal and a comment tag used
// on it: dogs, with a member and an admin, and cats, with one member.
type crossGroupFixture struct {
	db                                       *gorm.DB
	dogMember, dogAdmin, catMember, siteUser *models.User
	dogs, cats                               *models.Group
	dogTag, catTag                           *models.CommentTag
	rex, tom                                 *models.Animal
}

func newCrossGroupFixture(t *testing.T) *crossGroupFixture {
	t.Helper()
	gin.SetMode(gin.TestMode)
	db := SetupTestDB(t)
	require.NoError(t, db.AutoMigrate(&models.UserSkillTag{}))
	f := &crossGroupFixture{db: db,
		dogMember: CreateTestUser(t, db, "dogmember", "dm@example.org", "x", false),
		dogAdmin:  CreateTestUser(t, db, "dogadmin", "da@example.org", "x", false),
		catMember: CreateTestUser(t, db, "catmember", "cm@example.org", "x", false),
		siteUser:  CreateTestUser(t, db, "siteadmin", "sa@example.org", "x", true),
		dogs:      CreateTestGroup(t, db, "Dogs", ""),
		cats:      CreateTestGroup(t, db, "Cats", ""),
	}
	AddUserToGroupWithAdmin(t, db, f.dogMember.ID, f.dogs.ID, false)
	AddUserToGroupWithAdmin(t, db, f.dogAdmin.ID, f.dogs.ID, true)
	AddUserToGroupWithAdmin(t, db, f.catMember.ID, f.cats.ID, false)
	f.rex = CreateTestAnimal(t, db, f.dogs.ID, "Rex", "Dog")
	f.tom = CreateTestAnimal(t, db, f.cats.ID, "Tom", "Cat")
	f.dogTag = &models.CommentTag{GroupID: f.dogs.ID, Name: "walk", Color: "#111111"}
	f.catTag = &models.CommentTag{GroupID: f.cats.ID, Name: "cat-secret", Color: "#222222"}
	for _, v := range []any{f.dogTag, f.catTag} {
		require.NoError(t, db.Create(v).Error)
	}
	for _, c := range []models.AnimalComment{
		{AnimalID: f.rex.ID, UserID: f.dogMember.ID, Content: "a", Tags: []models.CommentTag{*f.dogTag}},
		{AnimalID: f.tom.ID, UserID: f.catMember.ID, Content: "b", Tags: []models.CommentTag{*f.catTag}},
	} {
		require.NoError(t, db.Create(&c).Error)
	}
	return f
}

// call runs handler as caller. params are path parameter names and values.
func (f *crossGroupFixture) call(caller *models.User, handler gin.HandlerFunc, target, body string, params ...any) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodPost, target, strings.NewReader(body))
	for i := 0; i+1 < len(params); i += 2 {
		c.Params = append(c.Params, gin.Param{Key: params[i].(string), Value: fmt.Sprint(params[i+1])})
	}
	c.Set("user_id", caller.ID)
	c.Set("is_admin", caller.IsAdmin)
	handler(c)
	return w
}

func TestProtocolDocument_NeedsGroupAdmin(t *testing.T) {
	f := newCrossGroupFixture(t)
	for name, handler := range map[string]gin.HandlerFunc{
		"upload": UploadAnimalProtocolDocument(f.db, nil),
		"delete": DeleteAnimalProtocolDocument(f.db, nil),
	} {
		for _, caller := range []*models.User{f.catMember, f.dogMember} {
			w := f.call(caller, handler, "/", "", "id", f.dogs.ID, "animalId", f.rex.ID)
			assert.Equal(t, http.StatusForbidden, w.Code, "%s by %s", name, caller.Username)
		}
		for _, caller := range []*models.User{f.dogAdmin, f.siteUser} {
			w := f.call(caller, handler, "/", "", "id", f.dogs.ID, "animalId", f.rex.ID)
			assert.NotEqual(t, http.StatusForbidden, w.Code, "%s by %s", name, caller.Username)
		}
	}
}

func TestCommentTagStatistics_OnlyCallersGroups(t *testing.T) {
	f := newCrossGroupFixture(t)
	names := func(caller *models.User, query string) (int, []string, int64) {
		w := f.call(caller, GetCommentTagStatistics(f.db), "/"+query, "")
		var resp struct {
			Data  []CommentTagStatistics
			Total int64
		}
		_ = json.Unmarshal(w.Body.Bytes(), &resp)
		animals := []string{}
		for _, s := range resp.Data {
			if s.MostTaggedAnimalName != nil {
				animals = append(animals, *s.MostTaggedAnimalName)
			}
		}
		return w.Code, animals, resp.Total
	}
	dogs, cats := fmt.Sprintf("?group_id=%d", f.dogs.ID), fmt.Sprintf("?group_id=%d", f.cats.ID)
	outsider := CreateTestUser(t, f.db, "outsider", "out@example.org", "x", false)
	for _, tt := range []struct {
		caller *models.User
		query  string
		code   int
		want   []string
	}{
		{f.dogMember, "", 200, []string{"Rex"}},
		{f.dogMember, dogs, 200, []string{"Rex"}},
		{f.dogMember, cats, 403, []string{}},
		{f.siteUser, "", 200, []string{"Rex", "Tom"}},
		{f.siteUser, cats, 200, []string{"Tom"}},
		{outsider, "", 200, []string{}},
	} {
		code, animals, total := names(tt.caller, tt.query)
		assert.Equal(t, tt.code, code, "%s %q", tt.caller.Username, tt.query)
		assert.Equal(t, tt.want, animals, "%s %q", tt.caller.Username, tt.query)
		assert.EqualValues(t, len(tt.want), total, "%s %q", tt.caller.Username, tt.query)
	}
}

func TestComment_IgnoresOtherGroupsTags(t *testing.T) {
	f := newCrossGroupFixture(t)
	body := fmt.Sprintf(`{"content":"Good walk","tag_ids":[%d,%d]}`, f.dogTag.ID, f.catTag.ID)
	check := func(w *httptest.ResponseRecorder, code int) uint {
		require.Equal(t, code, w.Code, w.Body)
		assert.Contains(t, w.Body.String(), "walk")
		assert.NotContains(t, w.Body.String(), "cat-secret")
		var comment models.AnimalComment
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &comment))
		return comment.ID
	}
	id := check(f.call(f.dogMember, CreateAnimalComment(f.db, nil), "/", body, "id", f.dogs.ID, "animalId", f.rex.ID), http.StatusCreated)
	require.NoError(t, f.db.AutoMigrate(&models.CommentHistory{}))
	check(f.call(f.dogMember, UpdateAnimalComment(f.db, nil), "/", body, "id", f.dogs.ID, "animalId", f.rex.ID, "commentId", id), http.StatusOK)
}

func TestGroupAnnouncement_OnlyForThatGroup(t *testing.T) {
	f := newCrossGroupFixture(t)
	w := f.call(f.siteUser, CreateAnnouncement(f.db, nil, nil), "/", `{"title":"For everyone","content":"Closed on Friday"}`)
	require.Equal(t, http.StatusCreated, w.Code, w.Body)
	w = f.call(f.dogAdmin, CreateGroupAnnouncement(f.db, nil, nil), "/", `{"title":"Dogs only","content":"Kennel cough about"}`, "id", f.dogs.ID)
	require.Equal(t, http.StatusCreated, w.Code, w.Body)

	outsider := CreateTestUser(t, f.db, "outsider", "out@example.org", "x", false)
	for caller, want := range map[*models.User][]string{
		f.dogMember: {"Dogs only", "For everyone"},
		f.siteUser:  {"Dogs only", "For everyone"},
		f.catMember: {"For everyone"},
		outsider:    {"For everyone"},
	} {
		var got []models.Announcement
		require.NoError(t, json.Unmarshal(f.call(caller, GetAnnouncements(f.db), "/", "").Body.Bytes(), &got))
		titles := []string{}
		for _, a := range got {
			titles = append(titles, a.Title)
		}
		assert.ElementsMatch(t, want, titles, caller.Username)
	}
}

func TestCreateUpdate_GroupMeNeedsGroupAdmin(t *testing.T) {
	f := newCrossGroupFixture(t)
	require.NoError(t, f.db.Model(f.dogs).Updates(map[string]any{"groupme_enabled": true, "groupme_bot_id": "bot"}).Error)
	for caller, want := range map[*models.User]bool{f.dogMember: false, f.dogAdmin: true} {
		// A nil GroupMe service: nothing is sent, but what would be is recorded.
		w := f.call(caller, CreateUpdate(f.db, nil, (*groupme.Service)(nil), nil), "/", `{"title":"Hello","content":"Hello everyone","send_groupme":true}`, "id", f.dogs.ID)
		require.Equal(t, http.StatusCreated, w.Code, w.Body)
		var update models.Update
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &update))
		assert.Equal(t, want, update.SendGroupMe, caller.Username)
	}
}

func TestUserProfile_NeedsSharedGroup(t *testing.T) {
	f := newCrossGroupFixture(t)
	// dogMember is also in a group of their own that nobody else may learn of.
	other := CreateTestGroup(t, f.db, "Other", "")
	AddUserToGroupWithAdmin(t, f.db, f.dogMember.ID, other.ID, false)
	secondDog := CreateTestUser(t, f.db, "seconddog", "sd@example.org", "x", false)
	AddUserToGroupWithAdmin(t, f.db, secondDog.ID, f.dogs.ID, false)

	for caller, want := range map[*models.User]int{
		f.catMember: 403, secondDog: 200, f.dogAdmin: 200, f.siteUser: 200, f.dogMember: 200,
	} {
		w := f.call(caller, GetUserProfile(f.db), "/", "", "id", f.dogMember.ID)
		assert.Equal(t, want, w.Code, caller.Username)
		if want == 403 {
			assert.NotContains(t, w.Body.String(), "example.org")
		}
		if caller == secondDog {
			assert.Contains(t, w.Body.String(), "Dogs")
			assert.NotContains(t, w.Body.String(), "Other")
		}
	}

	// An out-of-date admin claim is not enough.
	demoted := *f.catMember
	demoted.IsAdmin = true
	assert.Equal(t, http.StatusForbidden, f.call(&demoted, GetUserProfile(f.db), "/", "", "id", f.dogMember.ID).Code)
}

func TestCSVExport_TextIsNotAFormula(t *testing.T) {
	f := newCrossGroupFixture(t)
	const formula = `=HYPERLINK("https://example.com","Open")`
	require.NoError(t, f.db.Create(&models.AnimalComment{AnimalID: f.rex.ID, UserID: f.dogMember.ID, Content: formula}).Error)
	require.NoError(t, f.db.Model(f.rex).Updates(map[string]any{"description": "- shy\n- friendly", "trainer_notes": "'quoted' text"}).Error)

	for name, handler := range map[string]gin.HandlerFunc{
		"comments": ExportAnimalCommentsCSV(f.db), "animals": ExportAnimalsCSV(f.db),
	} {
		rows, err := csv.NewReader(f.call(f.siteUser, handler, "/", "").Body).ReadAll()
		require.NoError(t, err, name)
		require.Greater(t, len(rows), 1, name)
		for _, row := range rows {
			for _, cell := range row {
				assert.False(t, startsFormula(cell), "%s export has the cell %q", name, cell)
			}
		}
	}
	for _, text := range []string{formula, "- shy\n- friendly", "'quoted' text", "plain", ""} {
		assert.Equal(t, text, parseCSVText(csvText(text)))
	}
}
