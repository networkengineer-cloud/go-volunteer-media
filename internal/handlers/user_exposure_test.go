package handlers

import (
	"bytes"
	"encoding/json"
	"image"
	"image/png"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/email"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// Contact details of the author in these tests, both hidden, and distinctive
// enough to search a raw response body for.
const (
	hiddenEmail = "hidden-author-address@example.org"
	hiddenPhone = "555-0142-7788"
)

// exposureFixture is one group whose content was all written by author.
type exposureFixture struct {
	db                                   *gorm.DB
	author, viewer, moderator, siteAdmin *models.User
	group                                *models.Group
	animal                               *models.Animal
	comment                              *models.AnimalComment
	image                                *models.AnimalImage
	openRequest                          *models.ShiftCoverageRequest
}

func newExposureFixture(t *testing.T) *exposureFixture {
	t.Helper()
	gin.SetMode(gin.TestMode)
	t.Setenv("COVERAGE_REQUESTS_FEED_ENABLED", "true")
	db := SetupTestDB(t)
	require.NoError(t, db.AutoMigrate(&models.UserSkillTag{}, &models.AnimalImage{}, &models.AnimalVideo{}, &models.CommentHistory{}))

	f := &exposureFixture{db: db}
	create := func(v any) {
		t.Helper()
		require.NoError(t, db.Create(v).Error)
	}
	user := func(name, email, phone string, hide, admin bool) *models.User {
		u := &models.User{Username: name, FirstName: strings.ToUpper(name[:1]) + name[1:], LastName: "Example", Email: email,
			PhoneNumber: phone, HideEmail: hide, HidePhoneNumber: hide, IsAdmin: admin, Password: "x"}
		create(u)
		return u
	}
	f.author = user("author", hiddenEmail, hiddenPhone, true, false)
	f.viewer = user("viewer", "viewer@example.org", "", false, false)
	f.moderator = user("moderator", "moderator@example.org", "", false, false)
	f.siteAdmin = user("siteadmin", "siteadmin@example.org", "", false, true)

	f.group = &models.Group{Name: "Dogs", SchedulingEnabled: true}
	create(f.group)
	AddUserToGroupWithAdmin(t, db, f.author.ID, f.group.ID, false)
	AddUserToGroupWithAdmin(t, db, f.viewer.ID, f.group.ID, false)
	AddUserToGroupWithAdmin(t, db, f.moderator.ID, f.group.ID, true)

	f.animal = CreateTestAnimal(t, db, f.group.ID, "Rex", "Dog")
	f.comment = &models.AnimalComment{AnimalID: f.animal.ID, UserID: f.author.ID, Content: "Walked well"}
	create(f.comment)
	create(&models.CommentHistory{CommentID: f.comment.ID, Content: "Walked", EditedBy: f.author.ID})
	deletedComment := &models.AnimalComment{AnimalID: f.animal.ID, UserID: f.author.ID, Content: "Deleted note"}
	create(deletedComment)
	require.NoError(t, db.Delete(deletedComment).Error)

	f.image = &models.AnimalImage{AnimalID: &f.animal.ID, UserID: f.author.ID, ImageURL: "/api/images/one"}
	create(f.image)
	deletedImage := &models.AnimalImage{AnimalID: &f.animal.ID, UserID: f.author.ID, ImageURL: "/api/images/two"}
	create(deletedImage)
	require.NoError(t, db.Delete(deletedImage).Error)
	create(&models.AnimalVideo{AnimalID: f.animal.ID, UserID: f.author.ID, VideoURL: "/api/videos/one", ThumbnailURL: "/api/images/thumb"})

	create(&models.Update{GroupID: f.group.ID, UserID: f.author.ID, Title: "News", Content: "Group news"})
	create(&models.Announcement{UserID: f.author.ID, Title: "News", Content: "Site news"})

	soon := time.Now().UTC().Truncate(24*time.Hour).AddDate(0, 0, 3)
	for day := range 7 {
		create(&models.ShiftSlot{UserID: f.author.ID, GroupID: f.group.ID, DayOfWeek: day, Hour: 10, Cadence: "weekly"})
	}
	f.openRequest = &models.ShiftCoverageRequest{GroupID: f.group.ID, RequestedByUserID: f.author.ID, Date: soon, Hour: 10,
		Status: models.CoverageRequestOpen, Priority: "normal"}
	create(f.openRequest)
	create(&models.ShiftCoverageRequest{GroupID: f.group.ID, RequestedByUserID: f.moderator.ID, ClaimedByUserID: &f.author.ID, Date: soon, Hour: 11,
		Status: models.CoverageRequestClaimed, Priority: "normal"})
	return f
}

// call sends a request to handler as caller and returns the raw body.
func (f *exposureFixture) call(t *testing.T, caller *models.User, method, route, target string, body *bytes.Buffer, contentType string, handler gin.HandlerFunc) string {
	t.Helper()
	r := gin.New()
	r.Handle(method, route, func(c *gin.Context) {
		c.Set("user_id", caller.ID)
		c.Set("is_admin", caller.IsAdmin)
	}, handler)
	if body == nil {
		body = &bytes.Buffer{}
	}
	req := httptest.NewRequest(method, target, body)
	req.Header.Set("Content-Type", contentType)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	require.Less(t, w.Code, 300, w.Body.String())
	return w.Body.String()
}

// authorObjects returns every object in a JSON document that describes who
// did something.
func authorObjects(t *testing.T, body string) []map[string]any {
	t.Helper()
	var doc any
	require.NoError(t, json.Unmarshal([]byte(body), &doc), body)
	var found []map[string]any
	var walk func(any)
	walk = func(v any) {
		switch v := v.(type) {
		case []any:
			for _, item := range v {
				walk(item)
			}
		case map[string]any:
			for key, value := range v {
				if object, ok := value.(map[string]any); ok && (key == "user" || strings.HasSuffix(key, "_user")) {
					found = append(found, object)
				}
				walk(value)
			}
		}
	}
	walk(doc)
	return found
}

func pngUpload(t *testing.T) (*bytes.Buffer, string) {
	t.Helper()
	body := &bytes.Buffer{}
	form := multipart.NewWriter(body)
	part, err := form.CreateFormFile("image", "photo.png")
	require.NoError(t, err)
	require.NoError(t, png.Encode(part, image.NewRGBA(image.Rect(0, 0, 4, 4))))
	require.NoError(t, form.Close())
	return body, form.FormDataContentType()
}

// Whoever asks, and however the author's privacy settings are set, a response
// that names the author of something carries only the fields of models.Author.
func TestAuthorsNeverCarryContactDetails(t *testing.T) {
	azure := &mockStorageProvider{ProviderName: "azure"}
	jsonBody := func(s string) func(*testing.T) (*bytes.Buffer, string) {
		return func(*testing.T) (*bytes.Buffer, string) { return bytes.NewBufferString(s), "application/json" }
	}
	video := func(t *testing.T) (*bytes.Buffer, string) {
		req := createVideoMultipartRequest(t, minimalMP4, minimalJPEG)
		body := &bytes.Buffer{}
		_, err := body.ReadFrom(req.Body)
		require.NoError(t, err)
		return body, req.Header.Get("Content-Type")
	}
	viewer := func(f *exposureFixture) *models.User { return f.viewer }
	author := func(f *exposureFixture) *models.User { return f.author }
	moderator := func(f *exposureFixture) *models.User { return f.moderator }
	siteAdmin := func(f *exposureFixture) *models.User { return f.siteAdmin }

	for _, tt := range []struct {
		name    string
		caller  func(*exposureFixture) *models.User
		method  string
		route   string
		body    func(*testing.T) (*bytes.Buffer, string)
		handler func(*gorm.DB) gin.HandlerFunc
		// The author is named in a flat field or by ID, not in an object.
		noAuthorObject bool
	}{
		{name: "activity feed", caller: viewer, route: "/groups/:id/activity-feed", handler: GetGroupActivityFeed},
		{name: "comments", caller: viewer, route: "/groups/:id/animals/:animalId/comments", handler: GetAnimalComments},
		{name: "latest comments", caller: viewer, route: "/groups/:id/latest-comments", handler: GetGroupLatestComments},
		{name: "images", caller: viewer, route: "/groups/:id/animals/:animalId/images", handler: GetAnimalImages},
		{name: "media", caller: viewer, route: "/groups/:id/animals/:animalId/media", handler: GetAnimalMedia},
		{name: "updates", caller: viewer, route: "/groups/:id/updates", handler: GetUpdates},
		{name: "announcements", caller: viewer, route: "/announcements", handler: GetAnnouncements},
		{name: "schedule overview", caller: viewer, route: "/groups/:id/schedule/overview", handler: GetGroupScheduleOverview, noAuthorObject: true},
		{name: "coverage requests", caller: viewer, route: "/groups/:id/schedule/coverage-requests", handler: ListCoverageRequests, noAuthorObject: true},

		{name: "claim a coverage request", caller: viewer, method: http.MethodPost, route: "/groups/:id/schedule/coverage-requests/:requestId/claim", noAuthorObject: true,
			handler: func(db *gorm.DB) gin.HandlerFunc { return ClaimCoverageRequest(db, nil, nil) }},
		{name: "set the profile picture", caller: viewer, method: http.MethodPut, route: "/groups/:id/animals/:animalId/images/:imageId/set-profile", handler: SetAnimalProfilePictureGroupScoped},
		{name: "create a comment", caller: author, method: http.MethodPost, route: "/groups/:id/animals/:animalId/comments", body: jsonBody(`{"content":"Another walk"}`),
			handler: func(db *gorm.DB) gin.HandlerFunc { return CreateAnimalComment(db, nil) }},
		{name: "edit a comment", caller: author, method: http.MethodPut, route: "/groups/:id/animals/:animalId/comments/:commentId", body: jsonBody(`{"content":"Walked very well"}`),
			handler: func(db *gorm.DB) gin.HandlerFunc { return UpdateAnimalComment(db, nil) }},
		{name: "upload an image", caller: author, method: http.MethodPost, route: "/groups/:id/animals/:animalId/images", body: pngUpload,
			handler: func(db *gorm.DB) gin.HandlerFunc { return UploadAnimalImageToGallery(db, azure) }},
		{name: "upload a video", caller: author, method: http.MethodPost, route: "/groups/:id/animals/:animalId/videos", body: video,
			handler: func(db *gorm.DB) gin.HandlerFunc { return UploadAnimalVideo(db, azure) }},
		{name: "create an update", caller: author, method: http.MethodPost, route: "/groups/:id/updates", body: jsonBody(`{"title":"Open day","content":"Come along on Sunday"}`),
			handler: func(db *gorm.DB) gin.HandlerFunc { return CreateUpdate(db, nil, nil, nil) }},

		// Members can't call these. Admins see contact details in the members
		// list and on profiles, not on content.
		{name: "comment history", caller: moderator, route: "/groups/:id/animals/:animalId/comments/:commentId/history", handler: GetCommentHistory},
		{name: "deleted comments", caller: moderator, route: "/groups/:id/deleted-comments", handler: GetDeletedComments},
		{name: "deleted images", caller: moderator, route: "/groups/:id/deleted-images", handler: GetDeletedImages},
		{name: "activity feed as site admin", caller: siteAdmin, route: "/groups/:id/activity-feed", handler: GetGroupActivityFeed},
		{name: "set the profile picture as site admin", caller: siteAdmin, method: http.MethodPut, route: "/admin/animals/:animalId/images/:imageId/set-profile", handler: SetAnimalProfilePicture},
	} {
		t.Run(tt.name, func(t *testing.T) {
			f := newExposureFixture(t)
			method := tt.method
			if method == "" {
				method = http.MethodGet
			}
			var body *bytes.Buffer
			var contentType string
			if tt.body != nil {
				body, contentType = tt.body(t)
			}
			target := strings.NewReplacer(":id", itoa(f.group.ID), ":animalId", itoa(f.animal.ID), ":commentId", itoa(f.comment.ID),
				":imageId", itoa(f.image.ID), ":requestId", itoa(f.openRequest.ID)).Replace(tt.route)
			got := f.call(t, tt.caller(f), method, tt.route, target, body, contentType, tt.handler(f.db))
			assertNoContactDetails(t, got)

			authors := authorObjects(t, got)
			if tt.noAuthorObject {
				assert.Empty(t, authors)
				return
			}
			assertAuthorsAreLabels(t, authors)
			assert.Contains(t, authors, map[string]any{"id": float64(f.author.ID), "public_id": f.author.PublicID.String(),
				"username": "author", "first_name": "Author", "last_name": "Example"})
		})
	}
}

// CreateAnnouncement and CreateGroupAnnouncement need an admin as the author.
func TestCreatedAnnouncementsCarryNoContactDetails(t *testing.T) {
	const body = `{"title":"Closed Monday","content":"The shelter is closed on Monday"}`
	f := newExposureFixture(t)
	for _, u := range []*models.User{f.moderator, f.siteAdmin} {
		require.NoError(t, f.db.Model(u).Updates(map[string]any{"phone_number": hiddenPhone, "hide_email": true, "hide_phone_number": true}).Error)
	}
	for route, tt := range map[string]struct {
		caller  *models.User
		handler gin.HandlerFunc
	}{
		"/admin/announcements":      {f.siteAdmin, CreateAnnouncement(f.db, nil, nil)},
		"/groups/:id/announcements": {f.moderator, CreateGroupAnnouncement(f.db, nil, nil)},
	} {
		t.Run(route, func(t *testing.T) {
			target := strings.Replace(route, ":id", itoa(f.group.ID), 1)
			got := f.call(t, tt.caller, http.MethodPost, route, target, bytes.NewBufferString(body), "application/json", tt.handler)
			assertNoContactDetails(t, got)
			assert.NotContains(t, got, tt.caller.Email)
			authors := authorObjects(t, got)
			require.Len(t, authors, 1)
			assertAuthorsAreLabels(t, authors)
			assert.Equal(t, tt.caller.Username, authors[0]["username"])
		})
	}
}

func assertNoContactDetails(t *testing.T, body string) {
	t.Helper()
	assert.NotContains(t, body, hiddenEmail)
	assert.NotContains(t, body, hiddenPhone)
}

func assertAuthorsAreLabels(t *testing.T, authors []map[string]any) {
	t.Helper()
	for _, a := range authors {
		for key := range a {
			assert.Contains(t, []string{"id", "public_id", "username", "first_name", "last_name"}, key)
		}
	}
}

// The members list and profiles are where contact details belong: shown unless
// hidden, and always to the volunteer and the people who manage the group.
func TestContactListingsKeepTheHideRules(t *testing.T) {
	f := newExposureFixture(t)
	open := &models.User{Username: "open", Email: "open-address@example.org", PhoneNumber: "555-0199", Password: "x"}
	require.NoError(t, f.db.Create(open).Error)
	AddUserToGroupWithAdmin(t, f.db, open.ID, f.group.ID, false)

	members := func(t *testing.T, caller *models.User) string {
		return f.call(t, caller, http.MethodGet, "/groups/:id/members", "/groups/"+itoa(f.group.ID)+"/members", nil, "", GetGroupMembers(f.db))
	}
	profile := func(t *testing.T, caller, target *models.User) string {
		return f.call(t, caller, http.MethodGet, "/users/:id/profile", "/users/"+itoa(target.ID)+"/profile", nil, "", GetUserProfile(f.db))
	}

	t.Run("member", func(t *testing.T) {
		got := members(t, f.viewer)
		assertNoContactDetails(t, got)
		assert.Contains(t, got, open.Email)
		assert.Contains(t, got, open.PhoneNumber)

		assertNoContactDetails(t, profile(t, f.viewer, f.author))
		got = profile(t, f.viewer, open)
		assert.Contains(t, got, open.Email)
		assert.Contains(t, got, open.PhoneNumber)
	})
	for name, caller := range map[string]*models.User{"the volunteer": f.author, "group admin": f.moderator, "site admin": f.siteAdmin} {
		t.Run(name, func(t *testing.T) {
			for _, got := range []string{members(t, caller), profile(t, caller, f.author)} {
				assert.Contains(t, got, hiddenEmail)
				assert.Contains(t, got, hiddenPhone)
			}
		})
	}
}

// Sign-in and the user admin pages return the whole account. This pins their
// fields, which don't come from models.User's own JSON.
func TestAccountResponsesKeepTheirFields(t *testing.T) {
	account := []string{"id", "public_id", "created_at", "updated_at", "username", "first_name", "last_name", "email", "is_admin", "phone_number",
		"hide_email", "hide_phone_number", "default_group_id", "groups", "email_notifications_enabled", "show_length_of_stay"}
	admin := append([]string{"requires_password_setup", "locked_until", "failed_login_attempts"}, account...)
	assertKeys := func(t *testing.T, want []string, object any) {
		t.Helper()
		fields, ok := object.(map[string]any)
		require.True(t, ok, "%v", object)
		got := make([]string, 0, len(fields))
		for key := range fields {
			got = append(got, key)
		}
		assert.ElementsMatch(t, want, got)
	}
	decode := func(t *testing.T, body string) (out map[string]any) {
		t.Helper()
		require.NoError(t, json.Unmarshal([]byte(body), &out))
		return out
	}

	f := newExposureFixture(t)
	post := func(t *testing.T, caller *models.User, body string, handler gin.HandlerFunc) map[string]any {
		return decode(t, f.call(t, caller, http.MethodPost, "/", "/", bytes.NewBufferString(body), "application/json", handler))
	}

	t.Run("login", func(t *testing.T) {
		member := CreateTestUser(t, f.db, "signsin", "signsin@example.org", "password123", false)
		AddUserToGroupWithAdmin(t, f.db, member.ID, f.group.ID, false)
		got := post(t, member, `{"username":"signsin","password":"password123"}`, Login(f.db))
		assertKeys(t, account, got["user"])
		assert.Equal(t, member.Email, got["user"].(map[string]any)["email"])
	})
	t.Run("site admin lists users", func(t *testing.T) {
		got := decode(t, f.call(t, f.siteAdmin, http.MethodGet, "/admin/users", "/admin/users", nil, "", GetAllUsers(f.db)))
		found := false
		for _, u := range got["data"].([]any) {
			if user := u.(map[string]any); user["username"] == "author" {
				found = true
				assertKeys(t, admin, user)
				assert.Equal(t, hiddenEmail, user["email"])
				assert.Equal(t, hiddenPhone, user["phone_number"])
			}
		}
		assert.True(t, found)
	})
	newUser := func(name string) string {
		return `{"username":"` + name + `","email":"` + name + `@example.org","send_setup_email":true,"group_ids":[` + itoa(f.group.ID) + `]}`
	}
	for name, provider := range map[string]email.Provider{"sent": &mockEmailProvider{}, "failed": &failingEmailProvider{}} {
		mail := email.NewServiceWithProvider(provider, f.db)
		t.Run("site admin creates a user, setup email "+name, func(t *testing.T) {
			got := post(t, f.siteAdmin, newUser("newbya"+name), AdminCreateUser(f.db, mail))
			assertKeys(t, account, got["user"])
		})
		t.Run("group admin creates a user, setup email "+name, func(t *testing.T) {
			got := post(t, f.moderator, newUser("newbyg"+name), GroupAdminCreateUser(f.db, mail))
			assertKeys(t, account, got["user"])
		})
	}
}
