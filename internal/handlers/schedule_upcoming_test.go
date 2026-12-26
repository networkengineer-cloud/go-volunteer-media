package handlers

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"gorm.io/gorm"
)

func getMyUpcomingShifts(db *gorm.DB, callerID, groupID uint, query string) *httptest.ResponseRecorder {
	gin.SetMode(gin.TestMode)
	router := gin.New()
	router.Use(func(c *gin.Context) {
		c.Set("user_id", callerID)
		c.Set("is_admin", false)
		c.Next()
	})
	router.GET("/groups/:id/schedule/me/upcoming", GetMyUpcomingShifts(db))
	w := httptest.NewRecorder()
	router.ServeHTTP(w, httptest.NewRequest(http.MethodGet, fmt.Sprintf("/groups/%d/schedule/me/upcoming%s", groupID, query), nil))
	return w
}

func upcomingShifts(t *testing.T, w *httptest.ResponseRecorder) (through string, shifts []upcomingShift) {
	t.Helper()
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d: %s", w.Code, w.Body.String())
	}
	var body struct {
		Through string          `json:"through"`
		Shifts  []upcomingShift `json:"shifts"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	return body.Through, body.Shifts
}

func TestGetMyUpcomingShifts(t *testing.T) {
	db := SetupTestDB(t)
	me, other, group := setupCoverageTestGroup(t, db) // me: Tuesdays at 10
	db.Create(&models.ShiftSlot{UserID: other.ID, GroupID: group.ID, DayOfWeek: 4, Hour: 9})

	today := testToday()
	next := func(day time.Weekday) time.Time {
		return today.AddDate(0, 0, (int(day)-int(today.Weekday())+7)%7)
	}
	tuesday, thursday := next(time.Tuesday), next(time.Thursday)
	request := func(from *models.User, date time.Time, hour int, claimant *models.User) models.ShiftCoverageRequest {
		r := models.ShiftCoverageRequest{GroupID: group.ID, RequestedByUserID: from.ID, Date: date, Hour: hour, Status: models.CoverageRequestOpen, Priority: "optional"}
		if claimant != nil {
			r.Status, r.ClaimedByUserID = models.CoverageRequestClaimed, &claimant.ID
		}
		if err := db.Create(&r).Error; err != nil {
			t.Fatal(err)
		}
		return r
	}
	asked := request(me, tuesday.AddDate(0, 0, 7), 10, nil)
	request(me, tuesday.AddDate(0, 0, 14), 10, other)
	covering := request(other, thursday, 9, me)

	through, shifts := upcomingShifts(t, getMyUpcomingShifts(db, me.ID, group.ID, ""))
	if want := today.AddDate(0, 0, 27).Format("2006-01-02"); through != want {
		t.Errorf("through = %s, want %s", through, want)
	}
	byDate := make(map[string]upcomingShift)
	for _, s := range shifts {
		byDate[s.Date] = s
	}
	if len(shifts) != 5 || len(byDate) != 5 {
		t.Fatalf("got %d shifts, want four Tuesdays and one Thursday: %+v", len(shifts), shifts)
	}
	on := func(date time.Time) upcomingShift { return byDate[date.Format("2006-01-02")] }

	if s := on(tuesday); s.Status != "normal" || s.Hour != 10 || s.CoverageRequestID != nil {
		t.Errorf("regular shift = %+v", s)
	}
	if s := on(tuesday.AddDate(0, 0, 7)); s.Status != "needs_coverage" || s.Priority != "optional" || s.CoverageRequestID == nil || *s.CoverageRequestID != asked.ID {
		t.Errorf("shift with cover asked = %+v", s)
	}
	if s := on(tuesday.AddDate(0, 0, 14)); s.Status != "covered" || s.CoveredBy == nil || s.CoveredBy.ID != other.ID || s.CoveringFor != nil {
		t.Errorf("shift someone took = %+v", s)
	}
	if s := on(thursday); s.Status != "covering" || s.CoveringFor == nil || s.CoveringFor.ID != other.ID || *s.CoverageRequestID != covering.ID {
		t.Errorf("shift I cover = %+v", s)
	}

	if _, shifts := upcomingShifts(t, getMyUpcomingShifts(db, me.ID, group.ID, "?weeks=1")); len(shifts) != 2 {
		t.Errorf("weeks=1 gave %d shifts, want 2", len(shifts))
	}
}

func TestGetMyUpcomingShifts_DeletedClaimant(t *testing.T) {
	db := SetupTestDB(t)
	me, other, group := setupCoverageTestGroup(t, db) // me: Tuesdays at 10
	today := testToday()
	tuesday := today.AddDate(0, 0, (int(time.Tuesday)-int(today.Weekday())+7)%7)
	claimed := models.ShiftCoverageRequest{GroupID: group.ID, RequestedByUserID: me.ID, Date: tuesday, Hour: 10, Status: models.CoverageRequestClaimed, ClaimedByUserID: &other.ID}
	if err := db.Create(&claimed).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Delete(other).Error; err != nil {
		t.Fatal(err)
	}

	_, shifts := upcomingShifts(t, getMyUpcomingShifts(db, me.ID, group.ID, ""))
	if len(shifts) != 4 {
		t.Fatalf("got %d shifts, want four Tuesdays: %+v", len(shifts), shifts)
	}
	if s := shifts[0]; s.Date != tuesday.Format("2006-01-02") || s.Status != "covered" || s.CoveredBy != nil {
		t.Errorf("shift taken by a deleted account = %+v", s)
	}
}

func TestGetMyUpcomingShifts_Refuses(t *testing.T) {
	db := SetupTestDB(t)
	me, _, group := setupCoverageTestGroup(t, db)
	outsider := CreateTestUser(t, db, "outsider", "outsider@example.com", "password123", false)

	if w := getMyUpcomingShifts(db, outsider.ID, group.ID, ""); w.Code != http.StatusForbidden {
		t.Errorf("outsider: status = %d, want 403", w.Code)
	}
	for _, weeks := range []string{"0", "-1", "54", "x"} {
		if w := getMyUpcomingShifts(db, me.ID, group.ID, "?weeks="+weeks); w.Code != http.StatusBadRequest {
			t.Errorf("weeks=%s: status = %d, want 400", weeks, w.Code)
		}
	}
	db.Model(group).Update("scheduling_enabled", false)
	if w := getMyUpcomingShifts(db, me.ID, group.ID, ""); w.Code != http.StatusNotFound {
		t.Errorf("scheduling off: status = %d, want 404", w.Code)
	}
}
