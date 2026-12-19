package handlers

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"sort"
	"strconv"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/logging"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/middleware"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"gorm.io/gorm"
)

// Future-dated schedule changes. A schedule save (PUT .../schedule/me or
// .../schedule/:userId) with an effective_date after today is stored as a
// PendingScheduleChange snapshot instead of replacing ShiftSlot rows. The
// snapshot is applied - through replaceGroupScheduleForUser, so orphaned
// coverage requests are still cancelled - by StartPendingScheduleSweep once
// the date arrives, or sooner when the user's schedule is next read.

const scheduleDateLayout = "2006-01-02"

var errPastEffectiveDate = errors.New("effective_date cannot be in the past")

// todayUTC is today's date at UTC midnight, the same "today" the coverage
// request handlers use.
func todayUTC() time.Time {
	return time.Now().UTC().Truncate(24 * time.Hour)
}

// parseEffectiveDate parses an optional YYYY-MM-DD effective date. Blank or
// today means "apply now" (future=false). A past date is rejected.
func parseEffectiveDate(raw string) (date time.Time, future bool, err error) {
	today := todayUTC()
	if raw == "" {
		return today, false, nil
	}
	parsed, err := time.Parse(scheduleDateLayout, raw)
	if err != nil {
		return time.Time{}, false, errors.New("effective_date must be in YYYY-MM-DD format")
	}
	if parsed.Before(today) {
		return time.Time{}, false, errPastEffectiveDate
	}
	return parsed, parsed.After(today), nil
}

func toPendingSlots(slots []scheduleSlotInput) []models.PendingScheduleSlot {
	out := make([]models.PendingScheduleSlot, 0, len(slots))
	for _, s := range slots {
		out = append(out, models.PendingScheduleSlot{DayOfWeek: s.DayOfWeek, Hour: s.Hour, Cadence: s.Cadence})
	}
	return out
}

func pendingToInputs(slots []models.PendingScheduleSlot) []scheduleSlotInput {
	out := make([]scheduleSlotInput, 0, len(slots))
	for _, s := range slots {
		out = append(out, scheduleSlotInput{DayOfWeek: s.DayOfWeek, Hour: s.Hour, Cadence: s.Cadence})
	}
	return out
}

func shiftSlotsToInputs(slots []models.ShiftSlot) []scheduleSlotInput {
	out := make([]scheduleSlotInput, 0, len(slots))
	for _, s := range slots {
		out = append(out, scheduleSlotInput{DayOfWeek: s.DayOfWeek, Hour: s.Hour, Cadence: s.Cadence})
	}
	return out
}

// latestDueChange returns the change with the latest EffectiveDate on or
// before date, or nil. changes must be sorted by EffectiveDate ascending.
func latestDueChange(changes []models.PendingScheduleChange, date time.Time) *models.PendingScheduleChange {
	var due *models.PendingScheduleChange
	for i := range changes {
		if changes[i].EffectiveDate.After(date) {
			break
		}
		due = &changes[i]
	}
	return due
}

// effectiveSlotsForDate returns the slots userID has in groupID on date:
// the latest pending change due by then if there is one, otherwise the
// current ShiftSlot rows.
func effectiveSlotsForDate(tx *gorm.DB, userID, groupID uint, date time.Time) ([]scheduleSlotInput, error) {
	var change models.PendingScheduleChange
	err := tx.Where("user_id = ? AND group_id = ? AND effective_date <= ?", userID, groupID, date).
		Order("effective_date DESC").First(&change).Error
	if err == nil {
		return pendingToInputs(change.Slots), nil
	}
	if !errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, err
	}
	var slots []models.ShiftSlot
	if err := tx.Where("user_id = ? AND group_id = ?", userID, groupID).Find(&slots).Error; err != nil {
		return nil, err
	}
	return shiftSlotsToInputs(slots), nil
}

// hasEffectiveSlot reports whether userID's schedule in groupID on date
// (see effectiveSlotsForDate) has a slot at date's weekday and hour that is
// active that week.
func hasEffectiveSlot(tx *gorm.DB, userID, groupID uint, date time.Time, hour int) (bool, error) {
	slots, err := effectiveSlotsForDate(tx, userID, groupID, date)
	if err != nil {
		return false, err
	}
	for _, s := range slots {
		if s.DayOfWeek == int(date.Weekday()) && s.Hour == hour && slotActiveForWeek(s.Cadence, weekStartOf(date)) {
			return true, nil
		}
	}
	return false, nil
}

// savePendingScheduleChange stores slots as userID's schedule in groupID
// from date onward, replacing any pending change already set for that same
// date. Coverage requests the user made that no longer match their
// schedule on their date are cancelled, just as an immediate save does.
func savePendingScheduleChange(db *gorm.DB, userID, groupID, createdBy uint, date time.Time, slots []scheduleSlotInput) (models.PendingScheduleChange, error) {
	change := models.PendingScheduleChange{
		UserID:          userID,
		GroupID:         groupID,
		EffectiveDate:   date,
		Slots:           toPendingSlots(slots),
		CreatedByUserID: createdBy,
	}
	err := db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("user_id = ? AND group_id = ? AND effective_date = ?", userID, groupID, date).
			Delete(&models.PendingScheduleChange{}).Error; err != nil {
			return err
		}
		if err := tx.Create(&change).Error; err != nil {
			return err
		}
		return cancelOrphanedRequesterCoverageRequests(tx, userID, groupID)
	})
	return change, err
}

// applyPendingScheduleChange makes change the user's current schedule and
// deletes it. Deleting first, and skipping when nothing was deleted, makes
// this safe when two replicas' sweeps pick up the same row.
func applyPendingScheduleChange(db *gorm.DB, change models.PendingScheduleChange) error {
	return db.Transaction(func(tx *gorm.DB) error {
		res := tx.Delete(&models.PendingScheduleChange{}, change.ID)
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected == 0 {
			return nil
		}
		_, err := replaceGroupScheduleForUser(tx, change.UserID, change.GroupID, pendingToInputs(change.Slots))
		return err
	})
}

// applyDueScheduleChanges applies every pending change whose date has
// arrived, oldest first so the latest one wins. scope narrows the query
// (e.g. to one user or group); nil means all.
func applyDueScheduleChanges(db *gorm.DB, scope func(*gorm.DB) *gorm.DB) error {
	q := db.Where("effective_date <= ?", todayUTC())
	if scope != nil {
		q = scope(q)
	}
	var due []models.PendingScheduleChange
	if err := q.Order("effective_date, id").Find(&due).Error; err != nil {
		return err
	}
	for _, change := range due {
		if err := applyPendingScheduleChange(db, change); err != nil {
			return err
		}
	}
	return nil
}

func scopeUserGroup(userID uint, groupID string) func(*gorm.DB) *gorm.DB {
	return func(q *gorm.DB) *gorm.DB { return q.Where("user_id = ? AND group_id = ?", userID, groupID) }
}

func scopeGroup(groupID string) func(*gorm.DB) *gorm.DB {
	return func(q *gorm.DB) *gorm.DB { return q.Where("group_id = ?", groupID) }
}

const pendingScheduleSweepStopTimeout = 10 * time.Second

// StartPendingScheduleSweep applies due pending schedule changes every
// interval (and once at start-up). Returns a stop func that waits for an
// in-flight sweep to finish, up to pendingScheduleSweepStopTimeout.
func StartPendingScheduleSweep(db *gorm.DB, interval time.Duration) (stop func()) {
	ticker := time.NewTicker(interval)
	done := make(chan struct{})
	finished := make(chan struct{})
	sweep := func() {
		if err := applyDueScheduleChanges(db.WithContext(context.Background()), nil); err != nil {
			logging.Warn(fmt.Sprintf("Pending schedule sweep failed: %v", err))
		}
	}

	go func() {
		defer close(finished)
		sweep()
		for {
			select {
			case <-ticker.C:
				sweep()
			case <-done:
				ticker.Stop()
				return
			}
		}
	}()

	var once sync.Once
	return func() {
		once.Do(func() { close(done) })
		select {
		case <-finished:
		case <-time.After(pendingScheduleSweepStopTimeout):
			logging.Warn(fmt.Sprintf("Pending schedule sweep did not stop within %s of shutdown signal; proceeding with shutdown anyway", pendingScheduleSweepStopTimeout))
		}
	}
}

// pendingScheduleChangeResponse is one upcoming change. Added and Removed
// compare it with the schedule in force the day before it takes effect
// (current slots, or the previous pending change), so the UI can show a
// short "what changes" summary.
type pendingScheduleChangeResponse struct {
	ID              uint                   `json:"id"`
	EffectiveDate   string                 `json:"effective_date"`
	Slots           []scheduleSlotResponse `json:"slots"`
	Added           []scheduleSlotResponse `json:"added"`
	Removed         []scheduleSlotResponse `json:"removed"`
	CreatedByUserID uint                   `json:"created_by_user_id"`
}

type slotTriple struct {
	DayOfWeek int
	Hour      int
	Cadence   string
}

func diffSlots(before, after []scheduleSlotInput) (added, removed []scheduleSlotResponse) {
	beforeSet := make(map[slotTriple]bool, len(before))
	for _, s := range before {
		beforeSet[slotTriple(s)] = true
	}
	afterSet := make(map[slotTriple]bool, len(after))
	for _, s := range after {
		afterSet[slotTriple(s)] = true
	}
	added = make([]scheduleSlotResponse, 0)
	removed = make([]scheduleSlotResponse, 0)
	for _, s := range after {
		if !beforeSet[slotTriple(s)] {
			added = append(added, scheduleSlotResponse(s))
		}
	}
	for _, s := range before {
		if !afterSet[slotTriple(s)] {
			removed = append(removed, scheduleSlotResponse(s))
		}
	}
	sortSlotResponses(added)
	sortSlotResponses(removed)
	return added, removed
}

func sortSlotResponses(s []scheduleSlotResponse) {
	sort.Slice(s, func(i, j int) bool {
		if s[i].DayOfWeek != s[j].DayOfWeek {
			return s[i].DayOfWeek < s[j].DayOfWeek
		}
		return s[i].Hour < s[j].Hour
	})
}

// listPendingScheduleChanges returns userID's upcoming changes in groupID,
// soonest first, each diffed against the schedule before it.
func listPendingScheduleChanges(db *gorm.DB, userID uint, groupID string) ([]pendingScheduleChangeResponse, error) {
	var current []models.ShiftSlot
	if err := db.Where("user_id = ? AND group_id = ?", userID, groupID).Find(&current).Error; err != nil {
		return nil, err
	}
	var changes []models.PendingScheduleChange
	if err := db.Where("user_id = ? AND group_id = ?", userID, groupID).
		Order("effective_date").Find(&changes).Error; err != nil {
		return nil, err
	}
	out := make([]pendingScheduleChangeResponse, 0, len(changes))
	prev := shiftSlotsToInputs(current)
	for _, ch := range changes {
		next := pendingToInputs(ch.Slots)
		added, removed := diffSlots(prev, next)
		slots := make([]scheduleSlotResponse, 0, len(next))
		for _, s := range next {
			slots = append(slots, scheduleSlotResponse(s))
		}
		sortSlotResponses(slots)
		out = append(out, pendingScheduleChangeResponse{
			ID:              ch.ID,
			EffectiveDate:   ch.EffectiveDate.Format(scheduleDateLayout),
			Slots:           slots,
			Added:           added,
			Removed:         removed,
			CreatedByUserID: ch.CreatedByUserID,
		})
		prev = next
	}
	return out, nil
}

// saveScheduleRequest is the shared tail of UpdateMySchedule and
// UpdateMemberSchedule once access has been checked: validate, then either
// replace the schedule now or store a pending change for a future date.
func saveScheduleRequest(c *gin.Context, db *gorm.DB, targetUserID, groupID uint) {
	var req updateScheduleRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid request body"})
		return
	}
	if err := validateScheduleSlots(req.Slots); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	date, future, err := parseEffectiveDate(req.EffectiveDate)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	if !future {
		slots, err := replaceGroupScheduleForUser(db, targetUserID, groupID, req.Slots)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to update schedule"})
			return
		}
		c.JSON(http.StatusOK, gin.H{"slots": toScheduleSlotResponses(slots)})
		return
	}

	callerID, _ := middleware.GetUserID(c)
	change, err := savePendingScheduleChange(db, targetUserID, groupID, callerID, date, req.Slots)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to save scheduled change"})
		return
	}
	var current []models.ShiftSlot
	if err := db.Where("user_id = ? AND group_id = ?", targetUserID, groupID).
		Order("day_of_week, hour").Find(&current).Error; err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to fetch schedule"})
		return
	}
	c.JSON(http.StatusOK, gin.H{
		"slots": toScheduleSlotResponses(current),
		"pending_change": gin.H{
			"id":             change.ID,
			"effective_date": change.EffectiveDate.Format(scheduleDateLayout),
		},
	})
}

// cancelPendingChange deletes change changeID if it belongs to userID in
// groupID, writing the response either way.
func cancelPendingChange(c *gin.Context, db *gorm.DB, userID uint, groupID string) {
	changeID, err := strconv.ParseUint(c.Param("changeId"), 10, 32)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid change ID"})
		return
	}
	res := db.Where("id = ? AND user_id = ? AND group_id = ?", changeID, userID, groupID).
		Delete(&models.PendingScheduleChange{})
	if res.Error != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to cancel scheduled change"})
		return
	}
	if res.RowsAffected == 0 {
		c.JSON(http.StatusNotFound, gin.H{"error": "Scheduled change not found"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"message": "Scheduled change cancelled"})
}

// requireMemberTarget parses :userId and checks that user is in the group.
// Writes the error response and returns false on failure.
func requireMemberTarget(c *gin.Context, db *gorm.DB, groupID string) (uint, bool) {
	targetUserID, err := strconv.ParseUint(c.Param("userId"), 10, 32)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid user ID"})
		return 0, false
	}
	var membership models.UserGroup
	if err := db.Where("user_id = ? AND group_id = ?", targetUserID, groupID).First(&membership).Error; err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "User is not a member of this group"})
		return 0, false
	}
	return uint(targetUserID), true
}

// ListMyPendingScheduleChanges returns the caller's upcoming schedule
// changes in the group. Requires group membership (or site admin).
func ListMyPendingScheduleChanges(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		groupIDParam := c.Param("id")
		userID, _ := c.Get("user_id")
		isAdmin, _ := c.Get("is_admin")
		if !checkGroupAccess(db, userID, isAdmin, groupIDParam) {
			c.JSON(http.StatusForbidden, gin.H{"error": "Access denied"})
			return
		}
		if !requireSchedulingEnabled(c, db, groupIDParam) {
			return
		}
		callerID, ok := middleware.GetUserID(c)
		if !ok {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "User context not found"})
			return
		}
		if err := applyDueScheduleChanges(db, scopeUserGroup(callerID, groupIDParam)); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to fetch scheduled changes"})
			return
		}
		changes, err := listPendingScheduleChanges(db, callerID, groupIDParam)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to fetch scheduled changes"})
			return
		}
		c.JSON(http.StatusOK, gin.H{"changes": changes})
	}
}

// CancelMyPendingScheduleChange deletes one of the caller's upcoming
// schedule changes. Requires group membership (or site admin).
func CancelMyPendingScheduleChange(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		groupIDParam := c.Param("id")
		userID, _ := c.Get("user_id")
		isAdmin, _ := c.Get("is_admin")
		if !checkGroupAccess(db, userID, isAdmin, groupIDParam) {
			c.JSON(http.StatusForbidden, gin.H{"error": "Access denied"})
			return
		}
		if !requireSchedulingEnabled(c, db, groupIDParam) {
			return
		}
		callerID, ok := middleware.GetUserID(c)
		if !ok {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "User context not found"})
			return
		}
		cancelPendingChange(c, db, callerID, groupIDParam)
	}
}

// ListMemberPendingScheduleChanges returns a member's upcoming schedule
// changes. Requires group admin or site admin.
func ListMemberPendingScheduleChanges(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		groupIDParam := c.Param("id")
		userID, _ := c.Get("user_id")
		isAdmin, _ := c.Get("is_admin")
		if !checkGroupAdminAccess(db, userID, isAdmin, groupIDParam) {
			c.JSON(http.StatusForbidden, gin.H{"error": "Admin access required"})
			return
		}
		if !requireSchedulingEnabled(c, db, groupIDParam) {
			return
		}
		targetUserID, ok := requireMemberTarget(c, db, groupIDParam)
		if !ok {
			return
		}
		if err := applyDueScheduleChanges(db, scopeUserGroup(targetUserID, groupIDParam)); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to fetch scheduled changes"})
			return
		}
		changes, err := listPendingScheduleChanges(db, targetUserID, groupIDParam)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to fetch scheduled changes"})
			return
		}
		c.JSON(http.StatusOK, gin.H{"changes": changes})
	}
}

// CancelMemberPendingScheduleChange deletes one of a member's upcoming
// schedule changes. Requires group admin or site admin.
func CancelMemberPendingScheduleChange(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		groupIDParam := c.Param("id")
		userID, _ := c.Get("user_id")
		isAdmin, _ := c.Get("is_admin")
		if !checkGroupAdminAccess(db, userID, isAdmin, groupIDParam) {
			c.JSON(http.StatusForbidden, gin.H{"error": "Admin access required"})
			return
		}
		if !requireSchedulingEnabled(c, db, groupIDParam) {
			return
		}
		targetUserID, ok := requireMemberTarget(c, db, groupIDParam)
		if !ok {
			return
		}
		cancelPendingChange(c, db, targetUserID, groupIDParam)
	}
}
