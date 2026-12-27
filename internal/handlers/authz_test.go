package handlers

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
)

// Regression tests for handler authorization that moved onto the central
// policy in internal/authz. Per-role policy coverage lives in
// internal/authz/authz_test.go; these check the handler wiring.

func TestBulkUpdateAnimals_GroupAdminCannotMoveAnimalsIntoForeignGroup(t *testing.T) {
	db := SetupTestDB(t)
	admin := CreateTestUser(t, db, "groupadmin", "ga@example.com", "password123", false)
	own := CreateTestGroup(t, db, "Dogs", "")
	foreign := CreateTestGroup(t, db, "Cats", "")
	AddUserToGroupWithAdmin(t, db, admin.ID, own.ID, true)
	animal := CreateTestAnimal(t, db, own.ID, "Rex", "Dog")

	send := func(groupID uint) *httptest.ResponseRecorder {
		gin.SetMode(gin.TestMode)
		w := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(w)
		c.Set("user_id", admin.ID)
		c.Set("is_admin", false)
		body := fmt.Sprintf(`{"animal_ids":[%d],"group_id":%d}`, animal.ID, groupID)
		c.Request = httptest.NewRequest(http.MethodPost, "/api/bulk-animals/bulk-update", bytes.NewBufferString(body))
		c.Request.Header.Set("Content-Type", "application/json")
		BulkUpdateAnimals(db)(c)
		return w
	}

	if w := send(foreign.ID); w.Code != http.StatusForbidden {
		t.Fatalf("moving into a group the caller does not administer: expected 403, got %d: %s", w.Code, w.Body.String())
	}
	var reloaded models.Animal
	db.First(&reloaded, animal.ID)
	if reloaded.GroupID != own.ID {
		t.Fatalf("animal moved to group %d despite the 403", reloaded.GroupID)
	}

	if w := send(own.ID); w.Code != http.StatusOK {
		t.Fatalf("moving within the caller's own group: expected 200, got %d: %s", w.Code, w.Body.String())
	}
}

func TestGroupAdminDeleteUser_GroupAdminDeletesMemberOfTheirGroup(t *testing.T) {
	db := SetupTestDB(t)
	admin := CreateTestUser(t, db, "groupadmin", "ga@example.com", "password123", false)
	member := CreateTestUser(t, db, "member", "m@example.com", "password123", false)
	outsider := CreateTestUser(t, db, "outsider", "o@example.com", "password123", false)
	siteAdmin := CreateTestUser(t, db, "siteadmin", "sa@example.com", "password123", true)
	dogs := CreateTestGroup(t, db, "Dogs", "")
	cats := CreateTestGroup(t, db, "Cats", "")
	AddUserToGroupWithAdmin(t, db, admin.ID, dogs.ID, true)
	AddUserToGroupWithAdmin(t, db, member.ID, dogs.ID, false)
	AddUserToGroupWithAdmin(t, db, outsider.ID, cats.ID, false)
	AddUserToGroupWithAdmin(t, db, siteAdmin.ID, dogs.ID, false)

	del := func(target uint) *httptest.ResponseRecorder {
		gin.SetMode(gin.TestMode)
		w := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(w)
		c.Set("user_id", admin.ID)
		c.Set("is_admin", false)
		c.Params = gin.Params{{Key: "userId", Value: itoa(target)}}
		c.Request = httptest.NewRequest(http.MethodDelete, "/api/users/"+itoa(target), nil)
		GroupAdminDeleteUser(db)(c)
		return w
	}

	for name, tc := range map[string]struct {
		target uint
		want   int
	}{
		"member of another group": {outsider.ID, http.StatusForbidden},
		"site admin in own group": {siteAdmin.ID, http.StatusForbidden},
		"member of own group":     {member.ID, http.StatusOK},
	} {
		t.Run(name, func(t *testing.T) {
			if w := del(tc.target); w.Code != tc.want {
				t.Fatalf("expected %d, got %d: %s", tc.want, w.Code, w.Body.String())
			}
		})
	}
}

// TestAdminResetUserPassword_GroupAdminCannotEscalateViaSharedGroup guards
// against the lateral privilege escalation fixed alongside
// authz.DenyTargetAdminsOtherGroup: a group admin of group A resetting the
// password of a user who happens to also be in group A but is a group admin
// of group C must not succeed, even though the two callers share group A -
// that reset would otherwise hand the caller a path to admin rights in
// group C.
func TestAdminResetUserPassword_GroupAdminCannotEscalateViaSharedGroup(t *testing.T) {
	db := SetupTestDB(t)
	admin := CreateTestUser(t, db, "groupadmin", "ga@example.com", "password123", false)
	target := CreateTestUser(t, db, "adminofc", "aoc@example.com", "password123", false)
	member := CreateTestUser(t, db, "member", "m@example.com", "password123", false)
	groupA := CreateTestGroup(t, db, "Dogs", "")
	groupC := CreateTestGroup(t, db, "ModSquad", "")
	AddUserToGroupWithAdmin(t, db, admin.ID, groupA.ID, true)
	// target shares group A with admin (as a plain member there) but
	// administers group C, which admin does not administer.
	AddUserToGroupWithAdmin(t, db, target.ID, groupA.ID, false)
	AddUserToGroupWithAdmin(t, db, target.ID, groupC.ID, true)
	// Sanity check: a plain member of only the shared group is still
	// manageable.
	AddUserToGroupWithAdmin(t, db, member.ID, groupA.ID, false)

	reset := func(userID uint) *httptest.ResponseRecorder {
		gin.SetMode(gin.TestMode)
		w := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(w)
		c.Set("user_id", admin.ID)
		c.Set("is_admin", false)
		c.Params = gin.Params{{Key: "userId", Value: itoa(userID)}}
		body := `{"new_password":"newpassword123"}`
		c.Request = httptest.NewRequest(http.MethodPost, "/api/users/"+itoa(userID)+"/reset-password", bytes.NewBufferString(body))
		c.Request.Header.Set("Content-Type", "application/json")
		AdminResetUserPassword(db)(c)
		return w
	}

	if w := reset(target.ID); w.Code != http.StatusForbidden {
		t.Fatalf("resetting a target who admins a group the caller doesn't: expected 403, got %d: %s", w.Code, w.Body.String())
	}
	var resp map[string]string
	if err := json.Unmarshal(reset(target.ID).Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if resp["error"] != "Group admins cannot manage an admin of a group they don't administer" {
		t.Fatalf("unexpected error message: %q", resp["error"])
	}

	if w := reset(member.ID); w.Code != http.StatusOK {
		t.Fatalf("resetting a plain member of a shared group: expected 200, got %d: %s", w.Code, w.Body.String())
	}
}

// TestGroupAdminCannotControlMemberOfForeignGroup: an account opens every
// group its owner is in, so an admin of only one of those groups must not be
// able to set its password, change how it signs in, or delete it. Actions that
// don't hand over the account stay available to them.
func TestGroupAdminCannotControlMemberOfForeignGroup(t *testing.T) {
	db := SetupTestDB(t)
	admin := CreateTestUser(t, db, "groupadmin", "ga@example.com", "password123", false)
	adminOfBoth := CreateTestUser(t, db, "adminofboth", "aob@example.com", "password123", false)
	target := CreateTestUser(t, db, "volunteer", "v@example.com", "password123", false)
	dogs := CreateTestGroup(t, db, "Dogs", "")
	cats := CreateTestGroup(t, db, "Cats", "")
	AddUserToGroupWithAdmin(t, db, admin.ID, dogs.ID, true)
	AddUserToGroupWithAdmin(t, db, adminOfBoth.ID, dogs.ID, true)
	AddUserToGroupWithAdmin(t, db, adminOfBoth.ID, cats.ID, true)
	AddUserToGroupWithAdmin(t, db, target.ID, dogs.ID, false)
	AddUserToGroupWithAdmin(t, db, target.ID, cats.ID, false)

	reload := func() models.User {
		var u models.User
		if err := db.Unscoped().First(&u, target.ID).Error; err != nil {
			t.Fatal(err)
		}
		return u
	}
	before := reload()

	reset, update, remove, unlock := AdminResetUserPassword(db), GroupAdminUpdateUser(db), GroupAdminDeleteUser(db), UnlockUserAccount(db)
	for _, tc := range []struct {
		name    string
		caller  uint
		handler gin.HandlerFunc
		body    string
		want    int
	}{
		{"reset password", admin.ID, reset, `{"new_password":"newpassword123"}`, http.StatusForbidden},
		{"change email", admin.ID, update, `{"email":"new@example.com"}`, http.StatusForbidden},
		{"change username", admin.ID, update, `{"email":"v@example.com","username":"renamed"}`, http.StatusForbidden},
		{"delete", admin.ID, remove, ``, http.StatusForbidden},
		{"change name only", admin.ID, update, `{"email":"v@example.com","username":"Volunteer","first_name":"Val"}`, http.StatusOK},
		{"unlock", admin.ID, unlock, ``, http.StatusOK},
		{"admin of both groups changes email", adminOfBoth.ID, update, `{"email":"new@example.com"}`, http.StatusOK},
		{"admin of both groups resets password", adminOfBoth.ID, reset, `{"new_password":"newpassword123"}`, http.StatusOK},
		{"admin of both groups deletes", adminOfBoth.ID, remove, ``, http.StatusOK},
	} {
		t.Run(tc.name, func(t *testing.T) {
			gin.SetMode(gin.TestMode)
			w := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(w)
			c.Set("user_id", tc.caller)
			c.Set("is_admin", false)
			c.Params = gin.Params{{Key: "userId", Value: itoa(target.ID)}}
			c.Request = httptest.NewRequest(http.MethodPost, "/", bytes.NewBufferString(tc.body))
			c.Request.Header.Set("Content-Type", "application/json")
			tc.handler(c)

			if w.Code != tc.want {
				t.Fatalf("expected %d, got %d: %s", tc.want, w.Code, w.Body.String())
			}
			if tc.want == http.StatusForbidden {
				after := reload()
				if after.Password != before.Password || after.Email != before.Email || after.Username != before.Username || after.DeletedAt.Valid {
					t.Fatal("account changed despite the 403")
				}
			}
		})
	}
}

func TestOnlySiteAdminsChangeTheirOwnUsername(t *testing.T) {
	gin.SetMode(gin.TestMode)
	db := SetupTestDB(t)
	dogs := CreateTestGroup(t, db, "Dogs", "")
	member := CreateTestUser(t, db, "member", "m@example.com", "password123", false)
	groupAdmin := CreateTestUser(t, db, "groupadmin", "ga@example.com", "password123", false)
	siteAdmin := CreateTestUser(t, db, "siteadmin", "sa@example.com", "password123", true)
	AddUserToGroupWithAdmin(t, db, member.ID, dogs.ID, false)
	AddUserToGroupWithAdmin(t, db, groupAdmin.ID, dogs.ID, true)

	own, update := UpdateCurrentUserProfile(db), GroupAdminUpdateUser(db)
	for _, tc := range []struct {
		name     string
		caller   *models.User
		claims   bool // to be a site admin
		target   *models.User
		handler  gin.HandlerFunc
		username string
		want     int
		wantName string
	}{
		{"member, own profile", member, false, member, own, "renamed", http.StatusForbidden, "member"},
		{"member, a taken name isn't given away", member, false, member, own, "siteadmin", http.StatusForbidden, "member"},
		{"group admin, own profile", groupAdmin, false, groupAdmin, own, "renamed", http.StatusForbidden, "groupadmin"},
		{"group admin, own account as a team member", groupAdmin, false, groupAdmin, update, "renamed", http.StatusForbidden, "groupadmin"},
		{"demoted site admin", member, true, member, own, "renamed", http.StatusForbidden, "member"},
		{"the same name with spaces", member, false, member, own, " member ", http.StatusBadRequest, "member"},
		{"the same name in another case", member, false, member, own, "Member", http.StatusOK, "member"},
		{"no name", member, false, member, own, "", http.StatusOK, "member"},
		{"group admin, the same name as a team member", groupAdmin, false, groupAdmin, update, "groupadmin", http.StatusOK, "groupadmin"},
		{"group admin, someone else", groupAdmin, false, member, update, "renamed", http.StatusOK, "renamed"},
		{"site admin, own profile", siteAdmin, true, siteAdmin, own, "Boss", http.StatusOK, "boss"},
		{"site admin, own account on the Users page", siteAdmin, true, siteAdmin, update, "bigboss", http.StatusOK, "bigboss"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			body, err := json.Marshal(map[string]string{"email": tc.target.Email, "username": tc.username, "first_name": "New"})
			if err != nil {
				t.Fatal(err)
			}
			w := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(w)
			c.Set("user_id", tc.caller.ID)
			c.Set("is_admin", tc.claims)
			c.Params = gin.Params{{Key: "userId", Value: itoa(tc.target.ID)}}
			c.Request = httptest.NewRequest(http.MethodPut, "/", bytes.NewReader(body))
			c.Request.Header.Set("Content-Type", "application/json")
			before := models.User{}
			if err := db.First(&before, tc.target.ID).Error; err != nil {
				t.Fatal(err)
			}
			tc.handler(c)

			if w.Code != tc.want {
				t.Fatalf("expected %d, got %d: %s", tc.want, w.Code, w.Body.String())
			}
			after := models.User{}
			if err := db.First(&after, tc.target.ID).Error; err != nil {
				t.Fatal(err)
			}
			if after.Username != tc.wantName {
				t.Errorf("username is %q, want %q", after.Username, tc.wantName)
			}
			if tc.want == http.StatusForbidden && after.FirstName != before.FirstName {
				t.Error("the rest was saved despite the 403")
			}
		})
	}
}

func TestDeleteAnimalImage_GroupAdminCannotDeleteOthersImage(t *testing.T) {
	// ModerateMedia is site-admin only (unchanged from before the central
	// policy): group admins moderate comments, not photos.
	db := SetupTestDB(t)
	if err := db.AutoMigrate(&models.AnimalImage{}); err != nil {
		t.Fatal(err)
	}
	admin := CreateTestUser(t, db, "groupadmin", "ga@example.com", "password123", false)
	uploader := CreateTestUser(t, db, "uploader", "u@example.com", "password123", false)
	group := CreateTestGroup(t, db, "Dogs", "")
	AddUserToGroupWithAdmin(t, db, admin.ID, group.ID, true)
	AddUserToGroupWithAdmin(t, db, uploader.ID, group.ID, false)
	animal := CreateTestAnimal(t, db, group.ID, "Rex", "Dog")
	img := models.AnimalImage{AnimalID: &animal.ID, UserID: uploader.ID, ImageURL: "/api/images/x"}
	if err := db.Create(&img).Error; err != nil {
		t.Fatal(err)
	}

	gin.SetMode(gin.TestMode)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Set("user_id", admin.ID)
	c.Set("is_admin", false)
	c.Params = gin.Params{
		{Key: "id", Value: itoa(group.ID)},
		{Key: "animalId", Value: itoa(animal.ID)},
		{Key: "imageId", Value: itoa(img.ID)},
	}
	c.Request = httptest.NewRequest(http.MethodDelete, "/", nil)
	DeleteAnimalImage(db, &mockStorageProvider{ProviderName: "postgres"})(c)

	if w.Code != http.StatusForbidden {
		t.Fatalf("expected 403, got %d: %s", w.Code, w.Body.String())
	}
	var resp map[string]string
	_ = json.Unmarshal(w.Body.Bytes(), &resp)
	if resp["error"] != "You can only delete your own images" {
		t.Fatalf("unexpected error: %q", resp["error"])
	}
}

func TestGetUserProfile_GroupAdminSeesSkillTagsFromTheirGroupsOnly(t *testing.T) {
	db := SetupTestDB(t)
	if err := db.AutoMigrate(&models.UserSkillTag{}); err != nil {
		t.Fatal(err)
	}
	admin := CreateTestUser(t, db, "groupadmin", "ga@example.com", "password123", false)
	member := CreateTestUser(t, db, "member", "m@example.com", "password123", false)
	dogs := CreateTestGroup(t, db, "Dogs", "")
	cats := CreateTestGroup(t, db, "Cats", "")
	AddUserToGroupWithAdmin(t, db, admin.ID, dogs.ID, true)
	AddUserToGroupWithAdmin(t, db, member.ID, dogs.ID, false)
	AddUserToGroupWithAdmin(t, db, member.ID, cats.ID, false)

	dogTag := models.UserSkillTag{GroupID: dogs.ID, Name: "Leash trained"}
	catTag := models.UserSkillTag{GroupID: cats.ID, Name: "Litter duty"}
	db.Create(&dogTag)
	db.Create(&catTag)
	if err := db.Model(member).Association("SkillTags").Append(&dogTag, &catTag); err != nil {
		t.Fatal(err)
	}

	gin.SetMode(gin.TestMode)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Set("user_id", admin.ID)
	c.Set("is_admin", false)
	c.Params = gin.Params{{Key: "id", Value: itoa(member.ID)}}
	c.Request = httptest.NewRequest(http.MethodGet, "/", nil)
	GetUserProfile(db)(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	var resp struct {
		SkillTags []struct {
			Name string `json:"name"`
		} `json:"skill_tags"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if len(resp.SkillTags) != 1 || resp.SkillTags[0].Name != "Leash trained" {
		t.Fatalf("expected only the Dogs skill tag, got %+v", resp.SkillTags)
	}
}
