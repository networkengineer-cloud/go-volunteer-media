package handlers

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/authz"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/email"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/groupme"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/logging"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/middleware"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/ratelimit"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/shelterclock"
	"gorm.io/gorm"
)

var (
	errNoMatchingSlot    = errors.New("no matching recurring shift for that date and hour")
	errDuplicateRequest  = errors.New("a coverage request already exists for that date and hour")
	errPastDate          = errors.New("date must not be in the past")
	errDateTooFar        = fmt.Errorf("date must be within the next %d days", maxEffectiveDateDays)
	errTooManyRequests   = errors.New("too many open coverage requests in this group; cancel some first")
	errRequestNotFound   = errors.New("coverage request not found")
	errRequestNotOpen    = errors.New("coverage request is no longer open")
	errSelfClaim         = errors.New("cannot claim your own coverage request")
	errClaimConflict     = errors.New("claimant already has a conflicting shift at that time")
	errReassignSameUser  = errors.New("cannot reassign a shift to the same person")
	errNotGroupMember    = errors.New("user is not a member of this group")
	errRequestNotClaimed = errors.New("coverage request is not currently claimed")
)

const (
	// maxOpenCoverageRequests is how many open requests one member may have
	// in a group: several weeks of whole-day shifts.
	maxOpenCoverageRequests = 500

	// maxListedCoverageRequests bounds ListCoverageRequests, soonest first.
	maxListedCoverageRequests = 2000
)

// Each reopen tells the whole group, so a member may give a shift back only
// so often. Group admins, who may announce anyway, are not limited.
var (
	reopenSameRequestLimit = ratelimit.Rule{Name: "coverage:reopen_request", Limit: 2, Window: 24 * time.Hour}
	reopenMemberLimit      = ratelimit.Rule{Name: "coverage:reopen_member", Limit: 40, Window: 24 * time.Hour}
)

// mayReopenAgain counts a reopen of requestID by userID. If the count can't
// be kept it allows the reopen: a shift nobody covers is the greater harm.
func mayReopenAgain(ctx context.Context, db *gorm.DB, userID, requestID uint) bool {
	limiter := ratelimit.New(db)
	for _, limit := range []struct {
		rule    ratelimit.Rule
		subject string
	}{
		{reopenSameRequestLimit, fmt.Sprintf("%d/%d", userID, requestID)},
		{reopenMemberLimit, strconv.FormatUint(uint64(userID), 10)},
	} {
		allowed, _, err := limiter.Hit(ctx, limit.rule, limit.subject)
		if err != nil {
			logging.WithContext(ctx).Error("Failed to count a coverage reopen", err)
			return true
		}
		if !allowed {
			return false
		}
	}
	return true
}

// hasConflictingCommitment reports whether userID already has a real-world
// scheduling conflict at date/hour: either an active recurring ShiftSlot (in
// any group - a time conflict doesn't respect group boundaries) or an
// already-claimed ShiftCoverageRequest at that exact date/hour. Shared by
// ClaimCoverageRequest and ReassignShiftsBatch, which both need to guarantee the
// person ending up on the shift isn't double-booked.
func hasConflictingCommitment(tx *gorm.DB, userID uint, date time.Time, hour int) (bool, error) {
	// The schedule in force on date, so a pending future change counts.
	commitments, err := loadUserCommitments(tx, userID)
	if err != nil {
		return false, err
	}
	if commitments.hasSlotOn(date, hour) {
		return true, nil
	}
	var conflictCount int64
	if err := tx.Model(&models.ShiftCoverageRequest{}).
		Where("claimed_by_user_id = ? AND date = ? AND hour = ? AND status = ?",
			userID, date, hour, models.CoverageRequestClaimed).
		Count(&conflictCount).Error; err != nil {
		return false, err
	}
	return conflictCount > 0, nil
}

// scheduleEmailNotificationsEnabled gates coverage-request and claim emails
// only - GroupMe posts are unaffected. Deliberately opt-in - unset or any
// value other than "true"/"1" means disabled - so beta testers can use the
// Schedule tab without the rest of the group being emailed before the
// feature is ready for everyone.
func scheduleEmailNotificationsEnabled() bool {
	v := os.Getenv("SCHEDULE_EMAIL_NOTIFICATIONS_ENABLED")
	return v == "true" || v == "1"
}

type createCoverageRequestRequest struct {
	Date     string `json:"date"`
	Hour     int    `json:"hour"`
	UserID   *uint  `json:"user_id"`
	Priority string `json:"priority"`
}

type coverageRequestResponse struct {
	ID                uint   `json:"id"`
	GroupID           uint   `json:"group_id"`
	RequestedByUserID uint   `json:"requested_by_user_id"`
	Date              string `json:"date"`
	Hour              int    `json:"hour"`
	Status            string `json:"status"`
	Priority          string `json:"priority"`
	ClaimedByUserID   *uint  `json:"claimed_by_user_id"`
}

func toCoverageRequestResponse(r models.ShiftCoverageRequest) coverageRequestResponse {
	return coverageRequestResponse{
		ID:                r.ID,
		GroupID:           r.GroupID,
		RequestedByUserID: r.RequestedByUserID,
		Date:              r.Date.Format("2006-01-02"),
		Hour:              r.Hour,
		Status:            string(r.Status),
		Priority:          r.Priority,
		ClaimedByUserID:   r.ClaimedByUserID,
	}
}

// normalizeCoveragePriority defaults an empty priority to "normal" and
// rejects anything other than the two allowed values, mirroring how
// validateScheduleSlots normalizes/validates Cadence.
func normalizeCoveragePriority(priority string) (string, error) {
	switch priority {
	case "":
		return "normal", nil
	case "normal", "optional":
		return priority, nil
	default:
		return "", fmt.Errorf("priority must be \"normal\" or \"optional\", got %q", priority)
	}
}

type coverageRequestListItem struct {
	ID                uint   `json:"id"`
	GroupID           uint   `json:"group_id"`
	RequestedByUserID uint   `json:"requested_by_user_id"`
	RequestedByName   string `json:"requested_by_name"`
	Date              string `json:"date"`
	Hour              int    `json:"hour"`
	Priority          string `json:"priority"`
	Claimable         bool   `json:"claimable"`
}

// displayName mirrors the first/last-name-with-username-fallback logic used
// for member display names elsewhere, for use in notification text.
func displayName(u models.User) string {
	if u.FirstName != "" || u.LastName != "" {
		name := u.FirstName
		if u.LastName != "" {
			if name != "" {
				name += " "
			}
			name += u.LastName
		}
		return name
	}
	return u.Username
}

// sortShiftsByDateHour sorts coverage requests into date/hour order - the
// order a person reading a list of their own shifts would expect,
// independent of creation or claim order. Shared by the batch-claim
// notification's shift summary and the activity feed's grouped display.
func sortShiftsByDateHour(requests []models.ShiftCoverageRequest) {
	sort.Slice(requests, func(i, j int) bool {
		if !requests[i].Date.Equal(requests[j].Date) {
			return requests[i].Date.Before(requests[j].Date)
		}
		return requests[i].Hour < requests[j].Hour
	})
}

// buildCoverageRequestSummary renders one requester's currently-open
// coverage requests as a single bulk notification body, so a member with
// several shifts needing coverage produces one accurate email/GroupMe post
// listing all of them instead of a separate, fragmented message per shift.
// A request's Priority softens the wording - "optional" requests read as a
// nice-to-have rather than urgent, since the whole point of the flag is to
// stop an over-staffed shift from broadcasting to the group as if it needs
// help. The softer wording alone isn't obvious enough on its own, though, so
// every optional request also always gets an explicit "(optional)" tag -
// on its own line in a list, or inline in the single-request sentence -
// even when every request in the list is optional and the header already
// says so.
//
// reopenedIDs marks which specific request ids got here via
// ReopenCoverageRequest rather than a fresh CreateCoverageRequest - without
// it, a volunteer giving back a shift they could no longer cover produces
// an announcement worded identically to the original "needs coverage"
// email, which read to recipients as a duplicate (the incident that
// prompted this). A reopened request gets "is open again" wording
// instead, inline for a single request or tagged "(reopened)" per line in
// a list; nil (every other caller) keeps the original wording unchanged.
//
// Back-to-back hours on the same date are merged into one shift (see
// groupCoverageRuns), so someone covering 10 and 11 AM reads as one
// "10:00 AM–12:00 PM" shift, and the "N shifts" count counts those merged
// shifts rather than individual hours.
func buildCoverageRequestSummary(requesterName string, requests []models.ShiftCoverageRequest, reopenedIDs map[uint]bool) string {
	runs := groupCoverageRuns(requests, reopenedIDs)

	if len(runs) == 1 {
		run := runs[0]
		shiftLabel := fmt.Sprintf("%s shift on %s", run.label(), run.date.Format("Monday, January 2"))
		if run.reopened {
			// Neutral about WHY it's open again: the claimant may have
			// given it back, or an admin may have reopened it for them.
			if run.optional {
				return fmt.Sprintf("%s's %s is open again and could use coverage (optional), if anyone's available.",
					requesterName, shiftLabel)
			}
			return fmt.Sprintf("%s's %s is open again and needs coverage.",
				requesterName, shiftLabel)
		}
		if run.optional {
			return fmt.Sprintf("%s could use coverage for their %s (optional), if anyone's available.", requesterName, shiftLabel)
		}
		return fmt.Sprintf("%s needs coverage for their %s.", requesterName, shiftLabel)
	}

	allOptional := true
	for _, run := range runs {
		if !run.optional {
			allOptional = false
			break
		}
	}

	lines := make([]string, 0, len(runs))
	for _, run := range runs {
		line := fmt.Sprintf("- %s at %s", run.date.Format("Monday, January 2"), run.label())
		var tags []string
		if run.optional {
			tags = append(tags, "optional")
		}
		if run.reopened {
			tags = append(tags, "reopened")
		}
		if len(tags) > 0 {
			line += " (" + strings.Join(tags, ", ") + ")"
		}
		lines = append(lines, line)
	}
	if allOptional {
		return fmt.Sprintf("%s could use coverage for %d shifts, if anyone's available:\n%s", requesterName, len(runs), strings.Join(lines, "\n"))
	}
	return fmt.Sprintf("%s needs coverage for %d shifts:\n%s", requesterName, len(runs), strings.Join(lines, "\n"))
}

// coverageRun is one or more coverage requests on the same date at
// back-to-back hours, with the same priority and reopened status - rendered
// as one shift ("10:00 AM–12:00 PM") rather than one line per hour.
type coverageRun struct {
	date                time.Time
	firstHour, lastHour int
	optional, reopened  bool
}

// label renders the run's time: a single slot exactly as
// formatSlotRangeLabel does ("10:00 AM", or "5:00–6:30 PM" for the day's
// 90-minute terminal slot), and a multi-hour run as a full start-end range.
func (r coverageRun) label() string {
	dayOfWeek := int(r.date.Weekday())
	if r.firstHour == r.lastHour {
		return formatSlotRangeLabel(dayOfWeek, r.firstHour)
	}
	return formatHourRangeLabel(dayOfWeek, r.firstHour, r.lastHour)
}

// groupCoverageRuns merges adjacent requests on the same date at back-to-back
// hours into runs. It keeps the caller's order rather than sorting, since
// every caller already loads requests ordered by date and hour. A change of
// priority or reopened status starts a new run, so each line's "(optional)" /
// "(reopened)" tag stays accurate.
func groupCoverageRuns(requests []models.ShiftCoverageRequest, reopenedIDs map[uint]bool) []coverageRun {
	var runs []coverageRun
	for _, r := range requests {
		optional := r.Priority == "optional"
		reopened := reopenedIDs[r.ID]
		if n := len(runs); n > 0 {
			last := &runs[n-1]
			if last.date.Equal(r.Date) && r.Hour == last.lastHour+1 &&
				last.optional == optional && last.reopened == reopened {
				last.lastHour = r.Hour
				continue
			}
		}
		runs = append(runs, coverageRun{date: r.Date, firstHour: r.Hour, lastHour: r.Hour, optional: optional, reopened: reopened})
	}
	return runs
}

// withoutDeletedRequesters drops the requests of deleted accounts, which stay
// open although nobody has those shifts any more. RequestedByUser must be preloaded.
func withoutDeletedRequesters(requests []models.ShiftCoverageRequest) []models.ShiftCoverageRequest {
	return slices.DeleteFunc(requests, func(r models.ShiftCoverageRequest) bool { return r.RequestedByUser.ID == 0 })
}

// buildMultiRequesterCoverageContent groups requests by requester, in the
// order each requester first appears, and renders one
// buildCoverageRequestSummary paragraph per requester, joined into a single
// announcement body. Shared by SendCoverageReminder (every open request in
// the group, regardless of age) and the reopen debouncer's combined
// announcement (the reopened shifts plus never-announced siblings for
// requesters whose reopen landed in the same debounce window) so both render multi-requester content the
// same way. reopenedIDs is forwarded to buildCoverageRequestSummary
// unchanged; pass nil when none of the requests are reopens.
func buildMultiRequesterCoverageContent(requests []models.ShiftCoverageRequest, reopenedIDs map[uint]bool) string {
	var order []uint
	byRequester := make(map[uint][]models.ShiftCoverageRequest)
	names := make(map[uint]string)
	for _, r := range requests {
		if _, seen := byRequester[r.RequestedByUserID]; !seen {
			order = append(order, r.RequestedByUserID)
			names[r.RequestedByUserID] = displayName(r.RequestedByUser)
		}
		byRequester[r.RequestedByUserID] = append(byRequester[r.RequestedByUserID], r)
	}

	sections := make([]string, 0, len(order))
	for _, requesterID := range order {
		sections = append(sections, buildCoverageRequestSummary(names[requesterID], byRequester[requesterID], reopenedIDs))
	}
	return strings.Join(sections, "\n\n")
}

// createOneCoverageRequest validates and creates a single coverage
// request: the date must not be in the past or beyond the horizon that
// schedule changes have, the target user must have room for another open
// request (maxOpenCoverageRequests) and a
// matching ShiftSlot for the date's weekday and the given hour that is
// actually active that week (a biweekly slot on its off-week does not match),
// and there must not already be an active (non-cancelled) request for that
// exact date/hour. Returns the created row, or one of the sentinel errors
// errPastDate / errDateTooFar / errTooManyRequests / errNoMatchingSlot /
// errDuplicateRequest. today is the
// shelter's current date (shelterclock.Today). Runs its own
// transaction - a caller creating several requests (see
// CreateCoverageRequestsBatch) calls this once per item rather than
// wrapping the whole batch in one transaction, so one item's failure
// doesn't roll back the others.
func createOneCoverageRequest(db *gorm.DB, today time.Time, groupIDUint, targetUserID uint, date time.Time, hour int, priority string) (models.ShiftCoverageRequest, error) {
	if date.Before(today) {
		return models.ShiftCoverageRequest{}, errPastDate
	}
	if date.After(today.AddDate(0, 0, maxEffectiveDateDays)) {
		return models.ShiftCoverageRequest{}, errDateTooFar
	}

	var created models.ShiftCoverageRequest
	err := db.Transaction(func(tx *gorm.DB) error {
		// The schedule in force on date, so a pending future change counts.
		hasSlot, err := hasEffectiveSlot(tx, targetUserID, groupIDUint, date, hour)
		if err != nil {
			return err
		}
		if !hasSlot {
			return errNoMatchingSlot
		}

		var existing models.ShiftCoverageRequest
		err = tx.Where("group_id = ? AND requested_by_user_id = ? AND date = ? AND hour = ? AND status != ?",
			groupIDUint, targetUserID, date, hour, models.CoverageRequestCancelled).
			First(&existing).Error
		if err == nil {
			return errDuplicateRequest
		}
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}

		var open int64
		if err := tx.Model(&models.ShiftCoverageRequest{}).
			Where("group_id = ? AND requested_by_user_id = ? AND status = ? AND date >= ?",
				groupIDUint, targetUserID, models.CoverageRequestOpen, today).
			Count(&open).Error; err != nil {
			return err
		}
		if open >= maxOpenCoverageRequests {
			return errTooManyRequests
		}

		created = models.ShiftCoverageRequest{
			GroupID:           groupIDUint,
			RequestedByUserID: targetUserID,
			Date:              date,
			Hour:              hour,
			Status:            models.CoverageRequestOpen,
			Priority:          priority,
		}
		return tx.Create(&created).Error
	})
	return created, err
}

// notifyGroupOfOpenCoverageRequests sends one bulk notification listing the
// given user's newly-claimed coverage requests (requestIDs - exactly what
// the digest sweep's claim stamped), so a burst of new shifts produces one
// email/GroupMe post rather than one per shift. Shifts the group was
// already told about are deliberately NOT repeated: re-sending a
// requester's whole open list buried the new shifts among old ones. Rows
// no longer open by now (claimed or cancelled since) are dropped; no-ops
// if nothing is left. Runs on rawDB (the unscoped db captured before the
// handler's middleware.GetDB shadow) since callers invoke this after their
// own create(s) have already committed.
//
// Sends SYNCHRONOUSLY. Its only caller is the digest sweep, which is
// already off the request path and whose stop() must be able to guarantee
// nothing is still writing once it returns - detaching the send here would
// break that guarantee and lose an announcement whose rows are already
// stamped. ReopenCoverageRequest and SendCoverageReminder need the same
// off-request detachment but cover several requesters in one announcement
// (a reopen batch, or every open request in the group), so each builds its
// content with buildMultiRequesterCoverageContent and does its own
// stamp-then-send instead of calling this single-requester function.
func notifyGroupOfOpenCoverageRequests(rawDB *gorm.DB, emailService *email.Service, groupMeService *groupme.Service, groupIDUint, targetUserID uint, requestIDs []uint) {
	if len(requestIDs) == 0 {
		return
	}
	var requester models.User
	var grp models.Group
	var openRequests []models.ShiftCoverageRequest
	logReadErr := func(what string, err error) {
		if err != nil {
			logging.WithFields(map[string]interface{}{
				"group_id":    groupIDUint,
				"request_ids": requestIDs,
			}).Error("Coverage announcement: failed to load "+what, err)
		}
	}
	err := rawDB.First(&requester, targetUserID).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return // the account was deleted meanwhile: see withoutDeletedRequesters
	}
	logReadErr("requester", err)
	logReadErr("group", rawDB.Select("name").First(&grp, groupIDUint).Error)
	// Filtered to the claimed ids, so a request created after the claim is
	// not in this message - it stays notified_at NULL and gets its own
	// announcement on a later tick. Nothing to stamp here: the claim
	// already stamped every id in requestIDs, so a failed read here means
	// those shifts are never announced - hence the error log.
	logReadErr("claimed requests; they are stamped but will not be announced",
		rawDB.Where("group_id = ? AND requested_by_user_id = ? AND status = ? AND id IN ?",
			groupIDUint, targetUserID, models.CoverageRequestOpen, requestIDs).
			Order("date, hour").Find(&openRequests).Error)
	if len(openRequests) == 0 {
		return
	}

	title := fmt.Sprintf("Coverage needed in %s", grp.Name)
	content := buildCoverageRequestSummary(displayName(requester), openRequests, nil)

	bgCtx := context.Background()
	if emailService != nil && emailService.IsConfigured() && scheduleEmailNotificationsEnabled() {
		if err := sendGroupAnnouncementEmails(bgCtx, rawDB, emailService, groupIDUint, title, content); err != nil {
			logging.WithContext(bgCtx).Error("Error sending coverage request emails", err)
		}
	}
	if groupMeService != nil {
		if err := sendUpdateToGroupMe(bgCtx, rawDB, groupMeService, groupIDUint, title, content); err != nil {
			logging.WithContext(bgCtx).Error("Error sending coverage request to GroupMe", err)
		}
	}
}

// notifyGroupOfOpenCoverageRequestsForReopens announces every reopen that
// landed in one reopenDebouncer batch (see schedule_coverage_reopen_debounce.go)
// as a single email/GroupMe post, rather than one per reopen - this is the
// fix for back-to-back reopens, even by different requesters, producing
// overlapping group-wide announcements.
//
// It lists ONLY what is news to the group: the reopened shifts, plus any of
// the same requesters' shifts that had never been announced (claimed for
// this email by ReopenCoverageRequest via claimUnannouncedCoverageRequests).
// Shifts the group was already told about are left out - re-sending a
// requester's whole open list buried the one shift that changed and made
// back-to-back reopen emails read as duplicates. Only reopened ids get the
// "is open again" wording. Rows no longer open by flush time (re-
// claimed or cancelled inside the window) are dropped.
//
// batch is requesterID -> requestID -> reopened. Runs on rawDB for the same
// reason notifyGroupOfOpenCoverageRequests does: this is always called off
// the request path, after its triggering handler has already returned. No
// stamp happens here: every id in batch was already stamped synchronously
// by ReopenCoverageRequest before it was enqueued.
func notifyGroupOfOpenCoverageRequestsForReopens(rawDB *gorm.DB, emailService *email.Service, groupMeService *groupme.Service, groupIDUint uint, batch map[uint]map[uint]bool) {
	requesterIDs := make([]uint, 0, len(batch))
	for id := range batch {
		requesterIDs = append(requesterIDs, id)
	}
	if len(requesterIDs) == 0 {
		return
	}
	sort.Slice(requesterIDs, func(i, j int) bool { return requesterIDs[i] < requesterIDs[j] })

	var grp models.Group
	if err := rawDB.Select("name").First(&grp, groupIDUint).Error; err != nil {
		logging.WithField("group_id", groupIDUint).Error("Reopen announcement: failed to load group", err)
	}

	reopenedIDs := make(map[uint]bool)
	var allOpenRequests []models.ShiftCoverageRequest
	for _, requesterID := range requesterIDs {
		ids := make([]uint, 0, len(batch[requesterID]))
		for id, reopened := range batch[requesterID] {
			ids = append(ids, id)
			if reopened {
				reopenedIDs[id] = true
			}
		}
		if len(ids) == 0 {
			continue
		}

		var openRequests []models.ShiftCoverageRequest
		if err := rawDB.Preload("RequestedByUser").
			Where("group_id = ? AND requested_by_user_id = ? AND status = ? AND id IN ?",
				groupIDUint, requesterID, models.CoverageRequestOpen, ids).
			Order("date, hour").Find(&openRequests).Error; err != nil {
			// These rows are already stamped, so they won't be announced.
			logging.WithFields(map[string]interface{}{
				"group_id":     groupIDUint,
				"requester_id": requesterID,
				"request_ids":  ids,
			}).Error("Reopen announcement: failed to load requests; they are stamped but will not be announced", err)
		}
		allOpenRequests = append(allOpenRequests, withoutDeletedRequesters(openRequests)...)
	}
	if len(allOpenRequests) == 0 {
		return
	}

	// "...again", not the fresh-request title notifyGroupOfOpenCoverageRequests
	// uses - a subject line identical to the original request's email is
	// exactly what made the two look like duplicates in the incident this
	// exists to fix, even with the body's wording now distinguishing them.
	//
	// Checked against what's actually in allOpenRequests, not just whether
	// this call originated from a reopen: if every reopened row got
	// re-claimed again inside the debounce window, it's no longer open and
	// so isn't in allOpenRequests at all (the query above is status=open
	// only) - reopenedIDs would then tag nothing actually present, and
	// sending "Coverage needed again" over a body that reads as an entirely
	// fresh ask would recreate the same mismatch this fixes.
	anyReopenedStillOpen := false
	for _, r := range allOpenRequests {
		if reopenedIDs[r.ID] {
			anyReopenedStillOpen = true
			break
		}
	}
	title := fmt.Sprintf("Coverage needed in %s", grp.Name)
	if anyReopenedStillOpen {
		title = fmt.Sprintf("Coverage needed again in %s", grp.Name)
	}
	content := buildMultiRequesterCoverageContent(allOpenRequests, reopenedIDs)

	bgCtx := context.Background()
	if emailService != nil && emailService.IsConfigured() && scheduleEmailNotificationsEnabled() {
		if err := sendGroupAnnouncementEmails(bgCtx, rawDB, emailService, groupIDUint, title, content); err != nil {
			logging.WithContext(bgCtx).Error("Error sending coverage request emails", err)
		}
	}
	if groupMeService != nil {
		if err := sendUpdateToGroupMe(bgCtx, rawDB, groupMeService, groupIDUint, title, content); err != nil {
			logging.WithContext(bgCtx).Error("Error sending coverage request to GroupMe", err)
		}
	}
}

// CreateCoverageRequest flags a specific future occurrence of the caller's
// (or, for a group admin, another member's) recurring shift as needing
// coverage. Requires group membership (or site admin) for self-requests;
// requires group admin (or site admin) to request on behalf of someone else.
func CreateCoverageRequest(db *gorm.DB) gin.HandlerFunc {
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

		callerUserID, ok := middleware.GetUserID(c)
		if !ok {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "User context not found"})
			return
		}

		var req createCoverageRequestRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid request body"})
			return
		}

		targetUserID := callerUserID
		if req.UserID != nil && *req.UserID != callerUserID {
			if !callerCan(c, db, authz.ManageSchedule, groupIDParam) {
				c.JSON(http.StatusForbidden, gin.H{"error": "Admin access required to request coverage for another member"})
				return
			}
			targetUserID = *req.UserID
		}

		date, err := time.Parse("2006-01-02", req.Date)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "date must be in YYYY-MM-DD format"})
			return
		}
		maxHour := maxHourFor(int(date.Weekday()))
		if req.Hour < 8 || req.Hour > maxHour {
			c.JSON(http.StatusBadRequest, gin.H{"error": fmt.Sprintf("hour must be between 8 and %d for that date's weekday", maxHour)})
			return
		}

		priority, err := normalizeCoveragePriority(req.Priority)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}

		groupIDUint64, err := strconv.ParseUint(groupIDParam, 10, 32)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid group ID"})
			return
		}
		groupIDUint := uint(groupIDUint64)

		created, err := createOneCoverageRequest(db, shelterclock.Today(shelterclock.Location(db)), groupIDUint, targetUserID, date, req.Hour, priority)
		switch {
		case errors.Is(err, errPastDate), errors.Is(err, errDateTooFar), errors.Is(err, errNoMatchingSlot):
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		case errors.Is(err, errDuplicateRequest), errors.Is(err, errTooManyRequests):
			c.JSON(http.StatusConflict, gin.H{"error": err.Error()})
			return
		case err != nil:
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to create coverage request"})
			return
		}

		c.JSON(http.StatusCreated, toCoverageRequestResponse(created))

		// No notification here: the request is left with notified_at NULL and
		// the coverage digest sweep announces it once the quiet period has
		// elapsed (see schedule_coverage_digest.go). That is what collapses a
		// burst of single-shift requests - the schedule popover creates one
		// per cell - into a single email and GroupMe post. It also replaces
		// the short create-time cooldown this handler used to apply, which
		// could only throttle a rapid double-submit and silently dropped the
		// second request's announcement entirely.
	}
}

// ClaimCoverageRequest lets any group member (other than the original
// requester) take an open coverage request, provided they don't already
// have a conflicting shift at that exact date/hour in any group. Requires
// group membership (or site admin).
func ClaimCoverageRequest(db *gorm.DB, emailService *email.Service, groupMeService *groupme.Service) gin.HandlerFunc {
	return func(c *gin.Context) {
		rawDB := db
		db := middleware.GetDB(c, db)
		groupIDParam := c.Param("id")

		if !callerCan(c, db, authz.ManageOwnSchedule, groupIDParam) {
			c.JSON(http.StatusForbidden, gin.H{"error": "Access denied"})
			return
		}
		if !requireSchedulingEnabled(c, db, groupIDParam) {
			return
		}

		callerUserID, ok := middleware.GetUserID(c)
		if !ok {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "User context not found"})
			return
		}

		requestID, err := strconv.ParseUint(c.Param("requestId"), 10, 32)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid request ID"})
			return
		}

		var claimed models.ShiftCoverageRequest
		err = db.Transaction(func(tx *gorm.DB) error {
			var reqRow models.ShiftCoverageRequest
			if err := tx.Where("id = ? AND group_id = ?", requestID, groupIDParam).First(&reqRow).Error; err != nil {
				return errRequestNotFound
			}
			if reqRow.Status != models.CoverageRequestOpen {
				return errRequestNotOpen
			}
			if reqRow.RequestedByUserID == callerUserID {
				return errSelfClaim
			}

			conflict, err := hasConflictingCommitment(tx, callerUserID, reqRow.Date, reqRow.Hour)
			if err != nil {
				return err
			}
			if conflict {
				return errClaimConflict
			}

			// Conditional update, gated on status still being open, is what
			// actually closes the race between two concurrent claimants who
			// both passed the checks above under READ COMMITTED (Postgres in
			// production) - the earlier status check is just a cheap
			// fast-path rejection, not the correctness guarantee.
			now := time.Now().UTC()
			result := tx.Model(&models.ShiftCoverageRequest{}).
				Where("id = ? AND status = ?", reqRow.ID, models.CoverageRequestOpen).
				Updates(map[string]interface{}{
					"status":             models.CoverageRequestClaimed,
					"claimed_by_user_id": callerUserID,
					"claimed_at":         now,
				})
			if result.Error != nil {
				return result.Error
			}
			if result.RowsAffected == 0 {
				return errRequestNotOpen
			}

			reqRow.Status = models.CoverageRequestClaimed
			reqRow.ClaimedByUserID = &callerUserID
			reqRow.ClaimedAt = &now
			claimed = reqRow
			return nil
		})

		switch {
		case errors.Is(err, errRequestNotFound):
			c.JSON(http.StatusNotFound, gin.H{"error": errRequestNotFound.Error()})
			return
		case errors.Is(err, errRequestNotOpen):
			c.JSON(http.StatusConflict, gin.H{"error": errRequestNotOpen.Error()})
			return
		case errors.Is(err, errSelfClaim):
			c.JSON(http.StatusBadRequest, gin.H{"error": errSelfClaim.Error()})
			return
		case errors.Is(err, errClaimConflict):
			c.JSON(http.StatusConflict, gin.H{"error": errClaimConflict.Error()})
			return
		case err != nil:
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to claim coverage request"})
			return
		}

		c.JSON(http.StatusOK, toCoverageRequestResponse(claimed))

		notifyRequesterOfClaim(rawDB, emailService, groupMeService, claimed, callerUserID)
	}
}

// notifyRequesterOfClaim tells the original requester their shift is
// covered. Runs in the background so it never delays the HTTP response.
func notifyRequesterOfClaim(db *gorm.DB, emailService *email.Service, groupMeService *groupme.Service, req models.ShiftCoverageRequest, claimantID uint) {
	if emailService == nil && groupMeService == nil {
		return
	}
	go func() {
		bgCtx := context.Background()
		logger := logging.WithContext(bgCtx)

		var requester, claimant models.User
		if err := db.WithContext(bgCtx).First(&requester, req.RequestedByUserID).Error; err != nil {
			logger.Error("Failed to load requester for coverage claim notification", err)
			return
		}
		if err := db.WithContext(bgCtx).First(&claimant, claimantID).Error; err != nil {
			logger.Error("Failed to load claimant for coverage claim notification", err)
			return
		}

		title := "Your shift is covered"
		content := fmt.Sprintf("%s will cover your %s shift on %s.",
			displayName(claimant), formatSlotRangeLabel(int(req.Date.Weekday()), req.Hour), req.Date.Format("Monday, January 2"))

		if emailService != nil && emailService.IsConfigured() && requester.EmailNotificationsEnabled && scheduleEmailNotificationsEnabled() {
			if err := emailService.SendAnnouncementEmail(bgCtx, requester.Email, title, content); err != nil {
				logger.Error("Failed to send coverage claim email", err)
			}
		}
		if groupMeService != nil {
			if err := sendUpdateToGroupMe(bgCtx, db, groupMeService, req.GroupID, title, content); err != nil {
				logger.Error("Failed to send coverage claim GroupMe message", err)
			}
		}
	}()
}

const maxReassignHours = 20

type reassignShiftsBatchRequest struct {
	FromUserID uint   `json:"from_user_id"`
	ToUserID   uint   `json:"to_user_id"`
	Date       string `json:"date"`
	Hours      []int  `json:"hours"`
	// Notify lets the admin skip the notification emails/GroupMe post for a
	// change already agreed in person - a *bool (not bool) so an omitted
	// field defaults to true (notify) rather than false, which a plain
	// bool's zero value would silently do.
	Notify *bool `json:"notify"`
}

type reassignShiftsBatchSkipped struct {
	Hour   int    `json:"hour"`
	Reason string `json:"reason"`
}

type reassignShiftsBatchResponse struct {
	Created []coverageRequestResponse    `json:"created"`
	Skipped []reassignShiftsBatchSkipped `json:"skipped"`
}

// ReassignShiftsBatch lets a group admin directly swap who's covering
// several of a specific date's shifts (e.g. a whole morning) in one step -
// changes already agreed in person, which would otherwise need the
// original volunteer to request coverage and the replacement to
// separately claim it, once per hour. Each hour is validated and created
// independently in the claimed state directly (never a visible "open" one,
// so GetGroupScheduleOverview reflects the swap immediately with no
// additional wiring) - a conflict on one hour doesn't block the others,
// mirroring CreateCoverageRequestsBatch - but exactly one notification per
// person covers every successfully-reassigned hour. Requires group admin
// (or site admin) access.
func ReassignShiftsBatch(db *gorm.DB, emailService *email.Service, groupMeService *groupme.Service) gin.HandlerFunc {
	return func(c *gin.Context) {
		rawDB := db
		db := middleware.GetDB(c, db)
		groupIDParam := c.Param("id")

		if !callerCan(c, db, authz.ManageSchedule, groupIDParam) {
			c.JSON(http.StatusForbidden, gin.H{"error": "Admin access required"})
			return
		}
		if !requireSchedulingEnabled(c, db, groupIDParam) {
			return
		}

		var req reassignShiftsBatchRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid request body"})
			return
		}
		if req.ToUserID == req.FromUserID {
			c.JSON(http.StatusBadRequest, gin.H{"error": errReassignSameUser.Error()})
			return
		}
		if len(req.Hours) == 0 {
			c.JSON(http.StatusBadRequest, gin.H{"error": "hours must not be empty"})
			return
		}
		if len(req.Hours) > maxReassignHours {
			c.JSON(http.StatusBadRequest, gin.H{"error": fmt.Sprintf("hours must not exceed %d items", maxReassignHours)})
			return
		}

		date, err := time.Parse("2006-01-02", req.Date)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "date must be in YYYY-MM-DD format"})
			return
		}
		today := shelterclock.Today(shelterclock.Location(db))
		if date.Before(today) {
			c.JSON(http.StatusBadRequest, gin.H{"error": errPastDate.Error()})
			return
		}
		maxHour := maxHourFor(int(date.Weekday()))
		seenHours := make(map[int]struct{}, len(req.Hours))
		for _, h := range req.Hours {
			if h < 8 || h > maxHour {
				c.JSON(http.StatusBadRequest, gin.H{"error": fmt.Sprintf("hour must be between 8 and %d for that date's weekday", maxHour)})
				return
			}
			if _, dup := seenHours[h]; dup {
				c.JSON(http.StatusBadRequest, gin.H{"error": fmt.Sprintf("duplicate hour %d in request", h)})
				return
			}
			seenHours[h] = struct{}{}
		}

		groupIDUint64, err := strconv.ParseUint(groupIDParam, 10, 32)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid group ID"})
			return
		}
		groupIDUint := uint(groupIDUint64)

		var membership models.UserGroup
		if err := db.Where("user_id = ? AND group_id = ?", req.ToUserID, groupIDUint).First(&membership).Error; err != nil {
			c.JSON(http.StatusNotFound, gin.H{"error": errNotGroupMember.Error()})
			return
		}

		response := reassignShiftsBatchResponse{
			Created: make([]coverageRequestResponse, 0, len(req.Hours)),
			Skipped: make([]reassignShiftsBatchSkipped, 0),
		}
		successfulHours := make([]int, 0, len(req.Hours))

		for _, hour := range req.Hours {
			var created models.ShiftCoverageRequest
			err := db.Transaction(func(tx *gorm.DB) error {
				hasSlot, err := hasEffectiveSlot(tx, req.FromUserID, groupIDUint, date, hour)
				if err != nil {
					return err
				}
				if !hasSlot {
					return errNoMatchingSlot
				}

				var existing models.ShiftCoverageRequest
				err = tx.Where("group_id = ? AND requested_by_user_id = ? AND date = ? AND hour = ? AND status != ?",
					groupIDUint, req.FromUserID, date, hour, models.CoverageRequestCancelled).
					First(&existing).Error
				if err == nil {
					return errDuplicateRequest
				}
				if !errors.Is(err, gorm.ErrRecordNotFound) {
					return err
				}

				conflict, err := hasConflictingCommitment(tx, req.ToUserID, date, hour)
				if err != nil {
					return err
				}
				if conflict {
					return errClaimConflict
				}

				now := time.Now().UTC()
				toUserID := req.ToUserID
				created = models.ShiftCoverageRequest{
					GroupID:           groupIDUint,
					RequestedByUserID: req.FromUserID,
					Date:              date,
					Hour:              hour,
					Status:            models.CoverageRequestClaimed,
					Priority:          "normal",
					ClaimedByUserID:   &toUserID,
					ClaimedAt:         &now,
				}
				return tx.Create(&created).Error
			})

			switch {
			case errors.Is(err, errNoMatchingSlot), errors.Is(err, errDuplicateRequest), errors.Is(err, errClaimConflict):
				response.Skipped = append(response.Skipped, reassignShiftsBatchSkipped{Hour: hour, Reason: err.Error()})
			case err != nil:
				logging.WithContext(c.Request.Context()).WithFields(map[string]interface{}{
					"group_id": groupIDUint,
					"date":     date.Format("2006-01-02"),
					"hour":     hour,
				}).Error("Failed to reassign shift in batch", err)
				response.Skipped = append(response.Skipped, reassignShiftsBatchSkipped{Hour: hour, Reason: "internal error, please try again"})
			default:
				response.Created = append(response.Created, toCoverageRequestResponse(created))
				successfulHours = append(successfulHours, hour)
			}
		}

		c.JSON(http.StatusOK, response)

		notify := req.Notify == nil || *req.Notify
		if notify && len(successfulHours) > 0 {
			notifyOfReassignmentBatch(rawDB, emailService, groupMeService, groupIDUint, req.FromUserID, req.ToUserID, date, successfulHours)
		}
	}
}

// notifyOfReassignmentBatch tells both volunteers involved in an
// admin-arranged reassignment about every hour that was successfully
// reassigned in one message, so a multi-hour swap (e.g. a whole morning)
// sends exactly one email per person instead of one per hour. Posts one
// GroupMe message to the group (not one per recipient, unlike the two
// emails) since GroupMe is a shared channel. Runs in the background so it
// never delays the HTTP response.
func notifyOfReassignmentBatch(db *gorm.DB, emailService *email.Service, groupMeService *groupme.Service, groupID, fromUserID, toUserID uint, date time.Time, hours []int) {
	if emailService == nil && groupMeService == nil {
		return
	}
	if len(hours) == 0 {
		return
	}
	go func() {
		bgCtx := context.Background()
		logger := logging.WithContext(bgCtx)

		var from, to models.User
		if err := db.WithContext(bgCtx).First(&from, fromUserID).Error; err != nil {
			logger.Error("Failed to load original volunteer for reassignment notification", err)
			return
		}
		if err := db.WithContext(bgCtx).First(&to, toUserID).Error; err != nil {
			logger.Error("Failed to load new volunteer for reassignment notification", err)
			return
		}

		sortedHours := append([]int(nil), hours...)
		sort.Ints(sortedHours)
		hoursLabel := formatReassignedHoursSummary(int(date.Weekday()), sortedHours)
		shiftLabel := fmt.Sprintf("%s shift on %s", hoursLabel, date.Format("Monday, January 2"))
		fromTitle := "Your shift was reassigned"
		fromContent := fmt.Sprintf("%s will now cover your %s.", displayName(to), shiftLabel)
		toTitle := "You've been assigned a shift"
		toContent := fmt.Sprintf("You're now covering %s's %s.", displayName(from), shiftLabel)

		if emailService != nil && emailService.IsConfigured() && scheduleEmailNotificationsEnabled() {
			if from.EmailNotificationsEnabled {
				if err := emailService.SendAnnouncementEmail(bgCtx, from.Email, fromTitle, fromContent); err != nil {
					logger.Error("Failed to send reassignment email to original volunteer", err)
				}
			}
			if to.EmailNotificationsEnabled {
				if err := emailService.SendAnnouncementEmail(bgCtx, to.Email, toTitle, toContent); err != nil {
					logger.Error("Failed to send reassignment email to new volunteer", err)
				}
			}
		}
		if groupMeService != nil {
			groupContent := fmt.Sprintf("%s's %s has been reassigned to %s.", displayName(from), shiftLabel, displayName(to))
			if err := sendUpdateToGroupMe(bgCtx, db, groupMeService, groupID, "Shift reassigned", groupContent); err != nil {
				logger.Error("Failed to send reassignment GroupMe message", err)
			}
		}
	}()
}

// claimConflictKey keys the claimKeys map loadUserConflictKeys returns:
// date+hour for an already-claimed ShiftCoverageRequest.
func claimConflictKey(date time.Time, hour int) string {
	return fmt.Sprintf("%s-%d", date.Format("2006-01-02"), hour)
}

// loadUserConflictKeys loads userID's recurring commitments (current slots
// plus pending changes, in any group - a real-world time conflict doesn't
// respect group boundaries) and already-claimed ShiftCoverageRequests.
// Commitments stay unkeyed since whether one conflicts with a specific
// coverage request depends on that request's date (pending changes,
// biweekly parity), not just its weekday/hour. claimKeys stays a flat set
// since a claimed ShiftCoverageRequest is inherently tied to one exact date.
func loadUserConflictKeys(db *gorm.DB, userID uint) (commitments userCommitments, claimKeys map[string]struct{}, err error) {
	commitments, err = loadUserCommitments(db, userID)
	if err != nil {
		return commitments, nil, err
	}

	var claimed []models.ShiftCoverageRequest
	if err := db.Where("claimed_by_user_id = ? AND status = ?", userID, models.CoverageRequestClaimed).Find(&claimed).Error; err != nil {
		return commitments, nil, err
	}
	claimKeys = make(map[string]struct{}, len(claimed))
	for _, r := range claimed {
		claimKeys[claimConflictKey(r.Date, r.Hour)] = struct{}{}
	}
	return commitments, claimKeys, nil
}

// isRequestClaimableGiven reports whether userID could claim req right
// now, given userID's own conflict data (see loadUserConflictKeys): not
// their own request, and no slot in force on req's date at that hour or
// already-claimed coverage request at that exact date/hour.
func isRequestClaimableGiven(req models.ShiftCoverageRequest, userID uint, commitments userCommitments, claimKeys map[string]struct{}) bool {
	if req.RequestedByUserID == userID {
		return false
	}
	if commitments.hasSlotOn(req.Date, req.Hour) {
		return false
	}
	_, conflict := claimKeys[claimConflictKey(req.Date, req.Hour)]
	return !conflict
}

// ListCoverageRequests returns every currently-open, not-yet-past coverage
// request in the group, soonest first, so members can see at a glance what
// still needs a volunteer without having to spot it in the schedule
// overview heatmap. Each item is annotated with whether the viewer could
// claim it, so the frontend can disable the Claim button without a second
// round trip. Requires group membership (or site admin).
func ListCoverageRequests(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		groupIDParam := c.Param("id")

		if !callerCan(c, db, authz.ViewGroup, groupIDParam) {
			c.JSON(http.StatusForbidden, gin.H{"error": "Access denied"})
			return
		}
		if !requireSchedulingEnabled(c, db, groupIDParam) {
			return
		}

		callerUserID, ok := middleware.GetUserID(c)
		if !ok {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "User context not found"})
			return
		}

		today := shelterclock.Today(shelterclock.Location(db))
		var requests []models.ShiftCoverageRequest
		if err := db.Preload("RequestedByUser").
			Where("group_id = ? AND status = ? AND date >= ?", groupIDParam, models.CoverageRequestOpen, today).
			Order("date, hour").
			Limit(maxListedCoverageRequests).
			Find(&requests).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to load coverage requests"})
			return
		}

		commitments, claimKeys, err := loadUserConflictKeys(db, callerUserID)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to load coverage requests"})
			return
		}

		items := make([]coverageRequestListItem, 0, len(requests))
		for _, r := range requests {
			claimable := isRequestClaimableGiven(r, callerUserID, commitments, claimKeys)
			items = append(items, coverageRequestListItem{
				ID:                r.ID,
				GroupID:           r.GroupID,
				RequestedByUserID: r.RequestedByUserID,
				RequestedByName:   displayName(r.RequestedByUser),
				Date:              r.Date.Format("2006-01-02"),
				Hour:              r.Hour,
				Priority:          r.Priority,
				Claimable:         claimable,
			})
		}

		c.JSON(http.StatusOK, items)
	}
}

// CancelCoverageRequest withdraws a coverage request. The original
// requester can cancel it only while still open; a group admin (or site
// admin) can cancel it at any status.
func CancelCoverageRequest(db *gorm.DB) gin.HandlerFunc {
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

		callerUserID, ok := middleware.GetUserID(c)
		if !ok {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "User context not found"})
			return
		}

		requestID, err := strconv.ParseUint(c.Param("requestId"), 10, 32)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid request ID"})
			return
		}

		var reqRow models.ShiftCoverageRequest
		if err := db.Where("id = ? AND group_id = ?", requestID, groupIDParam).First(&reqRow).Error; err != nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "Coverage request not found"})
			return
		}

		// State check first: an already-cancelled request is a 409 conflict
		// for anyone, not an authorization failure for the owner. Checking
		// this before the ownership/admin gate matches the state-before-
		// identity ordering ClaimCoverageRequest uses above (errRequestNotOpen
		// before errSelfClaim) - otherwise a non-admin owner whose own
		// already-cancelled request they try to cancel again would fail the
		// "is it still open" authorization check and get a misleading 403.
		if reqRow.Status == models.CoverageRequestCancelled {
			c.JSON(http.StatusConflict, gin.H{"error": "Coverage request is already cancelled"})
			return
		}

		isAdminCaller := callerCan(c, db, authz.ManageSchedule, groupIDParam)
		isOwnOpenRequest := reqRow.RequestedByUserID == callerUserID && reqRow.Status == models.CoverageRequestOpen
		// isOwnClaim: the volunteer currently covering this shift backing out
		// of their own claim (e.g. something came up and they can no longer
		// make it) - distinct from isOwnOpenRequest, which is the original
		// requester withdrawing their own still-open ask.
		isOwnClaim := reqRow.Status == models.CoverageRequestClaimed &&
			reqRow.ClaimedByUserID != nil && *reqRow.ClaimedByUserID == callerUserID
		if !isOwnOpenRequest && !isOwnClaim && !isAdminCaller {
			c.JSON(http.StatusForbidden, gin.H{"error": "Cannot cancel this coverage request"})
			return
		}

		// Conditional update, gated on the state actually authorized above,
		// closes the race with a concurrent claim (or cancel) landing between
		// the read above and this write - same technique as the conditional
		// update in ClaimCoverageRequest. A non-admin owner may only flip
		// open -> cancelled; a non-admin claimant may only flip their own
		// claimed -> cancelled; an admin may flip open or claimed ->
		// cancelled regardless of who owns/claimed it.
		var result *gorm.DB
		switch {
		case isAdminCaller:
			result = db.Model(&models.ShiftCoverageRequest{}).
				Where("id = ? AND status IN ?", reqRow.ID, []models.CoverageRequestStatus{models.CoverageRequestOpen, models.CoverageRequestClaimed}).
				Update("status", models.CoverageRequestCancelled)
		case isOwnClaim:
			result = db.Model(&models.ShiftCoverageRequest{}).
				Where("id = ? AND claimed_by_user_id = ? AND status = ?", reqRow.ID, callerUserID, models.CoverageRequestClaimed).
				Update("status", models.CoverageRequestCancelled)
		default:
			result = db.Model(&models.ShiftCoverageRequest{}).
				Where("id = ? AND requested_by_user_id = ? AND status = ?", reqRow.ID, callerUserID, models.CoverageRequestOpen).
				Update("status", models.CoverageRequestCancelled)
		}
		if result.Error != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to cancel coverage request"})
			return
		}
		if result.RowsAffected == 0 {
			// Someone else changed the request's state between our read and
			// this write. For an admin, the only remaining state given the
			// (open, claimed) guard is "already cancelled". For a non-admin
			// owner or claimant, it most likely means someone else (an admin,
			// or - for the owner's case - a new claimant) changed it first -
			// either way it's no longer cancellable by them.
			if isAdminCaller {
				c.JSON(http.StatusConflict, gin.H{"error": "Coverage request is already cancelled"})
			} else {
				c.JSON(http.StatusConflict, gin.H{"error": "Coverage request is no longer open"})
			}
			return
		}

		reqRow.Status = models.CoverageRequestCancelled
		c.JSON(http.StatusOK, toCoverageRequestResponse(reqRow))
	}
}

type updateCoverageRequestPriorityRequest struct {
	Priority string `json:"priority"`
}

// UpdateCoverageRequestPriority lets a group admin (or site admin) override
// a coverage request's priority after creation - e.g. downgrading a
// request to "optional" once a shift turns out to already have enough
// coverage. Requires group admin access; a regular member, including the
// original requester, cannot change it themselves.
func UpdateCoverageRequestPriority(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		groupIDParam := c.Param("id")

		if !callerCan(c, db, authz.ManageSchedule, groupIDParam) {
			c.JSON(http.StatusForbidden, gin.H{"error": "Admin access required"})
			return
		}
		if !requireSchedulingEnabled(c, db, groupIDParam) {
			return
		}

		requestID, err := strconv.ParseUint(c.Param("requestId"), 10, 32)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid request ID"})
			return
		}

		var req updateCoverageRequestPriorityRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid request body"})
			return
		}
		// Unlike creation, an explicit override with no priority is
		// rejected rather than defaulting to "normal" - normalizeCoveragePriority
		// alone would silently default an omitted field, which is the wrong
		// contract for a call whose entire purpose is to set the value.
		if req.Priority == "" {
			c.JSON(http.StatusBadRequest, gin.H{"error": "priority is required"})
			return
		}
		priority, err := normalizeCoveragePriority(req.Priority)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}

		var reqRow models.ShiftCoverageRequest
		if err := db.Where("id = ? AND group_id = ?", requestID, groupIDParam).First(&reqRow).Error; err != nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "Coverage request not found"})
			return
		}

		if err := db.Model(&reqRow).Update("priority", priority).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to update coverage request priority"})
			return
		}
		reqRow.Priority = priority

		c.JSON(http.StatusOK, toCoverageRequestResponse(reqRow))
	}
}

type createCoverageRequestBatchItem struct {
	Date string `json:"date"`
	Hour int    `json:"hour"`
	// Priority, when set, overrides the batch-level default for this item
	// alone - e.g. "I need help Sat, Sun and Tue, but Sat is optional".
	// Empty falls back to the batch's top-level Priority.
	Priority string `json:"priority"`
}

type createCoverageRequestBatchRequest struct {
	Requests []createCoverageRequestBatchItem `json:"requests"`
	Priority string                           `json:"priority"`
}

type coverageRequestBatchSkipped struct {
	Date   string `json:"date"`
	Hour   int    `json:"hour"`
	Reason string `json:"reason"`
}

type coverageRequestBatchResponse struct {
	Created []coverageRequestResponse     `json:"created"`
	Skipped []coverageRequestBatchSkipped `json:"skipped"`
}

// CreateCoverageRequestsBatch flags several future occurrences of the
// caller's own recurring shifts as needing coverage in one call, so a
// volunteer out for a stretch (e.g. "I'm away all of next week") files them
// in a single round trip. Coalescing those into one group notification is
// the digest sweep's job, not this handler's - batching here saves the
// requests, not the emails. Self-service only - always creates on behalf of
// the caller - no on-behalf-of-another-member support, unlike
// CreateCoverageRequest.
// Each item may set its own Priority (e.g. "Sat is optional, Sun and Tue
// aren't") - an item that omits it falls back to the request's top-level
// Priority.
// Items that fail per-item validation (no matching slot, already an
// active request, past date) are skipped and reported rather than failing
// the whole batch; a structurally invalid item (bad date format,
// out-of-range hour) fails the whole request with 400, since that's a
// payload error, not a per-item business-rule rejection. Requires group
// membership (or site admin).
func CreateCoverageRequestsBatch(db *gorm.DB) gin.HandlerFunc {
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

		callerUserID, ok := middleware.GetUserID(c)
		if !ok {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "User context not found"})
			return
		}

		var req createCoverageRequestBatchRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid request body"})
			return
		}
		if len(req.Requests) == 0 {
			c.JSON(http.StatusBadRequest, gin.H{"error": "requests must not be empty"})
			return
		}
		const maxBatchItems = 200
		if len(req.Requests) > maxBatchItems {
			c.JSON(http.StatusBadRequest, gin.H{"error": fmt.Sprintf("requests must not exceed %d items", maxBatchItems)})
			return
		}
		priority, err := normalizeCoveragePriority(req.Priority)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}

		groupIDUint64, err := strconv.ParseUint(groupIDParam, 10, 32)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid group ID"})
			return
		}
		groupIDUint := uint(groupIDUint64)

		type parsedItem struct {
			date     time.Time
			hour     int
			priority string
		}
		parsedItems := make([]parsedItem, 0, len(req.Requests))
		for _, item := range req.Requests {
			date, err := time.Parse("2006-01-02", item.Date)
			if err != nil {
				c.JSON(http.StatusBadRequest, gin.H{"error": fmt.Sprintf("invalid date %q: must be in YYYY-MM-DD format", item.Date)})
				return
			}
			maxHour := maxHourFor(int(date.Weekday()))
			if item.Hour < 8 || item.Hour > maxHour {
				c.JSON(http.StatusBadRequest, gin.H{"error": fmt.Sprintf("invalid hour %d: must be between 8 and %d for %s", item.Hour, maxHour, item.Date)})
				return
			}
			itemPriority := priority
			if item.Priority != "" {
				itemPriority, err = normalizeCoveragePriority(item.Priority)
				if err != nil {
					c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
					return
				}
			}
			parsedItems = append(parsedItems, parsedItem{date: date, hour: item.Hour, priority: itemPriority})
		}

		response := coverageRequestBatchResponse{
			Created: make([]coverageRequestResponse, 0, len(parsedItems)),
			Skipped: make([]coverageRequestBatchSkipped, 0),
		}
		today := shelterclock.Today(shelterclock.Location(db))
		for _, item := range parsedItems {
			created, err := createOneCoverageRequest(db, today, groupIDUint, callerUserID, item.date, item.hour, item.priority)
			switch {
			case errors.Is(err, errPastDate), errors.Is(err, errDateTooFar), errors.Is(err, errNoMatchingSlot),
				errors.Is(err, errDuplicateRequest), errors.Is(err, errTooManyRequests):
				response.Skipped = append(response.Skipped, coverageRequestBatchSkipped{
					Date: item.date.Format("2006-01-02"), Hour: item.hour, Reason: err.Error(),
				})
			case err != nil:
				logging.WithContext(c.Request.Context()).WithFields(map[string]interface{}{
					"group_id": groupIDUint,
					"date":     item.date.Format("2006-01-02"),
					"hour":     item.hour,
				}).Error("Failed to create coverage request in batch", err)
				response.Skipped = append(response.Skipped, coverageRequestBatchSkipped{
					Date: item.date.Format("2006-01-02"), Hour: item.hour, Reason: "internal error, please try again",
				})
			default:
				response.Created = append(response.Created, toCoverageRequestResponse(created))
			}
		}

		c.JSON(http.StatusOK, response)

		// Announcement is the digest sweep's job - see the note in
		// CreateCoverageRequest. Created rows carry notified_at NULL and are
		// picked up once the quiet period elapses.
	}
}

type cancelCoverageRequestsBatchRequest struct {
	RequestIDs []uint `json:"request_ids"`
}

type coverageRequestCancelBatchSkipped struct {
	ID     uint   `json:"id"`
	Reason string `json:"reason"`
}

type coverageRequestCancelBatchResponse struct {
	Cancelled []coverageRequestResponse           `json:"cancelled"`
	Skipped   []coverageRequestCancelBatchSkipped `json:"skipped"`
}

// CancelCoverageRequestsBatch cancels several of the caller's own open
// coverage requests in one call, so withdrawing from a whole date range
// (e.g. "I requested coverage for two weeks but I'm back early") doesn't
// require cancelling one shift at a time. A group admin may also bulk-
// cancel other members' open requests (e.g. clearing stale requests for a
// member who left). Deliberately open-status only, for both self and
// admin - once a request is claimed, withdrawing it is a one-at-a-time
// action elsewhere (CancelCoverageRequest via the schedule overview), not
// a bulk one, since it means un-committing another volunteer who already
// stepped up. Per-item failures (not found, not open, not authorized) are
// skipped and reported rather than failing the whole batch, matching
// CreateCoverageRequestsBatch's partial-success shape.
func CancelCoverageRequestsBatch(db *gorm.DB) gin.HandlerFunc {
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

		callerUserID, ok := middleware.GetUserID(c)
		if !ok {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "User context not found"})
			return
		}

		var req cancelCoverageRequestsBatchRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid request body"})
			return
		}
		if len(req.RequestIDs) == 0 {
			c.JSON(http.StatusBadRequest, gin.H{"error": "request_ids must not be empty"})
			return
		}
		const maxBatchItems = 200
		if len(req.RequestIDs) > maxBatchItems {
			c.JSON(http.StatusBadRequest, gin.H{"error": fmt.Sprintf("request_ids must not exceed %d items", maxBatchItems)})
			return
		}

		isAdminCaller := callerCan(c, db, authz.ManageSchedule, groupIDParam)

		response := coverageRequestCancelBatchResponse{
			Cancelled: make([]coverageRequestResponse, 0, len(req.RequestIDs)),
			Skipped:   make([]coverageRequestCancelBatchSkipped, 0),
		}
		for _, requestID := range req.RequestIDs {
			var reqRow models.ShiftCoverageRequest
			if err := db.Where("id = ? AND group_id = ?", requestID, groupIDParam).First(&reqRow).Error; err != nil {
				response.Skipped = append(response.Skipped, coverageRequestCancelBatchSkipped{ID: requestID, Reason: "coverage request not found"})
				continue
			}

			isOwnRequest := reqRow.RequestedByUserID == callerUserID
			if !isOwnRequest && !isAdminCaller {
				response.Skipped = append(response.Skipped, coverageRequestCancelBatchSkipped{ID: requestID, Reason: "not authorized to cancel this request"})
				continue
			}
			if reqRow.Status != models.CoverageRequestOpen {
				reason := "coverage request is no longer open"
				switch reqRow.Status {
				case models.CoverageRequestClaimed:
					reason = "coverage request has already been claimed"
				case models.CoverageRequestCancelled:
					reason = "coverage request is already cancelled"
				}
				response.Skipped = append(response.Skipped, coverageRequestCancelBatchSkipped{ID: requestID, Reason: reason})
				continue
			}

			// Conditional update gated on status = open closes the race with a
			// concurrent claim/cancel landing between the read above and this
			// write, same technique as the single-item CancelCoverageRequest.
			result := db.Model(&models.ShiftCoverageRequest{}).
				Where("id = ? AND status = ?", reqRow.ID, models.CoverageRequestOpen).
				Update("status", models.CoverageRequestCancelled)
			if result.Error != nil {
				logging.WithContext(c.Request.Context()).WithFields(map[string]interface{}{
					"group_id":   groupIDParam,
					"request_id": requestID,
				}).Error("Failed to cancel coverage request in batch", result.Error)
				response.Skipped = append(response.Skipped, coverageRequestCancelBatchSkipped{ID: requestID, Reason: "internal error, please try again"})
				continue
			}
			if result.RowsAffected == 0 {
				// Someone else changed the request's state between our read
				// above and this write (a concurrent claim or cancel) - same
				// race window CancelCoverageRequest closes for the single-item
				// case.
				response.Skipped = append(response.Skipped, coverageRequestCancelBatchSkipped{ID: requestID, Reason: "coverage request is no longer open"})
				continue
			}

			reqRow.Status = models.CoverageRequestCancelled
			response.Cancelled = append(response.Cancelled, toCoverageRequestResponse(reqRow))
		}

		c.JSON(http.StatusOK, response)
	}
}

type claimCoverageRequestsBatchRequest struct {
	RequestIDs []uint `json:"request_ids"`
}

type coverageRequestClaimBatchSkipped struct {
	ID     uint   `json:"id"`
	Reason string `json:"reason"`
}

type coverageRequestClaimBatchResponse struct {
	Claimed []coverageRequestResponse          `json:"claimed"`
	Skipped []coverageRequestClaimBatchSkipped `json:"skipped"`
}

// ClaimCoverageRequestsBatch lets a member take several open coverage
// requests in one call, so covering a whole run of open shifts (e.g. a
// stretch someone dropped) doesn't require claiming them one at a time.
// Each item is validated and claimed independently - not found, not open,
// self-claim, or a conflicting commitment are skipped and reported rather
// than failing the whole batch, matching CancelCoverageRequestsBatch's
// partial-success shape - and every successful claim still goes through
// the same race-safe conditional update as the single-item
// ClaimCoverageRequest. Requires group membership (or site admin).
func ClaimCoverageRequestsBatch(db *gorm.DB, emailService *email.Service, groupMeService *groupme.Service) gin.HandlerFunc {
	return func(c *gin.Context) {
		rawDB := db
		db := middleware.GetDB(c, db)
		groupIDParam := c.Param("id")

		if !callerCan(c, db, authz.ManageOwnSchedule, groupIDParam) {
			c.JSON(http.StatusForbidden, gin.H{"error": "Access denied"})
			return
		}
		if !requireSchedulingEnabled(c, db, groupIDParam) {
			return
		}

		callerUserID, ok := middleware.GetUserID(c)
		if !ok {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "User context not found"})
			return
		}

		var req claimCoverageRequestsBatchRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid request body"})
			return
		}
		if len(req.RequestIDs) == 0 {
			c.JSON(http.StatusBadRequest, gin.H{"error": "request_ids must not be empty"})
			return
		}
		const maxBatchItems = 200
		if len(req.RequestIDs) > maxBatchItems {
			c.JSON(http.StatusBadRequest, gin.H{"error": fmt.Sprintf("request_ids must not exceed %d items", maxBatchItems)})
			return
		}

		response := coverageRequestClaimBatchResponse{
			Claimed: make([]coverageRequestResponse, 0, len(req.RequestIDs)),
			Skipped: make([]coverageRequestClaimBatchSkipped, 0),
		}
		claimedByRequester := make(map[uint][]models.ShiftCoverageRequest)

		for _, requestID := range req.RequestIDs {
			var claimed models.ShiftCoverageRequest
			err := db.Transaction(func(tx *gorm.DB) error {
				var reqRow models.ShiftCoverageRequest
				if err := tx.Where("id = ? AND group_id = ?", requestID, groupIDParam).First(&reqRow).Error; err != nil {
					return errRequestNotFound
				}
				if reqRow.Status != models.CoverageRequestOpen {
					return errRequestNotOpen
				}
				if reqRow.RequestedByUserID == callerUserID {
					return errSelfClaim
				}

				conflict, err := hasConflictingCommitment(tx, callerUserID, reqRow.Date, reqRow.Hour)
				if err != nil {
					return err
				}
				if conflict {
					return errClaimConflict
				}

				now := time.Now().UTC()
				result := tx.Model(&models.ShiftCoverageRequest{}).
					Where("id = ? AND status = ?", reqRow.ID, models.CoverageRequestOpen).
					Updates(map[string]interface{}{
						"status":             models.CoverageRequestClaimed,
						"claimed_by_user_id": callerUserID,
						"claimed_at":         now,
					})
				if result.Error != nil {
					return result.Error
				}
				if result.RowsAffected == 0 {
					return errRequestNotOpen
				}

				reqRow.Status = models.CoverageRequestClaimed
				reqRow.ClaimedByUserID = &callerUserID
				reqRow.ClaimedAt = &now
				claimed = reqRow
				return nil
			})

			switch {
			case errors.Is(err, errRequestNotFound):
				response.Skipped = append(response.Skipped, coverageRequestClaimBatchSkipped{ID: requestID, Reason: errRequestNotFound.Error()})
			case errors.Is(err, errRequestNotOpen):
				response.Skipped = append(response.Skipped, coverageRequestClaimBatchSkipped{ID: requestID, Reason: errRequestNotOpen.Error()})
			case errors.Is(err, errSelfClaim):
				response.Skipped = append(response.Skipped, coverageRequestClaimBatchSkipped{ID: requestID, Reason: errSelfClaim.Error()})
			case errors.Is(err, errClaimConflict):
				response.Skipped = append(response.Skipped, coverageRequestClaimBatchSkipped{ID: requestID, Reason: errClaimConflict.Error()})
			case err != nil:
				logging.WithContext(c.Request.Context()).WithFields(map[string]interface{}{
					"group_id":   groupIDParam,
					"request_id": requestID,
				}).Error("Failed to claim coverage request in batch", err)
				response.Skipped = append(response.Skipped, coverageRequestClaimBatchSkipped{ID: requestID, Reason: "internal error, please try again"})
			default:
				response.Claimed = append(response.Claimed, toCoverageRequestResponse(claimed))
				claimedByRequester[claimed.RequestedByUserID] = append(claimedByRequester[claimed.RequestedByUserID], claimed)
			}
		}

		c.JSON(http.StatusOK, response)

		for requesterID, claims := range claimedByRequester {
			notifyRequesterOfClaimBatch(rawDB, emailService, groupMeService, requesterID, callerUserID, claims)
		}
	}
}

// notifyRequesterOfClaimBatch tells one original requester their shifts are
// covered, summarizing every shift claimed from them in this batch in a
// single message - so a claimant covering several of the same person's
// shifts in one bulk action sends exactly one notification to that person,
// not one per shift, mirroring notifyOfReassignmentBatch's per-recipient
// batching for ReassignShiftsBatch. Runs in the background so it never
// delays the HTTP response.
func notifyRequesterOfClaimBatch(db *gorm.DB, emailService *email.Service, groupMeService *groupme.Service, requesterID, claimantID uint, claims []models.ShiftCoverageRequest) {
	if emailService == nil && groupMeService == nil {
		return
	}
	if len(claims) == 0 {
		return
	}
	go func() {
		bgCtx := context.Background()
		logger := logging.WithContext(bgCtx)

		var requester, claimant models.User
		if err := db.WithContext(bgCtx).First(&requester, requesterID).Error; err != nil {
			logger.Error("Failed to load requester for coverage claim batch notification", err)
			return
		}
		if err := db.WithContext(bgCtx).First(&claimant, claimantID).Error; err != nil {
			logger.Error("Failed to load claimant for coverage claim batch notification", err)
			return
		}

		sorted := append([]models.ShiftCoverageRequest(nil), claims...)
		sortShiftsByDateHour(sorted)
		shiftLabels := make([]string, 0, len(sorted))
		for _, claim := range sorted {
			shiftLabels = append(shiftLabels, fmt.Sprintf("%s on %s",
				formatSlotRangeLabel(int(claim.Date.Weekday()), claim.Hour), claim.Date.Format("Monday, January 2")))
		}

		title := "Your shifts are covered"
		verb := "shift is"
		if len(shiftLabels) > 1 {
			verb = "shifts are"
		}
		content := fmt.Sprintf("%s will cover your %s: %s.", displayName(claimant), verb, strings.Join(shiftLabels, "; "))

		groupID := sorted[0].GroupID
		if emailService != nil && emailService.IsConfigured() && requester.EmailNotificationsEnabled && scheduleEmailNotificationsEnabled() {
			if err := emailService.SendAnnouncementEmail(bgCtx, requester.Email, title, content); err != nil {
				logger.Error("Failed to send coverage claim batch email", err)
			}
		}
		if groupMeService != nil {
			if err := sendUpdateToGroupMe(bgCtx, db, groupMeService, groupID, title, content); err != nil {
				logger.Error("Failed to send coverage claim batch GroupMe message", err)
			}
		}
	}()
}

// ReopenCoverageRequest lets the current claimant of a claimed coverage
// request put it back into the open pool - e.g. they claimed a shift but
// something came up and they can no longer cover it, and rather than
// silently going back to the original requester (that's CancelCoverageRequest's
// job), they want ANY other member to be able to pick it up. The
// requested_by_user_id is deliberately left unchanged: the original
// requester still can't self-claim it (same as before it was ever
// claimed), but it reappears in their name on the Needs Coverage list and
// the schedule overview exactly like a freshly-created request would, so
// no other code path needs to know the difference. A group admin may also
// reopen a claim on the claimant's behalf (e.g. an unresponsive volunteer),
// and so may the original requester once the claimant's account is deleted:
// nobody is coming then, and there is no claimant left to do it.
func ReopenCoverageRequest(db *gorm.DB, emailService *email.Service, groupMeService *groupme.Service) gin.HandlerFunc {
	return func(c *gin.Context) {
		rawDB := db
		db := middleware.GetDB(c, db)
		groupIDParam := c.Param("id")

		if !callerCan(c, db, authz.ManageOwnSchedule, groupIDParam) {
			c.JSON(http.StatusForbidden, gin.H{"error": "Access denied"})
			return
		}
		if !requireSchedulingEnabled(c, db, groupIDParam) {
			return
		}

		callerUserID, ok := middleware.GetUserID(c)
		if !ok {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "User context not found"})
			return
		}

		requestID, err := strconv.ParseUint(c.Param("requestId"), 10, 32)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid request ID"})
			return
		}

		var reqRow models.ShiftCoverageRequest
		if err := db.Where("id = ? AND group_id = ?", requestID, groupIDParam).First(&reqRow).Error; err != nil {
			c.JSON(http.StatusNotFound, gin.H{"error": errRequestNotFound.Error()})
			return
		}

		if reqRow.Status == models.CoverageRequestCancelled {
			c.JSON(http.StatusConflict, gin.H{"error": "Coverage request is already cancelled"})
			return
		}
		if reqRow.Status == models.CoverageRequestOpen {
			c.JSON(http.StatusConflict, gin.H{"error": errRequestNotClaimed.Error()})
			return
		}
		// Reopening tells the whole group, which is no use for a past day.
		if reqRow.Date.Before(shelterclock.Today(shelterclock.Location(db))) {
			c.JSON(http.StatusConflict, gin.H{"error": "This shift is in the past"})
			return
		}

		isAdminCaller := callerCan(c, db, authz.ManageSchedule, groupIDParam)
		isOwnClaim := reqRow.ClaimedByUserID != nil && *reqRow.ClaimedByUserID == callerUserID
		claimantIsGone := false
		if !isOwnClaim && !isAdminCaller && reqRow.RequestedByUserID == callerUserID && reqRow.ClaimedByUserID != nil {
			var claimants int64
			if err := db.Model(&models.User{}).Where("id = ?", *reqRow.ClaimedByUserID).Count(&claimants).Error; err != nil {
				c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to reopen coverage request"})
				return
			}
			claimantIsGone = claimants == 0
		}
		if !isOwnClaim && !isAdminCaller && !claimantIsGone {
			c.JSON(http.StatusForbidden, gin.H{"error": "Cannot reopen this coverage request"})
			return
		}
		if !isAdminCaller && !mayReopenAgain(c.Request.Context(), db, callerUserID, reqRow.ID) {
			c.JSON(http.StatusTooManyRequests, gin.H{"error": "You've given shifts back too many times today. Please ask a group admin to reopen this one."})
			return
		}

		// Conditional update, gated on the state actually authorized above,
		// closes the race with a concurrent cancel/reopen landing between the
		// read above and this write, same technique used throughout this
		// file. An admin may reopen any claimed request; anyone else only
		// while the claimant checked above still has it.
		//
		// notified_at is stamped (if still NULL) in this same UPDATE, so the
		// row never becomes open-and-unannounced, not even for a moment. A
		// row claimed before the digest ever announced it would otherwise
		// be visible to a sweep tick between this write and the debounced
		// flush, and get a fresh-request email AND the reopen email.
		// The reopen flush announces it explicitly by id instead.
		reopenUpdates := map[string]interface{}{
			"status":             models.CoverageRequestOpen,
			"claimed_by_user_id": nil,
			"claimed_at":         nil,
			"notified_at":        gorm.Expr("COALESCE(notified_at, ?)", time.Now()),
		}
		var result *gorm.DB
		if isAdminCaller {
			result = db.Model(&models.ShiftCoverageRequest{}).
				Where("id = ? AND status = ?", reqRow.ID, models.CoverageRequestClaimed).
				Updates(reopenUpdates)
		} else {
			result = db.Model(&models.ShiftCoverageRequest{}).
				Where("id = ? AND claimed_by_user_id = ? AND status = ?", reqRow.ID, *reqRow.ClaimedByUserID, models.CoverageRequestClaimed).
				Updates(reopenUpdates)
		}
		if result.Error != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to reopen coverage request"})
			return
		}
		if result.RowsAffected == 0 {
			c.JSON(http.StatusConflict, gin.H{"error": "Coverage request is no longer claimed"})
			return
		}

		reqRow.Status = models.CoverageRequestOpen
		reqRow.ClaimedByUserID = nil
		reqRow.ClaimedAt = nil
		c.JSON(http.StatusOK, toCoverageRequestResponse(reqRow))

		// Claim the requester's open-but-never-announced requests right now,
		// synchronously, so the reopen announcement can carry them. The
		// periodic digest sweep ticks independently of this handler, on any
		// replica, purely off notified_at IS NULL: if one of those rows is
		// already past the sweep's quiet period, a tick landing inside
		// reopenDebounceWindow would announce it with fresh-request wording
		// and then the reopen email would follow seconds later - two emails
		// about overlapping shifts. Claiming here means exactly one of the two
		// paths announces each row.
		//
		// The reopen email lists ONLY the reopened shift(s) plus these
		// claimed never-announced siblings. Siblings the group was already
		// told about are left out: repeating an unchanged list buried the one
		// shift that actually changed, which is what made the incident's
		// emails read as duplicates.
		unannouncedIDs := claimUnannouncedCoverageRequests(rawDB, reqRow.GroupID, reqRow.RequestedByUserID)

		// Only a shift the group was already told about is "open again".
		// One claimed before its first announcement ever went out (inside
		// the digest's quiet period) is news to the group, so it's worded as
		// a normal request. reqRow was read while the row was still claimed,
		// and the sweep never touches claimed rows, so this is stable.
		wasAnnounced := reqRow.NotifiedAt != nil

		// Enqueue into the group's reopen batch so a second reopen in the
		// same group within reopenDebounceWindow joins this one's batch
		// instead of firing its own overlapping announcement (the incident
		// that prompted this - two reopens three seconds apart, two
		// overlapping full-group emails).
		coverageReopenDebouncer.enqueue(reqRow.GroupID, reqRow.RequestedByUserID, reqRow.ID, wasAnnounced, unannouncedIDs, reopenDebounceWindow,
			func(groupID uint, batch map[uint]map[uint]bool) {
				notifyGroupOfOpenCoverageRequestsForReopens(rawDB, emailService, groupMeService, groupID, batch)
			})
	}
}

type sendCoverageReminderResponse struct {
	RequestCount  int    `json:"request_count"`
	EmailQueued   bool   `json:"email_queued"`
	GroupMeQueued bool   `json:"groupme_queued"`
	Message       string `json:"message"`
}

// stampCoverageRequestsAsAnnounced marks exactly the given coverage request
// ids as announced. Scoped by id rather than by re-running whatever
// predicate selected them, so a row that starts matching that predicate only
// after the caller already read its announcement's content - and so was
// never actually included in it - is left alone for the digest sweep to
// pick up normally instead of being silently marked as told.
func stampCoverageRequestsAsAnnounced(db *gorm.DB, ids []uint) error {
	if len(ids) == 0 {
		return nil
	}
	return db.Model(&models.ShiftCoverageRequest{}).
		Where("id IN ? AND notified_at IS NULL", ids).
		Update("notified_at", time.Now()).Error
}

// claimUnannouncedCoverageRequests stamps the requester's open requests in
// the group that have never been announced (notified_at IS NULL) and
// returns the ids THIS call actually stamped. Each row is claimed with its
// own conditional update, so a row the digest sweep (on this or another
// replica) claimed first is not returned - that row's announcement belongs
// to the sweep, and including it here too would mention it twice. A request
// created after the read is left NULL for the sweep to announce normally.
func claimUnannouncedCoverageRequests(db *gorm.DB, groupID, requesterID uint) []uint {
	var candidateIDs []uint
	if err := db.Model(&models.ShiftCoverageRequest{}).
		Where("group_id = ? AND requested_by_user_id = ? AND status = ? AND notified_at IS NULL",
			groupID, requesterID, models.CoverageRequestOpen).
		Pluck("id", &candidateIDs).Error; err != nil {
		logging.WithField("group_id", groupID).
			Error("Failed to read unannounced coverage requests for reopen announcement", err)
		return nil
	}

	claimed := make([]uint, 0, len(candidateIDs))
	now := time.Now()
	for _, id := range candidateIDs {
		result := db.Model(&models.ShiftCoverageRequest{}).
			Where("id = ? AND notified_at IS NULL", id).
			Update("notified_at", now)
		if result.Error != nil {
			logging.WithField("request_id", id).
				Error("Failed to claim unannounced coverage request for reopen announcement; the digest sweep will announce it", result.Error)
			continue
		}
		if result.RowsAffected == 1 {
			claimed = append(claimed, id)
		}
	}
	return claimed
}

// stampCoverageRequestsAsAnnouncedFunc is stampCoverageRequestsAsAnnounced,
// indirected through a package variable so a test can substitute a spy and
// assert SendCoverageReminder actually calls it with the ids it read into
// its announcement - not, say, a reversion to re-running the selecting
// predicate a second time, which would silently widen what gets stamped to
// include a row filed after the read. Production code has no reason to
// reassign this outside a test.
var stampCoverageRequestsAsAnnouncedFunc = stampCoverageRequestsAsAnnounced

// SendCoverageReminder is a manual, admin-triggered broadcast covering
// every request currently open in the group, regardless of who requested
// it - unlike the automatic digest, which announces a requester's shifts
// once, when the coverage digest sweep first picks them up. It exists for
// requests that already had their digest go out and are still sitting
// unfilled days or weeks later, with no other way to re-notify the group
// about them. It also sends immediately, making it the escape hatch when
// something can't wait for the digest's quiet period.
func SendCoverageReminder(db *gorm.DB, emailService *email.Service, groupMeService *groupme.Service) gin.HandlerFunc {
	return func(c *gin.Context) {
		// rawDB is captured before the shadow below so the detached sends
		// use the unscoped handle rather than one bound to this request's
		// context, which is canceled the instant the handler returns.
		rawDB := db
		db := middleware.GetDB(c, db)
		groupIDParam := c.Param("id")

		if !callerCan(c, db, authz.ManageSchedule, groupIDParam) {
			c.JSON(http.StatusForbidden, gin.H{"error": "Admin access required"})
			return
		}
		if !requireSchedulingEnabled(c, db, groupIDParam) {
			return
		}

		groupIDUint64, err := strconv.ParseUint(groupIDParam, 10, 32)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid group ID"})
			return
		}
		groupIDUint := uint(groupIDUint64)

		today := shelterclock.Today(shelterclock.Location(db))
		var openRequests []models.ShiftCoverageRequest
		if err := db.Preload("RequestedByUser").
			Where("group_id = ? AND status = ? AND date >= ?", groupIDUint, models.CoverageRequestOpen, today).
			Order("requested_by_user_id, date, hour").
			Find(&openRequests).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to load coverage requests"})
			return
		}
		openRequests = withoutDeletedRequesters(openRequests)

		if len(openRequests) == 0 {
			c.JSON(http.StatusOK, sendCoverageReminderResponse{Message: "No open coverage requests to remind about."})
			return
		}

		var grp models.Group
		if err := db.Select("name", "groupme_enabled", "groupme_bot_id").First(&grp, groupIDUint).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to load group"})
			return
		}

		title := fmt.Sprintf("Reminder: coverage still needed in %s", grp.Name)
		content := buildMultiRequesterCoverageContent(openRequests, nil)

		resp := sendCoverageReminderResponse{RequestCount: len(openRequests)}

		// Mirrors notifyGroupOfOpenCoverageRequests: email is gated by the
		// same beta flag (GroupMe posts are not), and both run off-request
		// since this handler shouldn't block on delivery.
		//
		// Stamp before sending, for the same reason the reopen path does:
		// this broadcast covers every open request in the group, which
		// includes any still waiting in the digest queue. Leaving those
		// unstamped means the sweep announces the same shifts again a few
		// minutes later - the duplicate the digest exists to prevent.
		//
		// Stamped BY ID, from the exact rows already read into openRequests,
		// not by re-running the group/status/date predicate a second time.
		// Re-running it would stamp anything matching at that later instant,
		// including a request created in the gap between the read above and
		// this write - a row that was never part of the message that went
		// out, silently marked as told anyway and never revisited by the
		// sweep. Stamping by id can only mark what was actually announced.
		//
		// The sends are tracked so shutdown drains them: the rows are
		// already stamped, so a send cut short by a closing DB pool is lost
		// for good.
		willSend := (emailService != nil && emailService.IsConfigured() && scheduleEmailNotificationsEnabled()) ||
			(groupMeService != nil && grp.GroupMeEnabled && grp.GroupMeBotID != "")
		if willSend {
			ids := make([]uint, len(openRequests))
			for i, r := range openRequests {
				ids[i] = r.ID
			}
			if err := stampCoverageRequestsAsAnnouncedFunc(rawDB, ids); err != nil {
				logging.WithField("group_id", groupIDUint).
					Error("Failed to stamp coverage requests covered by the reminder; the digest sweep may re-announce them", err)
			}
		}

		if emailService != nil && emailService.IsConfigured() && scheduleEmailNotificationsEnabled() {
			resp.EmailQueued = true
			trackCoverageNotification(func() {
				bgCtx := context.Background()
				if err := sendGroupAnnouncementEmails(bgCtx, rawDB, emailService, groupIDUint, title, content); err != nil {
					logging.WithContext(bgCtx).Error("Error sending coverage reminder emails", err)
				}
			})
		}
		if groupMeService != nil && grp.GroupMeEnabled && grp.GroupMeBotID != "" {
			resp.GroupMeQueued = true
			trackCoverageNotification(func() {
				bgCtx := context.Background()
				if err := sendUpdateToGroupMe(bgCtx, rawDB, groupMeService, groupIDUint, title, content); err != nil {
					logging.WithContext(bgCtx).Error("Error sending coverage reminder to GroupMe", err)
				}
			})
		}

		if resp.EmailQueued || resp.GroupMeQueued {
			plural := "s"
			if resp.RequestCount == 1 {
				plural = ""
			}
			resp.Message = fmt.Sprintf("Reminder sent about %d open coverage request%s.", resp.RequestCount, plural)
		} else {
			resp.Message = "Email and GroupMe notifications aren't enabled for this group yet, so no reminder was sent."
		}

		c.JSON(http.StatusOK, resp)
	}
}
