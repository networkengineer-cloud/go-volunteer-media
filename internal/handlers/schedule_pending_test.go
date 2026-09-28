package handlers

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/shelterclock"
	"gorm.io/gorm"
)

// pendingScheduleRouter registers the schedule routes in the same shape as
// cmd/api/main.go, so a route conflict between /schedule/me/pending and
// /schedule/:userId/pending would panic here too.
func pendingScheduleRouter(db *gorm.DB, callerID uint, isAdmin bool) *gin.Engine {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(func(c *gin.Context) {
		c.Set("user_id", callerID)
		c.Set("is_admin", isAdmin)
		c.Next()
	})
	g := r.Group("/groups/:id")
	g.GET("/schedule/me", GetMySchedule(db))
	g.PUT("/schedule/me", UpdateMySchedule(db))
	g.GET("/schedule/me/pending", ListMyPendingScheduleChanges(db))
	g.DELETE("/schedule/me/pending/:changeId", CancelMyPendingScheduleChange(db))
	g.GET("/schedule/overview", GetGroupScheduleOverview(db))
	g.POST("/schedule/coverage-requests", CreateCoverageRequest(db))
	g.DELETE("/schedule/coverage-requests/:requestId", CancelCoverageRequest(db))
	g.GET("/schedule/:userId", GetMemberSchedule(db))
	g.PUT("/schedule/:userId", UpdateMemberSchedule(db))
	g.GET("/schedule/:userId/pending", ListMemberPendingScheduleChanges(db))
	g.DELETE("/schedule/:userId/pending/:changeId", CancelMemberPendingScheduleChange(db))
	return r
}

func doPending(t *testing.T, r *gin.Engine, method, path, body string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	return w
}

// testToday is scheduleToday for a test database, which never sets
// shelter_timezone, so the handlers use the default zone.
func testToday() time.Time {
	loc, err := shelterclock.ParseZone(shelterclock.DefaultZoneName())
	if err != nil {
		panic(err)
	}
	return shelterclock.Today(loc)
}

func dateOffset(days int) time.Time {
	return testToday().AddDate(0, 0, days)
}

func setupPendingTest(t *testing.T) (*gorm.DB, *models.User, *models.Group) {
	t.Helper()
	db := SetupTestDB(t)
	user := CreateTestUser(t, db, "vol1", "vol1@test.com", "password123", false)
	group := createSchedulingEnabledGroup(t, db, "Dogs", "Dog volunteers")
	AddUserToGroupWithAdmin(t, db, user.ID, group.ID, false)
	return db, user, group
}

func countSlots(db *gorm.DB, userID, groupID uint) int64 {
	var n int64
	db.Model(&models.ShiftSlot{}).Where("user_id = ? AND group_id = ?", userID, groupID).Count(&n)
	return n
}

func countPending(db *gorm.DB, userID, groupID uint) int64 {
	var n int64
	db.Model(&models.PendingScheduleChange{}).Where("user_id = ? AND group_id = ?", userID, groupID).Count(&n)
	return n
}

func TestParseEffectiveDate(t *testing.T) {
	db := SetupTestDB(t)
	today := scheduleToday(db)
	cases := []struct {
		raw     string
		future  bool
		wantErr bool
	}{
		{"", false, false},
		{today.Format(scheduleDateLayout), false, false},
		{today.AddDate(0, 0, 3).Format(scheduleDateLayout), true, false},
		{today.AddDate(0, 0, -1).Format(scheduleDateLayout), false, true},
		{"12/25/2026", false, true},
	}
	for _, tc := range cases {
		_, future, err := parseEffectiveDate(db, tc.raw)
		if (err != nil) != tc.wantErr || future != tc.future {
			t.Errorf("parseEffectiveDate(%q) = future %v, err %v; want future %v, err %v", tc.raw, future, err, tc.future, tc.wantErr)
		}
	}
}

func TestUpdateMySchedule_EffectiveDate(t *testing.T) {
	t.Run("future date stores a pending change and leaves the current schedule alone", func(t *testing.T) {
		db, user, group := setupPendingTest(t)
		db.Create(&models.ShiftSlot{UserID: user.ID, GroupID: group.ID, DayOfWeek: 2, Hour: 9, Cadence: "weekly"})
		r := pendingScheduleRouter(db, user.ID, false)

		eff := dateOffset(10).Format(scheduleDateLayout)
		w := doPending(t, r, "PUT", fmt.Sprintf("/groups/%d/schedule/me", group.ID),
			fmt.Sprintf(`{"slots":[{"day_of_week":4,"hour":11}],"effective_date":"%s"}`, eff))
		if w.Code != http.StatusOK {
			t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
		}
		var resp struct {
			Slots         []scheduleSlotResponse `json:"slots"`
			PendingChange struct {
				ID            uint   `json:"id"`
				EffectiveDate string `json:"effective_date"`
			} `json:"pending_change"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
			t.Fatal(err)
		}
		if len(resp.Slots) != 1 || resp.Slots[0].DayOfWeek != 2 {
			t.Errorf("expected response to carry the unchanged current schedule, got %+v", resp.Slots)
		}
		if resp.PendingChange.ID == 0 || resp.PendingChange.EffectiveDate != eff {
			t.Errorf("expected pending_change for %s, got %+v", eff, resp.PendingChange)
		}
		if countSlots(db, user.ID, group.ID) != 1 {
			t.Error("expected current ShiftSlot rows to be untouched")
		}
		if countPending(db, user.ID, group.ID) != 1 {
			t.Error("expected one pending change")
		}
	})

	t.Run("blank and today apply immediately", func(t *testing.T) {
		for _, eff := range []string{"", testToday().Format(scheduleDateLayout)} {
			db, user, group := setupPendingTest(t)
			r := pendingScheduleRouter(db, user.ID, false)
			w := doPending(t, r, "PUT", fmt.Sprintf("/groups/%d/schedule/me", group.ID),
				fmt.Sprintf(`{"slots":[{"day_of_week":4,"hour":11}],"effective_date":"%s"}`, eff))
			if w.Code != http.StatusOK {
				t.Fatalf("eff %q: expected 200, got %d: %s", eff, w.Code, w.Body.String())
			}
			if countSlots(db, user.ID, group.ID) != 1 || countPending(db, user.ID, group.ID) != 0 {
				t.Errorf("eff %q: expected an immediate save with no pending change", eff)
			}
		}
	})

	t.Run("past and malformed dates are rejected", func(t *testing.T) {
		db, user, group := setupPendingTest(t)
		r := pendingScheduleRouter(db, user.ID, false)
		for _, eff := range []string{
			dateOffset(-1).Format(scheduleDateLayout),
			dateOffset(maxEffectiveDateDays + 1).Format(scheduleDateLayout),
			"not-a-date",
		} {
			w := doPending(t, r, "PUT", fmt.Sprintf("/groups/%d/schedule/me", group.ID),
				fmt.Sprintf(`{"slots":[],"effective_date":"%s"}`, eff))
			if w.Code != http.StatusBadRequest {
				t.Errorf("eff %q: expected 400, got %d", eff, w.Code)
			}
		}
		if countPending(db, user.ID, group.ID) != 0 {
			t.Error("expected no pending change to be stored")
		}
	})

	t.Run("saving again for the same date replaces the pending change", func(t *testing.T) {
		db, user, group := setupPendingTest(t)
		r := pendingScheduleRouter(db, user.ID, false)
		eff := dateOffset(5).Format(scheduleDateLayout)
		// The second save is the whole schedule from that date, as the grid
		// shows it once loaded for the date: Mon 9 kept, Mon 10 added.
		for _, slots := range []string{`[{"day_of_week":1,"hour":9}]`, `[{"day_of_week":1,"hour":9},{"day_of_week":1,"hour":10}]`} {
			w := doPending(t, r, "PUT", fmt.Sprintf("/groups/%d/schedule/me", group.ID),
				fmt.Sprintf(`{"slots":%s,"effective_date":"%s"}`, slots, eff))
			if w.Code != http.StatusOK {
				t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
			}
		}
		var changes []models.PendingScheduleChange
		db.Where("user_id = ?", user.ID).Find(&changes)
		if len(changes) != 1 || len(changes[0].Added) != 2 {
			t.Errorf("expected one pending change adding both Monday slots, got %+v", changes)
		}
	})
}

func TestListAndCancelMyPendingScheduleChanges(t *testing.T) {
	db, user, group := setupPendingTest(t)
	other := CreateTestUser(t, db, "vol2", "vol2@test.com", "password123", false)
	AddUserToGroupWithAdmin(t, db, other.ID, group.ID, false)
	db.Create(&models.ShiftSlot{UserID: user.ID, GroupID: group.ID, DayOfWeek: 2, Hour: 9, Cadence: "weekly"})
	first := models.PendingScheduleChange{UserID: user.ID, GroupID: group.ID, EffectiveDate: dateOffset(7), CreatedByUserID: user.ID,
		Added: []models.PendingScheduleSlot{{DayOfWeek: 3, Hour: 10, Cadence: "weekly"}}}
	second := models.PendingScheduleChange{UserID: user.ID, GroupID: group.ID, EffectiveDate: dateOffset(14), CreatedByUserID: user.ID,
		Added:   []models.PendingScheduleSlot{{DayOfWeek: 3, Hour: 10, Cadence: "biweekly_a"}},
		Removed: []models.PendingScheduleSlot{{DayOfWeek: 2, Hour: 9, Cadence: "weekly"}}}
	othersChange := models.PendingScheduleChange{UserID: other.ID, GroupID: group.ID, EffectiveDate: dateOffset(7), CreatedByUserID: other.ID,
		Removed: []models.PendingScheduleSlot{{DayOfWeek: 1, Hour: 9, Cadence: "weekly"}}}
	for _, ch := range []*models.PendingScheduleChange{&first, &second, &othersChange} {
		if err := db.Create(ch).Error; err != nil {
			t.Fatal(err)
		}
	}

	r := pendingScheduleRouter(db, user.ID, false)
	w := doPending(t, r, "GET", fmt.Sprintf("/groups/%d/schedule/me/pending", group.ID), "")
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	var resp struct {
		Changes []pendingScheduleChangeResponse `json:"changes"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if len(resp.Changes) != 2 {
		t.Fatalf("expected the caller's 2 changes only, got %d", len(resp.Changes))
	}
	c0, c1 := resp.Changes[0], resp.Changes[1]
	if c0.ID != first.ID || len(c0.Added) != 1 || c0.Added[0].DayOfWeek != 3 || len(c0.Removed) != 0 {
		t.Errorf("first change should add Wed 10am vs the current schedule, got %+v", c0)
	}
	// Second is diffed against the first: Tue 9 dropped, Wed 10 weekly -> biweekly_a.
	if len(c1.Added) != 1 || c1.Added[0].Cadence != "biweekly_a" || len(c1.Removed) != 2 {
		t.Errorf("second change should be diffed against the first, got %+v", c1)
	}

	// Cannot cancel another member's change through /me.
	w = doPending(t, r, "DELETE", fmt.Sprintf("/groups/%d/schedule/me/pending/%d", group.ID, othersChange.ID), "")
	if w.Code != http.StatusNotFound {
		t.Errorf("expected 404 cancelling another user's change, got %d", w.Code)
	}
	w = doPending(t, r, "DELETE", fmt.Sprintf("/groups/%d/schedule/me/pending/%d", group.ID, first.ID), "")
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	if countPending(db, user.ID, group.ID) != 1 || countPending(db, other.ID, group.ID) != 1 {
		t.Error("expected only the cancelled change to be deleted")
	}
}

func TestPendingScheduleChanges_NonMemberForbidden(t *testing.T) {
	db, _, group := setupPendingTest(t)
	outsider := CreateTestUser(t, db, "outsider", "out@test.com", "password123", false)
	r := pendingScheduleRouter(db, outsider.ID, false)
	for _, tc := range []struct{ method, path, body string }{
		{"GET", fmt.Sprintf("/groups/%d/schedule/me/pending", group.ID), ""},
		{"DELETE", fmt.Sprintf("/groups/%d/schedule/me/pending/1", group.ID), ""},
		{"PUT", fmt.Sprintf("/groups/%d/schedule/me", group.ID), fmt.Sprintf(`{"slots":[],"effective_date":"%s"}`, dateOffset(3).Format(scheduleDateLayout))},
	} {
		if w := doPending(t, r, tc.method, tc.path, tc.body); w.Code != http.StatusForbidden {
			t.Errorf("%s %s: expected 403, got %d", tc.method, tc.path, w.Code)
		}
	}
}

func TestMemberPendingScheduleChanges(t *testing.T) {
	db, member, group := setupPendingTest(t)
	groupAdmin := CreateTestUser(t, db, "gadmin", "gadmin@test.com", "password123", false)
	AddUserToGroupWithAdmin(t, db, groupAdmin.ID, group.ID, true)
	peer := CreateTestUser(t, db, "peer", "peer@test.com", "password123", false)
	AddUserToGroupWithAdmin(t, db, peer.ID, group.ID, false)
	eff := dateOffset(4).Format(scheduleDateLayout)
	body := fmt.Sprintf(`{"slots":[{"day_of_week":1,"hour":9}],"effective_date":"%s"}`, eff)

	t.Run("a plain member cannot touch someone else's pending changes", func(t *testing.T) {
		r := pendingScheduleRouter(db, peer.ID, false)
		for _, tc := range []struct{ method, path, body string }{
			{"PUT", fmt.Sprintf("/groups/%d/schedule/%d", group.ID, member.ID), body},
			{"GET", fmt.Sprintf("/groups/%d/schedule/%d/pending", group.ID, member.ID), ""},
			{"DELETE", fmt.Sprintf("/groups/%d/schedule/%d/pending/1", group.ID, member.ID), ""},
		} {
			if w := doPending(t, r, tc.method, tc.path, tc.body); w.Code != http.StatusForbidden {
				t.Errorf("%s %s: expected 403, got %d", tc.method, tc.path, w.Code)
			}
		}
	})

	t.Run("a group admin can schedule, list and cancel a member's change", func(t *testing.T) {
		r := pendingScheduleRouter(db, groupAdmin.ID, false)
		w := doPending(t, r, "PUT", fmt.Sprintf("/groups/%d/schedule/%d", group.ID, member.ID), body)
		if w.Code != http.StatusOK {
			t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
		}
		var change models.PendingScheduleChange
		if err := db.Where("user_id = ?", member.ID).First(&change).Error; err != nil {
			t.Fatal(err)
		}
		if change.CreatedByUserID != groupAdmin.ID {
			t.Errorf("expected created_by to be the group admin, got %d", change.CreatedByUserID)
		}
		w = doPending(t, r, "GET", fmt.Sprintf("/groups/%d/schedule/%d/pending", group.ID, member.ID), "")
		if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), eff) {
			t.Errorf("expected list to include %s, got %d: %s", eff, w.Code, w.Body.String())
		}
		w = doPending(t, r, "DELETE", fmt.Sprintf("/groups/%d/schedule/%d/pending/%d", group.ID, member.ID, change.ID), "")
		if w.Code != http.StatusOK {
			t.Errorf("expected 200, got %d: %s", w.Code, w.Body.String())
		}
		if countPending(db, member.ID, group.ID) != 0 {
			t.Error("expected the change to be cancelled")
		}
	})
}

func TestApplyDueScheduleChanges(t *testing.T) {
	t.Run("a due change replaces the schedule, cancels orphaned requests, and is deleted", func(t *testing.T) {
		db, user, group := setupPendingTest(t)
		db.Create(&models.ShiftSlot{UserID: user.ID, GroupID: group.ID, DayOfWeek: 2, Hour: 9, Cadence: "weekly"})
		tuesday, _ := time.Parse(scheduleDateLayout, nextWeekday(time.Tuesday))
		orphan := createOpenCoverageRequest(t, db, group.ID, user.ID, 2, 9, tuesday)
		db.Create(&models.PendingScheduleChange{UserID: user.ID, GroupID: group.ID, EffectiveDate: testToday(), CreatedByUserID: user.ID,
			Added:   []models.PendingScheduleSlot{{DayOfWeek: 5, Hour: 10, Cadence: "weekly"}},
			Removed: []models.PendingScheduleSlot{{DayOfWeek: 2, Hour: 9, Cadence: "weekly"}}})
		future := models.PendingScheduleChange{UserID: user.ID, GroupID: group.ID, EffectiveDate: dateOffset(30), CreatedByUserID: user.ID,
			Removed: []models.PendingScheduleSlot{{DayOfWeek: 5, Hour: 10, Cadence: "weekly"}}}
		db.Create(&future)

		if err := applyDueScheduleChanges(db, nil); err != nil {
			t.Fatal(err)
		}
		var slots []models.ShiftSlot
		db.Where("user_id = ?", user.ID).Find(&slots)
		if len(slots) != 1 || slots[0].DayOfWeek != 5 || slots[0].Hour != 10 {
			t.Errorf("expected schedule replaced by the due change, got %+v", slots)
		}
		var reloaded models.ShiftCoverageRequest
		db.First(&reloaded, orphan.ID)
		if reloaded.Status != models.CoverageRequestCancelled {
			t.Errorf("expected orphaned request cancelled, got %s", reloaded.Status)
		}
		var remaining []models.PendingScheduleChange
		db.Find(&remaining)
		if len(remaining) != 1 || remaining[0].ID != future.ID {
			t.Errorf("expected only the future change to remain, got %+v", remaining)
		}
		// Running again is a no-op.
		if err := applyDueScheduleChanges(db, nil); err != nil {
			t.Fatal(err)
		}
		if countSlots(db, user.ID, group.ID) != 1 {
			t.Error("expected a second sweep to change nothing")
		}
	})

	t.Run("a change that fails to apply doesn't block other users' changes", func(t *testing.T) {
		db, user, group := setupPendingTest(t)
		other := CreateTestUser(t, db, "vol2", "vol2@test.com", "password123", false)
		AddUserToGroupWithAdmin(t, db, other.ID, group.ID, false)
		// Make inserting a ShiftSlot for user fail, as a stand-in for any
		// per-row error.
		if err := db.Callback().Create().Before("gorm:create").Register("test:fail_slot", func(tx *gorm.DB) {
			if s, ok := tx.Statement.Dest.(*models.ShiftSlot); ok && s.UserID == user.ID {
				_ = tx.AddError(fmt.Errorf("forced failure"))
			}
		}); err != nil {
			t.Fatal(err)
		}
		bad := models.PendingScheduleChange{UserID: user.ID, GroupID: group.ID, EffectiveDate: dateOffset(-1), CreatedByUserID: user.ID,
			Added: []models.PendingScheduleSlot{{DayOfWeek: 1, Hour: 8, Cadence: "weekly"}}}
		db.Create(&bad)
		// A later change for the same user must wait for the failed one.
		laterSame := models.PendingScheduleChange{UserID: user.ID, GroupID: group.ID, EffectiveDate: testToday(), CreatedByUserID: user.ID,
			Removed: []models.PendingScheduleSlot{{DayOfWeek: 1, Hour: 8, Cadence: "weekly"}}}
		db.Create(&laterSame)
		db.Create(&models.PendingScheduleChange{UserID: other.ID, GroupID: group.ID, EffectiveDate: testToday(), CreatedByUserID: other.ID,
			Added: []models.PendingScheduleSlot{{DayOfWeek: 3, Hour: 9, Cadence: "weekly"}}})

		if err := applyDueScheduleChanges(db, nil); err == nil {
			t.Error("expected the failure to be reported")
		}
		if countSlots(db, other.ID, group.ID) != 1 || countPending(db, other.ID, group.ID) != 0 {
			t.Error("expected the other user's change to be applied despite the failure")
		}
		if countPending(db, user.ID, group.ID) != 2 {
			t.Errorf("expected both of the failing user's changes kept for retry, got %d", countPending(db, user.ID, group.ID))
		}
	})

	t.Run("reading my schedule applies a due change", func(t *testing.T) {
		db, user, group := setupPendingTest(t)
		db.Create(&models.PendingScheduleChange{UserID: user.ID, GroupID: group.ID, EffectiveDate: testToday(), CreatedByUserID: user.ID,
			Added: []models.PendingScheduleSlot{{DayOfWeek: 1, Hour: 8, Cadence: "weekly"}}})
		r := pendingScheduleRouter(db, user.ID, false)
		w := doPending(t, r, "GET", fmt.Sprintf("/groups/%d/schedule/me", group.ID), "")
		if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"day_of_week":1`) {
			t.Errorf("expected the due change in the response, got %d: %s", w.Code, w.Body.String())
		}
		if countPending(db, user.ID, group.ID) != 0 {
			t.Error("expected the due change to be applied and deleted")
		}
	})

	t.Run("the background sweep applies due changes", func(t *testing.T) {
		db, user, group := setupPendingTest(t)
		db.Create(&models.PendingScheduleChange{UserID: user.ID, GroupID: group.ID, EffectiveDate: testToday(), CreatedByUserID: user.ID,
			Added: []models.PendingScheduleSlot{{DayOfWeek: 1, Hour: 8, Cadence: "weekly"}}})
		stop := StartPendingScheduleSweep(db, time.Hour)
		deadline := time.Now().Add(5 * time.Second)
		for countSlots(db, user.ID, group.ID) != 1 && time.Now().Before(deadline) {
			time.Sleep(10 * time.Millisecond)
		}
		stop()
		if countSlots(db, user.ID, group.ID) != 1 || countPending(db, user.ID, group.ID) != 0 {
			t.Error("expected the start-up sweep to apply the due change")
		}
	})
}

func TestSavePendingChange_CancelsRequestsOnDroppedSlotsAfterEffectiveDate(t *testing.T) {
	db, user, group := setupPendingTest(t)
	db.Create(&models.ShiftSlot{UserID: user.ID, GroupID: group.ID, DayOfWeek: 2, Hour: 9, Cadence: "weekly"})
	firstTue, _ := time.Parse(scheduleDateLayout, nextWeekday(time.Tuesday))
	laterTue := firstTue.AddDate(0, 0, 14)
	before := createOpenCoverageRequest(t, db, group.ID, user.ID, 2, 9, firstTue)
	after := createOpenCoverageRequest(t, db, group.ID, user.ID, 2, 9, laterTue)

	// Drop Tuesday 9am from the day after the first Tuesday.
	eff := firstTue.AddDate(0, 0, 1).Format(scheduleDateLayout)
	r := pendingScheduleRouter(db, user.ID, false)
	w := doPending(t, r, "PUT", fmt.Sprintf("/groups/%d/schedule/me", group.ID),
		fmt.Sprintf(`{"slots":[],"effective_date":"%s"}`, eff))
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	var b, a models.ShiftCoverageRequest
	db.First(&b, before.ID)
	db.First(&a, after.ID)
	if b.Status != models.CoverageRequestOpen {
		t.Errorf("request before the effective date should stay open, got %s", b.Status)
	}
	if a.Status != models.CoverageRequestCancelled {
		t.Errorf("request after the effective date on a dropped slot should be cancelled, got %s", a.Status)
	}
}

// TestPendingChange_OverviewAndCoverageUseScheduleForEachDate views next
// week with a change taking effect on its Wednesday: Tue 9 and Fri 10 are
// current, the change swaps them for Mon 9 and Thu 11.
func TestPendingChange_OverviewAndCoverageUseScheduleForEachDate(t *testing.T) {
	db, user, group := setupPendingTest(t)
	db.Create(&models.ShiftSlot{UserID: user.ID, GroupID: group.ID, DayOfWeek: 2, Hour: 9, Cadence: "weekly"})
	db.Create(&models.ShiftSlot{UserID: user.ID, GroupID: group.ID, DayOfWeek: 5, Hour: 10, Cadence: "weekly"})
	nextSunday := weekStartOf(testToday()).AddDate(0, 0, 7)
	db.Create(&models.PendingScheduleChange{UserID: user.ID, GroupID: group.ID, EffectiveDate: nextSunday.AddDate(0, 0, 3), CreatedByUserID: user.ID,
		Added:   []models.PendingScheduleSlot{{DayOfWeek: 1, Hour: 9, Cadence: "weekly"}, {DayOfWeek: 4, Hour: 11, Cadence: "weekly"}},
		Removed: []models.PendingScheduleSlot{{DayOfWeek: 2, Hour: 9, Cadence: "weekly"}, {DayOfWeek: 5, Hour: 10, Cadence: "weekly"}}})

	r := pendingScheduleRouter(db, user.ID, false)
	w := doPending(t, r, "GET", fmt.Sprintf("/groups/%d/schedule/overview?week_start=%s", group.ID, nextSunday.Format(scheduleDateLayout)), "")
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	var resp struct {
		Slots []scheduleOverviewSlot `json:"slots"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	got := map[[2]int]int{}
	for _, s := range resp.Slots {
		got[[2]int{s.DayOfWeek, s.Hour}] = len(s.Members)
		if len(s.Members) > 0 && s.Members[0].Username != "vol1" {
			t.Errorf("expected member details on %+v", s)
		}
	}
	want := map[[2]int]int{{2, 9}: 1, {4, 11}: 1}
	if len(got) != len(want) || got[[2]int{2, 9}] != 1 || got[[2]int{4, 11}] != 1 {
		t.Errorf("expected only Tue 9 (before) and Thu 11 (after), got %v", got)
	}

	// Coverage requests follow the same schedule.
	thu := nextSunday.AddDate(0, 0, 4).Format(scheduleDateLayout)
	fri := nextSunday.AddDate(0, 0, 5).Format(scheduleDateLayout)
	if w := doPending(t, r, "POST", fmt.Sprintf("/groups/%d/schedule/coverage-requests", group.ID),
		fmt.Sprintf(`{"date":"%s","hour":11}`, thu)); w.Code != http.StatusCreated {
		t.Errorf("expected coverage for the newly added Thu 11 to be allowed, got %d: %s", w.Code, w.Body.String())
	}
	if w := doPending(t, r, "POST", fmt.Sprintf("/groups/%d/schedule/coverage-requests", group.ID),
		fmt.Sprintf(`{"date":"%s","hour":10}`, fri)); w.Code != http.StatusBadRequest {
		t.Errorf("expected coverage for the dropped Fri 10 to be rejected, got %d: %s", w.Code, w.Body.String())
	}
}

func TestRemoveMemberFromGroupDeletesPendingScheduleChanges(t *testing.T) {
	db, member, group := setupPendingTest(t)
	db.Create(&models.PendingScheduleChange{UserID: member.ID, GroupID: group.ID, EffectiveDate: dateOffset(3), CreatedByUserID: member.ID,
		Removed: []models.PendingScheduleSlot{{DayOfWeek: 1, Hour: 9, Cadence: "weekly"}}})
	if err := removeUserFromGroupAndSchedule(db, member, group); err != nil {
		t.Fatal(err)
	}
	if countPending(db, member.ID, group.ID) != 0 {
		t.Error("expected pending changes to be deleted with the membership")
	}
}

func effectiveKeys(t *testing.T, db *gorm.DB, userID, groupID uint, date time.Time) map[[2]int]string {
	t.Helper()
	slots, err := effectiveSlotsForDate(db, userID, groupID, date)
	if err != nil {
		t.Fatal(err)
	}
	out := make(map[[2]int]string, len(slots))
	for _, s := range slots {
		out[[2]int{s.DayOfWeek, s.Hour}] = s.Cadence
	}
	return out
}

// Pending changes are diffs, so changes for different dates, and immediate
// edits made in between, layer instead of undoing each other.
func TestPendingChanges_LayerInsteadOfOverwriting(t *testing.T) {
	put := func(t *testing.T, r *gin.Engine, groupID uint, slots, eff string) {
		t.Helper()
		body := fmt.Sprintf(`{"slots":%s}`, slots)
		if eff != "" {
			body = fmt.Sprintf(`{"slots":%s,"effective_date":"%s"}`, slots, eff)
		}
		if w := doPending(t, r, "PUT", fmt.Sprintf("/groups/%d/schedule/me", groupID), body); w.Code != http.StatusOK {
			t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
		}
	}

	t.Run("an immediate edit is not undone by an earlier-saved future change", func(t *testing.T) {
		db, user, group := setupPendingTest(t)
		db.Create(&models.ShiftSlot{UserID: user.ID, GroupID: group.ID, DayOfWeek: 2, Hour: 9, Cadence: "weekly"})
		r := pendingScheduleRouter(db, user.ID, false)
		// Plan: add Thu 11 in 10 days. Then, today: drop Tue 9.
		put(t, r, group.ID, `[{"day_of_week":2,"hour":9},{"day_of_week":4,"hour":11}]`, dateOffset(10).Format(scheduleDateLayout))
		put(t, r, group.ID, `[]`, "")
		got := effectiveKeys(t, db, user.ID, group.ID, dateOffset(10))
		if len(got) != 1 || got[[2]int{4, 11}] != "weekly" {
			t.Errorf("expected only Thu 11 from day 10, got %v", got)
		}
	})

	t.Run("future changes on different dates both apply, and cancelling one keeps the other", func(t *testing.T) {
		db, user, group := setupPendingTest(t)
		r := pendingScheduleRouter(db, user.ID, false)
		put(t, r, group.ID, `[{"day_of_week":1,"hour":9}]`, dateOffset(5).Format(scheduleDateLayout))
		// The day-10 save starts from the schedule in force then (Mon 9).
		put(t, r, group.ID, `[{"day_of_week":1,"hour":9},{"day_of_week":2,"hour":9}]`, dateOffset(10).Format(scheduleDateLayout))
		if got := effectiveKeys(t, db, user.ID, group.ID, dateOffset(10)); len(got) != 2 {
			t.Errorf("expected Mon 9 and Tue 9 from day 10, got %v", got)
		}
		if got := effectiveKeys(t, db, user.ID, group.ID, dateOffset(6)); len(got) != 1 || got[[2]int{1, 9}] == "" {
			t.Errorf("expected only Mon 9 on day 6, got %v", got)
		}

		var first models.PendingScheduleChange
		db.Where("user_id = ? AND effective_date = ?", user.ID, dateOffset(5)).First(&first)
		if w := doPending(t, r, "DELETE", fmt.Sprintf("/groups/%d/schedule/me/pending/%d", group.ID, first.ID), ""); w.Code != http.StatusOK {
			t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
		}
		if got := effectiveKeys(t, db, user.ID, group.ID, dateOffset(10)); len(got) != 1 || got[[2]int{2, 9}] == "" {
			t.Errorf("expected only Tue 9 after cancelling the first change, got %v", got)
		}
	})

	t.Run("a future save that matches the current schedule stores nothing", func(t *testing.T) {
		db, user, group := setupPendingTest(t)
		db.Create(&models.ShiftSlot{UserID: user.ID, GroupID: group.ID, DayOfWeek: 2, Hour: 9, Cadence: "weekly"})
		r := pendingScheduleRouter(db, user.ID, false)
		w := doPending(t, r, "PUT", fmt.Sprintf("/groups/%d/schedule/me", group.ID),
			fmt.Sprintf(`{"slots":[{"day_of_week":2,"hour":9}],"effective_date":"%s"}`, dateOffset(3).Format(scheduleDateLayout)))
		if w.Code != http.StatusOK || strings.Contains(w.Body.String(), "pending_change") {
			t.Errorf("expected 200 without pending_change, got %d: %s", w.Code, w.Body.String())
		}
		if countPending(db, user.ID, group.ID) != 0 {
			t.Error("expected no pending change")
		}
	})
}

func TestCancelPendingChange_CancelsCoverageRequestsOnItsAddedSlot(t *testing.T) {
	db, user, group := setupPendingTest(t)
	// A Thursday at least two days out, with the change taking effect the day before.
	thu, _ := time.Parse(scheduleDateLayout, nextWeekday(time.Thursday))
	if thu.AddDate(0, 0, -1).Before(dateOffset(1)) {
		thu = thu.AddDate(0, 0, 7)
	}
	change := models.PendingScheduleChange{UserID: user.ID, GroupID: group.ID, EffectiveDate: thu.AddDate(0, 0, -1), CreatedByUserID: user.ID,
		Added: []models.PendingScheduleSlot{{DayOfWeek: 4, Hour: 11, Cadence: "weekly"}}}
	db.Create(&change)
	req := createOpenCoverageRequest(t, db, group.ID, user.ID, 4, 11, thu)

	r := pendingScheduleRouter(db, user.ID, false)
	if w := doPending(t, r, "DELETE", fmt.Sprintf("/groups/%d/schedule/me/pending/%d", group.ID, change.ID), ""); w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	var reloaded models.ShiftCoverageRequest
	db.First(&reloaded, req.ID)
	if reloaded.Status != models.CoverageRequestCancelled {
		t.Errorf("expected the request on the cancelled shift to be cancelled, got %s", reloaded.Status)
	}
}

func TestConflictChecksUseScheduleInForceOnDate(t *testing.T) {
	db, user, group := setupPendingTest(t)
	before := dateOffset(0)
	after := dateOffset(14)
	dow := int(before.Weekday())
	// Current: dow 10:00. From day 7: adds dow 9:00, drops dow 10:00.
	db.Create(&models.ShiftSlot{UserID: user.ID, GroupID: group.ID, DayOfWeek: dow, Hour: 10, Cadence: "weekly"})
	db.Create(&models.PendingScheduleChange{
		UserID: user.ID, GroupID: group.ID, EffectiveDate: dateOffset(7), CreatedByUserID: user.ID,
		Added:   []models.PendingScheduleSlot{{DayOfWeek: dow, Hour: 9, Cadence: "weekly"}},
		Removed: []models.PendingScheduleSlot{{DayOfWeek: dow, Hour: 10, Cadence: "weekly"}},
	})

	cases := []struct {
		name string
		date time.Time
		hour int
		want bool
	}{
		{"pending add not yet in force", before, 9, false},
		{"pending add in force", after, 9, true},
		{"current slot before its drop", before, 10, true},
		{"current slot after its drop", after, 10, false},
	}
	commitments, claimKeys, err := loadUserConflictKeys(db, user.ID)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range cases {
		got, err := hasConflictingCommitment(db, user.ID, tc.date, tc.hour)
		if err != nil {
			t.Fatal(err)
		}
		if got != tc.want {
			t.Errorf("%s: hasConflictingCommitment = %v, want %v", tc.name, got, tc.want)
		}
		req := models.ShiftCoverageRequest{RequestedByUserID: user.ID + 100, Date: tc.date, Hour: tc.hour}
		if claimable := isRequestClaimableGiven(req, user.ID, commitments, claimKeys); claimable == tc.want {
			t.Errorf("%s: isRequestClaimableGiven = %v, want %v", tc.name, claimable, !tc.want)
		}
	}
}

func TestSave_AppliesDueChangeBeforeNewerSave(t *testing.T) {
	db, user, group := setupPendingTest(t)
	// A change due today that the sweep hasn't applied yet.
	db.Create(&models.PendingScheduleChange{
		UserID: user.ID, GroupID: group.ID, EffectiveDate: testToday(), CreatedByUserID: user.ID,
		Added:   []models.PendingScheduleSlot{{DayOfWeek: 1, Hour: 9, Cadence: "weekly"}},
		Removed: []models.PendingScheduleSlot{},
	})
	r := pendingScheduleRouter(db, user.ID, false)
	w := doPending(t, r, "PUT", fmt.Sprintf("/groups/%d/schedule/me", group.ID),
		`{"slots":[{"day_of_week":2,"hour":10}]}`)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	if countPending(db, user.ID, group.ID) != 0 {
		t.Error("expected the due change to be consumed by the save")
	}
	// A later sweep must not re-add Monday 9:00 over the newer save.
	if err := applyDueScheduleChanges(db, nil); err != nil {
		t.Fatal(err)
	}
	var slots []models.ShiftSlot
	db.Where("user_id = ? AND group_id = ?", user.ID, group.ID).Find(&slots)
	if len(slots) != 1 || slots[0].DayOfWeek != 2 || slots[0].Hour != 10 {
		t.Errorf("expected only the newer save's Tuesday 10:00 slot, got %+v", slots)
	}
}

// An earlier pending change can be undone from a later date: the later save
// is diffed against the schedule in force before it, not the current one.
func TestSavePendingChange_UndoesEarlierPendingChangeFromLaterDate(t *testing.T) {
	db, user, group := setupPendingTest(t)
	db.Create(&models.ShiftSlot{UserID: user.ID, GroupID: group.ID, DayOfWeek: 2, Hour: 9, Cadence: "weekly"})
	r := pendingScheduleRouter(db, user.ID, false)
	d1 := dateOffset(5).Format(scheduleDateLayout)
	d2 := dateOffset(10).Format(scheduleDateLayout)
	for _, body := range []string{
		fmt.Sprintf(`{"slots":[],"effective_date":"%s"}`, d1),
		fmt.Sprintf(`{"slots":[{"day_of_week":2,"hour":9}],"effective_date":"%s"}`, d2),
	} {
		w := doPending(t, r, "PUT", fmt.Sprintf("/groups/%d/schedule/me", group.ID), body)
		if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "pending_change") {
			t.Fatalf("expected 200 with pending_change, got %d: %s", w.Code, w.Body.String())
		}
	}
	if got := effectiveKeys(t, db, user.ID, group.ID, dateOffset(7)); len(got) != 0 {
		t.Errorf("expected no slots between the two dates, got %v", got)
	}
	if got := effectiveKeys(t, db, user.ID, group.ID, dateOffset(10)); len(got) != 1 || got[[2]int{2, 9}] != "weekly" {
		t.Errorf("expected Tue 9 back from day 10, got %v", got)
	}
}

func TestGetMySchedule_DateShowsScheduleInForceThen(t *testing.T) {
	db, user, group := setupPendingTest(t)
	db.Create(&models.ShiftSlot{UserID: user.ID, GroupID: group.ID, DayOfWeek: 2, Hour: 9, Cadence: "weekly"})
	db.Create(&models.PendingScheduleChange{UserID: user.ID, GroupID: group.ID, EffectiveDate: dateOffset(5), CreatedByUserID: user.ID,
		Added:   []models.PendingScheduleSlot{{DayOfWeek: 4, Hour: 11, Cadence: "weekly"}},
		Removed: []models.PendingScheduleSlot{{DayOfWeek: 2, Hour: 9, Cadence: "weekly"}}})
	r := pendingScheduleRouter(db, user.ID, false)
	cases := []struct {
		query string
		want  scheduleSlotResponse
	}{
		{"", scheduleSlotResponse{DayOfWeek: 2, Hour: 9, Cadence: "weekly"}},
		{"?date=" + dateOffset(-3).Format(scheduleDateLayout), scheduleSlotResponse{DayOfWeek: 2, Hour: 9, Cadence: "weekly"}},
		{"?date=" + dateOffset(5).Format(scheduleDateLayout), scheduleSlotResponse{DayOfWeek: 4, Hour: 11, Cadence: "weekly"}},
	}
	for _, tc := range cases {
		w := doPending(t, r, "GET", fmt.Sprintf("/groups/%d/schedule/me%s", group.ID, tc.query), "")
		if w.Code != http.StatusOK {
			t.Fatalf("%q: expected 200, got %d: %s", tc.query, w.Code, w.Body.String())
		}
		var resp struct {
			Slots []scheduleSlotResponse `json:"slots"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
			t.Fatal(err)
		}
		if len(resp.Slots) != 1 || resp.Slots[0] != tc.want {
			t.Errorf("%q: expected %+v, got %+v", tc.query, tc.want, resp.Slots)
		}
	}
	if w := doPending(t, r, "GET", fmt.Sprintf("/groups/%d/schedule/me?date=soon", group.ID), ""); w.Code != http.StatusBadRequest {
		t.Errorf("expected 400 for a malformed date, got %d", w.Code)
	}
}

// A claim the layered conflict check allowed (the volunteer's own slot is
// dropped by a pending change before the claim's date) must survive an
// immediate save that keeps that slot for now.
func TestImmediateSave_KeepsClaimOnSlotDroppedByPendingChange(t *testing.T) {
	db, user, group := setupPendingTest(t)
	other := CreateTestUser(t, db, "vol2", "vol2@test.com", "password123", false)
	AddUserToGroupWithAdmin(t, db, other.ID, group.ID, false)
	claimDate := dateOffset(14)
	dow := int(claimDate.Weekday())
	db.Create(&models.ShiftSlot{UserID: user.ID, GroupID: group.ID, DayOfWeek: dow, Hour: 10, Cadence: "weekly"})
	db.Create(&models.PendingScheduleChange{UserID: user.ID, GroupID: group.ID, EffectiveDate: dateOffset(7), CreatedByUserID: user.ID,
		Added: []models.PendingScheduleSlot{}, Removed: []models.PendingScheduleSlot{{DayOfWeek: dow, Hour: 10, Cadence: "weekly"}}})
	claim := createOpenCoverageRequest(t, db, group.ID, other.ID, dow, 10, claimDate)
	db.Model(claim).Updates(map[string]interface{}{"status": models.CoverageRequestClaimed, "claimed_by_user_id": user.ID})

	r := pendingScheduleRouter(db, user.ID, false)
	w := doPending(t, r, "PUT", fmt.Sprintf("/groups/%d/schedule/me", group.ID),
		fmt.Sprintf(`{"slots":[{"day_of_week":%d,"hour":10},{"day_of_week":%d,"hour":12}]}`, dow, (dow+1)%7))
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	var reloaded models.ShiftCoverageRequest
	db.First(&reloaded, claim.ID)
	if reloaded.Status != models.CoverageRequestClaimed {
		t.Errorf("expected the claim to stay claimed, got %s", reloaded.Status)
	}

	// Cancelling the drop puts the slot back on the claim's date, so the
	// claim is redundant once the next schedule change runs.
	w = doPending(t, r, "PUT", fmt.Sprintf("/groups/%d/schedule/me", group.ID),
		fmt.Sprintf(`{"slots":[{"day_of_week":%d,"hour":10}],"effective_date":"%s"}`, dow, dateOffset(7).Format(scheduleDateLayout)))
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	db.First(&reloaded, claim.ID)
	if reloaded.Status != models.CoverageRequestCancelled {
		t.Errorf("expected the claim to be cancelled once the slot is back on its date, got %s", reloaded.Status)
	}
}

// A due change that fails to apply must not take down reads.
func TestReads_SurviveAFailedDueChange(t *testing.T) {
	db, user, group := setupPendingTest(t)
	db.Create(&models.ShiftSlot{UserID: user.ID, GroupID: group.ID, DayOfWeek: 2, Hour: 9, Cadence: "weekly"})
	db.Create(&models.PendingScheduleChange{UserID: user.ID, GroupID: group.ID, EffectiveDate: testToday(), CreatedByUserID: user.ID,
		Added: []models.PendingScheduleSlot{{DayOfWeek: 4, Hour: 11, Cadence: "weekly"}}, Removed: []models.PendingScheduleSlot{}})
	if err := db.Callback().Create().Before("gorm:create").Register("test:fail_shift_slots", func(tx *gorm.DB) {
		if tx.Statement.Table == "shift_slots" {
			_ = tx.AddError(fmt.Errorf("simulated failure"))
		}
	}); err != nil {
		t.Fatal(err)
	}

	r := pendingScheduleRouter(db, user.ID, false)
	for _, path := range []string{
		fmt.Sprintf("/groups/%d/schedule/overview", group.ID),
		fmt.Sprintf("/groups/%d/schedule/me", group.ID),
		fmt.Sprintf("/groups/%d/schedule/me/pending", group.ID),
	} {
		if w := doPending(t, r, "GET", path, ""); w.Code != http.StatusOK {
			t.Errorf("GET %s: expected 200, got %d: %s", path, w.Code, w.Body.String())
		}
	}
	if countPending(db, user.ID, group.ID) != 1 {
		t.Error("expected the failed change to stay pending")
	}
	// The read still shows the schedule in force today, unapplied change included.
	if got := effectiveKeys(t, db, user.ID, group.ID, testToday()); len(got) != 2 {
		t.Errorf("expected Tue 9 and Thu 11 in force today, got %v", got)
	}
}

func TestScheduleToday_UsesShelterTimeZone(t *testing.T) {
	db := SetupTestDB(t)
	for _, tz := range []string{"Pacific/Kiritimati", "Pacific/Pago_Pago"} { // UTC+14, UTC-11
		loc, err := time.LoadLocation(tz)
		if err != nil {
			t.Skipf("no tzdata for %s: %v", tz, err)
		}
		y, m, d := time.Now().In(loc).Date()
		want := time.Date(y, m, d, 0, 0, 0, 0, time.UTC)

		// With no setting, SHELTER_TIMEZONE is the fallback.
		db.Where("key = ?", shelterclock.SettingKey).Delete(&models.SiteSetting{})
		t.Setenv("SHELTER_TIMEZONE", tz)
		if got := scheduleToday(db); !got.Equal(want) {
			t.Errorf("%s via SHELTER_TIMEZONE: scheduleToday = %s, want %s", tz, got, want)
		}

		// The site setting wins over the env var.
		t.Setenv("SHELTER_TIMEZONE", "UTC")
		db.Create(&models.SiteSetting{Key: shelterclock.SettingKey, Value: tz})
		if got := scheduleToday(db); !got.Equal(want) {
			t.Errorf("%s via setting: scheduleToday = %s, want %s", tz, got, want)
		}
	}
}

// Cancelling a pending drop puts the slot back on later dates, so a claim
// made there on the strength of the drop is now redundant.
func TestCancelPendingChange_CancelsClaimsMadeRedundant(t *testing.T) {
	db, user, group := setupPendingTest(t)
	other := CreateTestUser(t, db, "vol2", "vol2@test.com", "password123", false)
	AddUserToGroupWithAdmin(t, db, other.ID, group.ID, false)
	claimDate := dateOffset(14)
	dow := int(claimDate.Weekday())
	db.Create(&models.ShiftSlot{UserID: user.ID, GroupID: group.ID, DayOfWeek: dow, Hour: 10, Cadence: "weekly"})
	change := models.PendingScheduleChange{UserID: user.ID, GroupID: group.ID, EffectiveDate: dateOffset(7), CreatedByUserID: user.ID,
		Added: []models.PendingScheduleSlot{}, Removed: []models.PendingScheduleSlot{{DayOfWeek: dow, Hour: 10, Cadence: "weekly"}}}
	db.Create(&change)
	claim := createOpenCoverageRequest(t, db, group.ID, other.ID, dow, 10, claimDate)
	db.Model(claim).Updates(map[string]interface{}{"status": models.CoverageRequestClaimed, "claimed_by_user_id": user.ID})

	r := pendingScheduleRouter(db, user.ID, false)
	if w := doPending(t, r, "DELETE", fmt.Sprintf("/groups/%d/schedule/me/pending/%d", group.ID, change.ID), ""); w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	var reloaded models.ShiftCoverageRequest
	db.First(&reloaded, claim.ID)
	if reloaded.Status != models.CoverageRequestCancelled {
		t.Errorf("expected the now-redundant claim to be cancelled, got %s", reloaded.Status)
	}
}
