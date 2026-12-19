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
// PendingScheduleChange diff (what it adds and drops relative to the current
// schedule the volunteer edited) instead of replacing ShiftSlot rows. The
// schedule in force on any date is the current slots with every change due
// by then layered on top, oldest first. A change is applied - through
// replaceGroupScheduleForUser, so orphaned coverage requests are still
// cancelled - by StartPendingScheduleSweep once its date arrives, or sooner
// when the user's schedule is next read.

const scheduleDateLayout = "2006-01-02"

var errPastEffectiveDate = errors.New("effective_date cannot be in the past")

// maxEffectiveDateDays caps how far ahead a change can be planned, which
// also bounds how many pending changes one user can have per group.
const maxEffectiveDateDays = 366

var errFarEffectiveDate = fmt.Errorf("effective_date cannot be more than %d days ahead", maxEffectiveDateDays)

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
	if parsed.After(today.AddDate(0, 0, maxEffectiveDateDays)) {
		return time.Time{}, false, errFarEffectiveDate
	}
	return parsed, parsed.After(today), nil
}

func shiftSlotsToInputs(slots []models.ShiftSlot) []scheduleSlotInput {
	out := make([]scheduleSlotInput, 0, len(slots))
	for _, s := range slots {
		out = append(out, scheduleSlotInput{DayOfWeek: s.DayOfWeek, Hour: s.Hour, Cadence: s.Cadence})
	}
	return out
}

func sortSlotInputs(s []scheduleSlotInput) {
	sort.Slice(s, func(i, j int) bool {
		if s[i].DayOfWeek != s[j].DayOfWeek {
			return s[i].DayOfWeek < s[j].DayOfWeek
		}
		return s[i].Hour < s[j].Hour
	})
}

// slotDiff computes what turns before into after: Added holds slots that are
// new or have a different cadence, Removed the day/hours no longer present.
func slotDiff(before, after []scheduleSlotInput) (added, removed []models.PendingScheduleSlot) {
	beforeMap := make(map[[2]int]string, len(before))
	for _, s := range before {
		beforeMap[[2]int{s.DayOfWeek, s.Hour}] = s.Cadence
	}
	afterKeys := make(map[[2]int]bool, len(after))
	added = make([]models.PendingScheduleSlot, 0)
	removed = make([]models.PendingScheduleSlot, 0)
	for _, s := range after {
		key := [2]int{s.DayOfWeek, s.Hour}
		afterKeys[key] = true
		if cadence, ok := beforeMap[key]; !ok || cadence != s.Cadence {
			added = append(added, models.PendingScheduleSlot(s))
		}
	}
	for _, s := range before {
		if !afterKeys[[2]int{s.DayOfWeek, s.Hour}] {
			removed = append(removed, models.PendingScheduleSlot(s))
		}
	}
	return added, removed
}

// applyChangeTo returns base with change's diff applied: Removed day/hours
// cleared, then Added slots set. Sorted by day and hour.
func applyChangeTo(base []scheduleSlotInput, change models.PendingScheduleChange) []scheduleSlotInput {
	m := make(map[[2]int]string, len(base)+len(change.Added))
	for _, s := range base {
		m[[2]int{s.DayOfWeek, s.Hour}] = s.Cadence
	}
	for _, s := range change.Removed {
		delete(m, [2]int{s.DayOfWeek, s.Hour})
	}
	for _, s := range change.Added {
		m[[2]int{s.DayOfWeek, s.Hour}] = s.Cadence
	}
	out := make([]scheduleSlotInput, 0, len(m))
	for k, cadence := range m {
		out = append(out, scheduleSlotInput{DayOfWeek: k[0], Hour: k[1], Cadence: cadence})
	}
	sortSlotInputs(out)
	return out
}

// mergeChange folds newer's diff into existing (same date): for each
// day/hour, newer's add or drop wins.
func mergeChange(existing, newer models.PendingScheduleChange) (added, removed []models.PendingScheduleSlot) {
	type op struct {
		slot   models.PendingScheduleSlot
		remove bool
	}
	ops := make(map[[2]int]op)
	order := make([][2]int, 0)
	put := func(s models.PendingScheduleSlot, remove bool) {
		key := [2]int{s.DayOfWeek, s.Hour}
		if _, seen := ops[key]; !seen {
			order = append(order, key)
		}
		ops[key] = op{slot: s, remove: remove}
	}
	for _, ch := range []models.PendingScheduleChange{existing, newer} {
		for _, s := range ch.Removed {
			put(s, true)
		}
		for _, s := range ch.Added {
			put(s, false)
		}
	}
	added = make([]models.PendingScheduleSlot, 0)
	removed = make([]models.PendingScheduleSlot, 0)
	for _, key := range order {
		if o := ops[key]; o.remove {
			removed = append(removed, o.slot)
		} else {
			added = append(added, o.slot)
		}
	}
	return added, removed
}

// layerChanges applies every change due on or before date to base. changes
// must be sorted by EffectiveDate ascending.
func layerChanges(base []scheduleSlotInput, changes []models.PendingScheduleChange, date time.Time) []scheduleSlotInput {
	out := base
	for _, ch := range changes {
		if ch.EffectiveDate.After(date) {
			break
		}
		out = applyChangeTo(out, ch)
	}
	return out
}

// effectiveSlotsForDate returns the slots userID has in groupID on date: the
// current ShiftSlot rows with every pending change due by then layered on.
func effectiveSlotsForDate(tx *gorm.DB, userID, groupID uint, date time.Time) ([]scheduleSlotInput, error) {
	var slots []models.ShiftSlot
	if err := tx.Where("user_id = ? AND group_id = ?", userID, groupID).Find(&slots).Error; err != nil {
		return nil, err
	}
	var changes []models.PendingScheduleChange
	if err := tx.Where("user_id = ? AND group_id = ? AND effective_date <= ?", userID, groupID, date).
		Order("effective_date, id").Find(&changes).Error; err != nil {
		return nil, err
	}
	return layerChanges(shiftSlotsToInputs(slots), changes, date), nil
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

// userCommitments is a user's recurring schedule in every group they're in:
// current slots plus pending changes, so "is this person already on a shift
// then?" can be answered for any date. A time conflict doesn't respect
// group boundaries, so it isn't scoped to one group.
type userCommitments struct {
	current map[uint][]scheduleSlotInput
	pending map[uint][]models.PendingScheduleChange
}

func loadUserCommitments(tx *gorm.DB, userID uint) (userCommitments, error) {
	u := userCommitments{
		current: make(map[uint][]scheduleSlotInput),
		pending: make(map[uint][]models.PendingScheduleChange),
	}
	var slots []models.ShiftSlot
	if err := tx.Where("user_id = ?", userID).Find(&slots).Error; err != nil {
		return u, err
	}
	for _, s := range slots {
		u.current[s.GroupID] = append(u.current[s.GroupID],
			scheduleSlotInput{DayOfWeek: s.DayOfWeek, Hour: s.Hour, Cadence: s.Cadence})
	}
	var changes []models.PendingScheduleChange
	if err := tx.Where("user_id = ?", userID).Order("effective_date, id").Find(&changes).Error; err != nil {
		return u, err
	}
	for _, ch := range changes {
		u.pending[ch.GroupID] = append(u.pending[ch.GroupID], ch)
	}
	return u, nil
}

// hasSlotOn reports whether, under the schedule in force on date, the user
// has a slot in any group at date's weekday and hour that is active that week.
func (u userCommitments) hasSlotOn(date time.Time, hour int) bool {
	weekday := int(date.Weekday())
	weekStart := weekStartOf(date)
	matches := func(slots []scheduleSlotInput) bool {
		for _, s := range slots {
			if s.DayOfWeek == weekday && s.Hour == hour && slotActiveForWeek(s.Cadence, weekStart) {
				return true
			}
		}
		return false
	}
	for groupID, base := range u.current {
		if matches(layerChanges(base, u.pending[groupID], date)) {
			return true
		}
	}
	for groupID, changes := range u.pending {
		if _, seen := u.current[groupID]; seen {
			continue
		}
		if matches(layerChanges(nil, changes, date)) {
			return true
		}
	}
	return false
}

// savePendingScheduleChange records the edit that turns userID's current
// schedule in groupID into slots, to take effect on date. An edit already
// pending for that same date is merged with it (the new save wins per
// day/hour). Returns nil when there is nothing to store. Coverage requests
// the user made that no longer match their schedule on their date are
// cancelled, just as an immediate save does.
func savePendingScheduleChange(db *gorm.DB, userID, groupID, createdBy uint, date time.Time, slots []scheduleSlotInput) (*models.PendingScheduleChange, error) {
	var saved *models.PendingScheduleChange
	err := db.Transaction(func(tx *gorm.DB) error {
		var current []models.ShiftSlot
		if err := tx.Where("user_id = ? AND group_id = ?", userID, groupID).Find(&current).Error; err != nil {
			return err
		}
		added, removed := slotDiff(shiftSlotsToInputs(current), slots)
		change := models.PendingScheduleChange{
			UserID: userID, GroupID: groupID, EffectiveDate: date,
			Added: added, Removed: removed, CreatedByUserID: createdBy,
		}

		var existing models.PendingScheduleChange
		err := tx.Where("user_id = ? AND group_id = ? AND effective_date = ?", userID, groupID, date).First(&existing).Error
		switch {
		case err == nil:
			change.Added, change.Removed = mergeChange(existing, change)
			if err := tx.Delete(&existing).Error; err != nil {
				return err
			}
		case !errors.Is(err, gorm.ErrRecordNotFound):
			return err
		}

		if len(change.Added) > 0 || len(change.Removed) > 0 {
			if err := tx.Create(&change).Error; err != nil {
				return err
			}
			saved = &change
		}
		return cancelOrphanedRequesterCoverageRequests(tx, userID, groupID)
	})
	return saved, err
}

// applyPendingScheduleChange applies change to the user's current schedule
// and deletes it. Deleting first, and skipping when nothing was deleted,
// makes this safe when two replicas' sweeps pick up the same row.
func applyPendingScheduleChange(db *gorm.DB, change models.PendingScheduleChange) error {
	return db.Transaction(func(tx *gorm.DB) error {
		res := tx.Delete(&models.PendingScheduleChange{}, change.ID)
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected == 0 {
			return nil
		}
		var current []models.ShiftSlot
		if err := tx.Where("user_id = ? AND group_id = ?", change.UserID, change.GroupID).Find(&current).Error; err != nil {
			return err
		}
		_, err := replaceGroupScheduleForUser(tx, change.UserID, change.GroupID, applyChangeTo(shiftSlotsToInputs(current), change))
		return err
	})
}

// applyDueScheduleChanges applies every pending change whose date has
// arrived, oldest first so later ones layer on top. scope narrows the query
// (e.g. to one user or group); nil means all. A change that fails to apply
// doesn't stop the rest: the sweep covers every user, so one bad row must
// not hold up everyone else's changes. Once a (user, group) has a failure,
// its later changes are skipped so they can't be applied out of order.
// Every failure is returned, joined.
func applyDueScheduleChanges(db *gorm.DB, scope func(*gorm.DB) *gorm.DB) error {
	q := db.Where("effective_date <= ?", todayUTC())
	if scope != nil {
		q = scope(q)
	}
	var due []models.PendingScheduleChange
	if err := q.Order("effective_date, id").Find(&due).Error; err != nil {
		return err
	}
	var errs []error
	failed := make(map[[2]uint]bool)
	for _, change := range due {
		key := [2]uint{change.UserID, change.GroupID}
		if failed[key] {
			continue
		}
		if err := applyPendingScheduleChange(db, change); err != nil {
			failed[key] = true
			errs = append(errs, fmt.Errorf("pending schedule change %d: %w", change.ID, err))
		}
	}
	return errors.Join(errs...)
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

// pendingScheduleChangeResponse is one upcoming change. Slots is the whole
// schedule from its date on; Added and Removed compare that with the
// schedule in force the day before (current slots plus any earlier pending
// changes), so the UI can show a short "what changes" summary.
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
		next := applyChangeTo(prev, ch)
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

	// Bring the stored schedule up to date first. Otherwise a change due
	// today but not yet swept would be diffed against stale slots, or would
	// later be applied on top of (and undo part of) this newer save.
	if err := applyDueScheduleChanges(db, scopeUserGroup(targetUserID, strconv.FormatUint(uint64(groupID), 10))); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to update schedule"})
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
	resp := gin.H{"slots": toScheduleSlotResponses(current)}
	// No pending_change when the save matched the current schedule.
	if change != nil {
		resp["pending_change"] = gin.H{
			"id":             change.ID,
			"effective_date": change.EffectiveDate.Format(scheduleDateLayout),
		}
	}
	c.JSON(http.StatusOK, resp)
}

// cancelPendingChange deletes change changeID if it belongs to userID in
// groupID, writing the response either way.
func cancelPendingChange(c *gin.Context, db *gorm.DB, userID uint, groupID string) {
	changeID, err := strconv.ParseUint(c.Param("changeId"), 10, 32)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid change ID"})
		return
	}
	groupIDUint, err := strconv.ParseUint(groupID, 10, 32)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid group ID"})
		return
	}
	var deleted int64
	err = db.Transaction(func(tx *gorm.DB) error {
		res := tx.Where("id = ? AND user_id = ? AND group_id = ?", changeID, userID, groupIDUint).
			Delete(&models.PendingScheduleChange{})
		if res.Error != nil {
			return res.Error
		}
		deleted = res.RowsAffected
		if deleted == 0 {
			return nil
		}
		// Coverage requests made for a shift only this change added no
		// longer have a shift behind them.
		return cancelOrphanedRequesterCoverageRequests(tx, userID, uint(groupIDUint))
	})
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to cancel scheduled change"})
		return
	}
	if deleted == 0 {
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
