package handlers

import (
	"fmt"
	"net/http"
	"sort"
	"strconv"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/authz"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/middleware"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/shelterclock"
	"gorm.io/gorm"
)

const (
	defaultUpcomingWeeks = 4
	// maxUpcomingWeeks reaches as far as cover can be requested
	// (maxEffectiveDateDays), so no request is out of its owner's sight.
	maxUpcomingWeeks = 53
)

// shiftCovered is the Status of a shift of the caller's that someone else has
// taken. The roster shows that person instead, as RosterCovering.
const shiftCovered = "covered"

// upcomingShift is one dated hour of the caller's own schedule.
type upcomingShift struct {
	Date    string `json:"date"`
	Hour    int    `json:"hour"`
	Cadence string `json:"cadence,omitempty"`
	Status  string `json:"status"` // normal | needs_coverage | covering | covered
	// Of the request behind any status but normal.
	Priority          string         `json:"priority,omitempty"`
	CoverageRequestID *uint          `json:"coverage_request_id,omitempty"`
	CoveringFor       *models.Author `json:"covering_for,omitempty"`
	// Absent for a covered shift if that account was deleted.
	CoveredBy *models.Author `json:"covered_by,omitempty"`
}

// GetMyUpcomingShifts returns the caller's own hours in the group by date, from
// today at the shelter: regular shifts, those they asked cover for, those
// someone covers for them, and those they cover for others. ?weeks= says how far
// ahead. Requires group membership (or site admin).
func GetMyUpcomingShifts(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		groupIDParam := c.Param("id")

		if !callerCan(c, db, authz.ManageOwnSchedule, groupIDParam) {
			c.JSON(http.StatusForbidden, gin.H{"error": "Access denied"})
			return
		}
		if !requireSchedulingEnabled(c, db, groupIDParam) {
			return
		}

		userID, ok := middleware.GetUserID(c)
		if !ok {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "User context not found"})
			return
		}

		weeks := defaultUpcomingWeeks
		if raw := c.Query("weeks"); raw != "" {
			parsed, err := strconv.Atoi(raw)
			if err != nil || parsed < 1 || parsed > maxUpcomingWeeks {
				c.JSON(http.StatusBadRequest, gin.H{"error": fmt.Sprintf("weeks must be between 1 and %d", maxUpcomingWeeks)})
				return
			}
			weeks = parsed
		}

		applyDueBeforeRead(db, scopeUserGroup(userID, groupIDParam))

		groupID, _ := authz.ParseGroupID(groupIDParam) // callerCan rejected anything invalid
		from := shelterclock.Today(shelterclock.Location(db))
		through := from.AddDate(0, 0, weeks*7-1)
		roster, err := ScheduleRoster(db, groupID, userID, from, through)
		if err != nil {
			middleware.GetLogger(c).Error("Failed to fetch upcoming shifts", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to fetch upcoming shifts"})
			return
		}

		shifts := make([]upcomingShift, 0)
		for _, slot := range roster {
			for _, m := range slot.Members {
				shift := upcomingShift{
					Date: slot.Date, Hour: slot.Hour, Cadence: m.Cadence, Status: m.Status,
					Priority: m.Priority, CoverageRequestID: m.CoverageRequestID, CoveringFor: m.CoveringFor,
				}
				if m.UserID != userID {
					if m.CoveringFor == nil || m.CoveringFor.ID != userID {
						continue
					}
					shift.Status = shiftCovered
					shift.CoveringFor = nil
					shift.CoveredBy = &models.Author{ID: m.UserID, Username: m.Username, FirstName: m.FirstName, LastName: m.LastName}
				}
				shifts = append(shifts, shift)
			}
		}

		// The roster has nobody for a shift whose claimant's account was
		// deleted. It is still the caller's, who should know to look into it.
		var claimed []models.ShiftCoverageRequest
		if err := db.Preload("ClaimedByUser").
			Where("group_id = ? AND requested_by_user_id = ? AND date >= ? AND date <= ? AND status = ?",
				groupID, userID, from, through, models.CoverageRequestClaimed).
			Find(&claimed).Error; err != nil {
			middleware.GetLogger(c).Error("Failed to fetch covered shifts", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to fetch upcoming shifts"})
			return
		}
		for _, r := range claimed {
			if r.ClaimedByUser == nil {
				shifts = append(shifts, upcomingShift{
					Date: r.Date.Format("2006-01-02"), Hour: r.Hour, Status: shiftCovered,
					Priority: r.Priority, CoverageRequestID: &r.ID,
				})
			}
		}
		sort.SliceStable(shifts, func(i, j int) bool {
			return shifts[i].Date < shifts[j].Date || (shifts[i].Date == shifts[j].Date && shifts[i].Hour < shifts[j].Hour)
		})

		c.JSON(http.StatusOK, gin.H{"through": through.Format("2006-01-02"), "shifts": shifts})
	}
}
