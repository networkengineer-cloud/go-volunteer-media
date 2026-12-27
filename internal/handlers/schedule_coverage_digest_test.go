package handlers

import (
	"context"
	"errors"
	"net/http"
	"reflect"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/networkengineer-cloud/go-volunteer-media/internal/database"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/email"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"gorm.io/gorm"
)

// recordingEmailProvider implements email.Provider and keeps every send for
// inspection (recipient, subject, body) - unlike mockEmailProvider's plain
// counter (user_admin_test.go), which can't tell two combined announcements
// apart from one. Used only by tests that need to assert on content.
type recordingEmailProvider struct {
	mu    sync.Mutex
	sends []recordedEmail
}

type recordedEmail struct {
	to, subject, body string
}

func (m *recordingEmailProvider) SendEmail(_ context.Context, to, subject, body string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.sends = append(m.sends, recordedEmail{to: to, subject: subject, body: body})
	return nil
}
func (m *recordingEmailProvider) IsConfigured() bool      { return true }
func (m *recordingEmailProvider) GetProviderName() string { return "recording-mock" }

// notifyRecorder captures the (group, user) pairs a sweep decided to
// announce, standing in for the real email/GroupMe fan-out so these tests
// exercise the claim-and-batch logic without any notification services.
type notifyRecorder struct {
	mu    sync.Mutex
	calls []coverageDigestTarget
}

func (r *notifyRecorder) record(target coverageDigestTarget) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.calls = append(r.calls, target)
}

func (r *notifyRecorder) count() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.calls)
}

// withShortReopenDebounceWindow shrinks reopenDebounceWindow for the
// duration of a test, so it doesn't have to sleep out the real few-second
// window (or race its own 5-second "did it even try" timeout against it)
// to see a reopen's announcement actually fire.
func withShortReopenDebounceWindow(t *testing.T) {
	t.Helper()
	orig := reopenDebounceWindow
	reopenDebounceWindow = time.Millisecond
	t.Cleanup(func() { reopenDebounceWindow = orig })
}

// createDigestRequest inserts an open, unnotified coverage request whose
// created_at is backdated by age, so a test can place it inside or outside
// the quiet period without sleeping.
func createDigestRequest(t *testing.T, db *gorm.DB, groupID, userID uint, hour int, age time.Duration) *models.ShiftCoverageRequest {
	t.Helper()
	req := &models.ShiftCoverageRequest{
		GroupID:           groupID,
		RequestedByUserID: userID,
		Date:              time.Date(2026, 8, 18, 0, 0, 0, 0, time.UTC),
		Hour:              hour,
		Status:            models.CoverageRequestOpen,
	}
	if err := db.Create(req).Error; err != nil {
		t.Fatalf("Failed to create coverage request: %v", err)
	}
	// GORM sets created_at on insert, so backdate it in a second write.
	if err := db.Model(req).UpdateColumn("created_at", time.Now().Add(-age)).Error; err != nil {
		t.Fatalf("Failed to backdate coverage request: %v", err)
	}
	return req
}

func TestSweepCoverageDigests_SendsOneNotificationForABurst(t *testing.T) {
	db := SetupTestDB(t)
	requester, _, group := setupCoverageTestGroup(t, db)

	// Three consecutive one-hour shifts requested separately - the exact
	// shape that used to produce three emails.
	for _, hour := range []int{10, 11, 12} {
		createDigestRequest(t, db, group.ID, requester.ID, hour, 10*time.Minute)
	}

	rec := &notifyRecorder{}
	sweepCoverageDigests(db, rec.record)

	if got := rec.count(); got != 1 {
		t.Errorf("expected exactly 1 notification for a 3-shift burst, got %d", got)
	}

	var unstamped int64
	db.Model(&models.ShiftCoverageRequest{}).Where("notified_at IS NULL").Count(&unstamped)
	if unstamped != 0 {
		t.Errorf("expected all 3 requests stamped as notified, %d still unstamped", unstamped)
	}
}

func TestSweepCoverageDigests_LeavesRequestsInsideQuietPeriod(t *testing.T) {
	db := SetupTestDB(t)
	requester, _, group := setupCoverageTestGroup(t, db)

	// Just created - the volunteer may still be adding more shifts.
	createDigestRequest(t, db, group.ID, requester.ID, 10, 0)

	rec := &notifyRecorder{}
	sweepCoverageDigests(db, rec.record)

	if got := rec.count(); got != 0 {
		t.Errorf("expected no notification inside the quiet period, got %d", got)
	}

	var unstamped int64
	db.Model(&models.ShiftCoverageRequest{}).Where("notified_at IS NULL").Count(&unstamped)
	if unstamped != 1 {
		t.Errorf("expected the request to stay unstamped for a later tick, got %d unstamped", unstamped)
	}
}

func TestSweepCoverageDigests_WaitsForAStraddlingBurstToFinish(t *testing.T) {
	// The quiet period means "this volunteer has stopped adding shifts",
	// not "this row is old enough". A burst that straddles the cutoff - one
	// shift flagged well before it, another still inside it - must wait, or
	// the old shift is announced alone now and the new one announced again
	// a minute later: the same two-email split the digest exists to stop.
	db := SetupTestDB(t)
	requester, _, group := setupCoverageTestGroup(t, db)

	createDigestRequest(t, db, group.ID, requester.ID, 10, 10*time.Minute)
	stillTyping := createDigestRequest(t, db, group.ID, requester.ID, 11, 30*time.Second)

	rec := &notifyRecorder{}
	sweepCoverageDigests(db, rec.record)

	if got := rec.count(); got != 0 {
		t.Fatalf("expected the digest to wait for the in-progress burst, got %d notification(s)", got)
	}
	var unstamped int64
	db.Model(&models.ShiftCoverageRequest{}).Where("notified_at IS NULL").Count(&unstamped)
	if unstamped != 2 {
		t.Errorf("expected both requests left for a later tick, got %d unstamped", unstamped)
	}

	// The volunteer stops; the whole burst now clears in one announcement.
	if err := db.Model(stillTyping).UpdateColumn("created_at", time.Now().Add(-10*time.Minute)).Error; err != nil {
		t.Fatalf("Failed to age the second request: %v", err)
	}
	sweepCoverageDigests(db, rec.record)

	if got := rec.count(); got != 1 {
		t.Errorf("expected exactly 1 notification covering the finished burst, got %d", got)
	}
	db.Model(&models.ShiftCoverageRequest{}).Where("notified_at IS NULL").Count(&unstamped)
	if unstamped != 0 {
		t.Errorf("expected both requests stamped, %d still unstamped", unstamped)
	}
}

// Fix 6. Waiting for the requester to go quiet has no upper bound on its
// own: someone who adds a shift every couple of minutes keeps resetting
// MAX(created_at), so the target never becomes eligible and the group is
// never told at all. A hard cap makes the burst ship regardless once its
// OLDEST pending request passes coverageDigestMaxDelay.
func TestSweepCoverageDigests_HardCapDefeatsAnEndlessBurst(t *testing.T) {
	db := SetupTestDB(t)
	requester, _, group := setupCoverageTestGroup(t, db)

	// Oldest pending request is past the hard cap...
	createDigestRequest(t, db, group.ID, requester.ID, 10, coverageDigestMaxDelay+time.Minute)
	// ...but the volunteer is still adding, so the quiet period never elapses.
	createDigestRequest(t, db, group.ID, requester.ID, 11, 10*time.Second)

	rec := &notifyRecorder{}
	sweepCoverageDigests(db, rec.record)

	if got := rec.count(); got != 1 {
		t.Errorf("expected the hard cap to force one announcement, got %d", got)
	}

	// The whole burst ships together, the still-fresh shift included, so the
	// next tick has nothing left to announce separately.
	var unstamped int64
	db.Model(&models.ShiftCoverageRequest{}).Where("notified_at IS NULL").Count(&unstamped)
	if unstamped != 0 {
		t.Errorf("expected the hard cap to sweep the whole burst, %d left unstamped", unstamped)
	}
}

func TestSweepCoverageDigests_SecondSweepSendsNothing(t *testing.T) {
	db := SetupTestDB(t)
	requester, _, group := setupCoverageTestGroup(t, db)
	createDigestRequest(t, db, group.ID, requester.ID, 10, 10*time.Minute)

	rec := &notifyRecorder{}
	sweepCoverageDigests(db, rec.record)
	sweepCoverageDigests(db, rec.record)

	if got := rec.count(); got != 1 {
		t.Errorf("expected the claimed request to notify exactly once across two ticks, got %d", got)
	}
}

func TestSweepCoverageDigests_IgnoresNonOpenRequests(t *testing.T) {
	db := SetupTestDB(t)
	requester, other, group := setupCoverageTestGroup(t, db)

	// Cancelled and claimed during the quiet window - neither should
	// trigger a "coverage needed" announcement.
	cancelled := createDigestRequest(t, db, group.ID, requester.ID, 10, 10*time.Minute)
	if err := db.Model(cancelled).Update("status", models.CoverageRequestCancelled).Error; err != nil {
		t.Fatalf("Failed to cancel request: %v", err)
	}
	claimed := createDigestRequest(t, db, group.ID, requester.ID, 11, 10*time.Minute)
	if err := db.Model(claimed).Updates(map[string]interface{}{
		"status":             models.CoverageRequestClaimed,
		"claimed_by_user_id": other.ID,
	}).Error; err != nil {
		t.Fatalf("Failed to claim request: %v", err)
	}

	rec := &notifyRecorder{}
	sweepCoverageDigests(db, rec.record)

	if got := rec.count(); got != 0 {
		t.Errorf("expected no notification when nothing is still open, got %d", got)
	}
}

func TestSweepCoverageDigests_SeparatesRequestersAndGroups(t *testing.T) {
	db := SetupTestDB(t)
	requester, other, group := setupCoverageTestGroup(t, db)
	secondGroup := CreateTestGroup(t, db, "Cats", "Cat volunteers")

	createDigestRequest(t, db, group.ID, requester.ID, 10, 10*time.Minute)
	createDigestRequest(t, db, group.ID, requester.ID, 11, 10*time.Minute)
	createDigestRequest(t, db, group.ID, other.ID, 14, 10*time.Minute)
	createDigestRequest(t, db, secondGroup.ID, requester.ID, 9, 10*time.Minute)

	rec := &notifyRecorder{}
	sweepCoverageDigests(db, rec.record)

	// One per (group, requester) pair: requester+Dogs, other+Dogs,
	// requester+Cats. The two requester+Dogs rows coalesce.
	if got := rec.count(); got != 3 {
		t.Errorf("expected 3 notifications (one per group/requester pair), got %d", got)
	}
}

func TestStartCoverageDigestSweep_StopDoesNotLeakGoroutine(t *testing.T) {
	db := SetupTestDB(t)

	stop := StartCoverageDigestSweep(db, nil, nil, 10*time.Millisecond)

	done := make(chan struct{})
	go func() {
		stop()
		close(done)
	}()

	select {
	case <-done:
	case <-time.After(coverageDigestStopTimeout + 2*time.Second):
		t.Fatal("stop() did not return - sweep goroutine leaked")
	}

	// Calling stop() twice must not panic on a double close.
	stop()
}

// TestCoverageDigest_EmailGatedByScheduleFlag exercises the actual SendEmail
// call through the sweep's real notifier, not scheduleEmailNotificationsEnabled()
// in isolation, so a regression that gates the wrong condition is caught
// here. This assertion used to live on CreateCoverageRequest; announcement
// moved to the sweep, so the gate has to be verified where the send now
// happens.
func TestCoverageDigest_EmailGatedByScheduleFlag(t *testing.T) {
	setup := func(t *testing.T) (*gorm.DB, *mockEmailProvider, coverageDigestTarget) {
		t.Helper()
		db := SetupTestDB(t)
		requester, other, group := setupCoverageTestGroup(t, db)
		if err := db.Model(other).Update("email_notifications_enabled", true).Error; err != nil {
			t.Fatalf("Failed to enable other's email notifications: %v", err)
		}
		createDigestRequest(t, db, group.ID, requester.ID, 10, 10*time.Minute)
		return db, &mockEmailProvider{}, coverageDigestTarget{GroupID: group.ID, RequestedByUserID: requester.ID}
	}

	t.Run("no email is sent while the flag is unset (default)", func(t *testing.T) {
		t.Setenv("SCHEDULE_EMAIL_NOTIFICATIONS_ENABLED", "")
		db, provider, _ := setup(t)
		emailSvc := email.NewServiceWithProvider(provider, db)

		sweepCoverageDigests(db, coverageDigestNotifier(db, emailSvc, nil))

		time.Sleep(50 * time.Millisecond)
		if got := provider.sendCount(); got != 0 {
			t.Fatalf("Expected no coverage digest email while the flag is off, got %d", got)
		}
	})

	t.Run("an email is sent once the flag is enabled", func(t *testing.T) {
		t.Setenv("SCHEDULE_EMAIL_NOTIFICATIONS_ENABLED", "true")
		db, provider, _ := setup(t)
		emailSvc := email.NewServiceWithProvider(provider, db)

		sweepCoverageDigests(db, coverageDigestNotifier(db, emailSvc, nil))

		time.Sleep(50 * time.Millisecond)
		if got := provider.sendCount(); got == 0 {
			t.Fatal("Expected a coverage digest email to be sent while the flag is on, got none")
		}
	})
}

// Fix 1. RunMigrations runs on every process start - each API pod boot, each
// scale-up, each `make seed` - so its notified_at backfill must not treat
// "notified_at IS NULL" as "legacy row". That condition IS the sweep's work
// queue: stamping it unconditionally means any restart inside the quiet
// period silently discards every pending announcement, with nothing logged.
func TestCoverageDigestBackfill_DoesNotDiscardPendingAnnouncements(t *testing.T) {
	db := SetupTestDB(t)
	requester, _, group := setupCoverageTestGroup(t, db)

	// The deploy that introduced the column: its one-time backfill runs here.
	if err := database.RunMigrations(db); err != nil {
		t.Fatalf("Failed to run initial migrations: %v", err)
	}

	createDigestRequest(t, db, group.ID, requester.ID, 10, 10*time.Minute)

	// A second process boots (autoscale, restart, redeploy) and migrates
	// again. The pending request above must survive it.
	if err := database.RunMigrations(db); err != nil {
		t.Fatalf("Failed to re-run migrations: %v", err)
	}

	rec := &notifyRecorder{}
	sweepCoverageDigests(db, rec.record)

	if got := rec.count(); got != 1 {
		t.Errorf("expected the pending request to still be announced after a restart, got %d notification(s)", got)
	}
}

// Fix 2. The NOT EXISTS subquery in claimCoverageDigest is the only thing
// distinguishing it from a plain UPDATE, and the only hand-written SQL here.
// It re-checks the quiet period at claim time so a request that lands
// between the read and the write makes the claim find nothing, keeping the
// burst together instead of announcing it without its newest shift. Deleting
// the subquery must fail this test.
func TestClaimCoverageDigest_RefusesWhenANewerRequestLandedAfterTheRead(t *testing.T) {
	db := SetupTestDB(t)
	requester, _, group := setupCoverageTestGroup(t, db)
	createDigestRequest(t, db, group.ID, requester.ID, 10, 10*time.Minute)

	cutoff := time.Now().Add(-coverageDigestQuietPeriod)
	hardCutoff := time.Now().Add(-coverageDigestMaxDelay)
	targets, err := pendingCoverageDigestTargets(db, cutoff, hardCutoff)
	if err != nil {
		t.Fatalf("read targets: %v", err)
	}
	if len(targets) != 1 {
		t.Fatalf("expected 1 pending target, got %d", len(targets))
	}

	// The volunteer adds another shift in the gap between read and claim.
	createDigestRequest(t, db, group.ID, requester.ID, 11, 0)

	claimed, err := claimCoverageDigest(db, cutoff, hardCutoff, targets[0])
	if err != nil {
		t.Fatalf("claim: %v", err)
	}
	if len(claimed) != 0 {
		t.Error("expected the claim to be refused so the whole burst waits for the next tick")
	}

	var unstamped int64
	db.Model(&models.ShiftCoverageRequest{}).Where("notified_at IS NULL").Count(&unstamped)
	if unstamped != 2 {
		t.Errorf("expected both requests left unstamped, got %d unstamped", unstamped)
	}
}

// blockingEmailProvider signals when a send begins and holds it open until
// released, so a test can observe whether the caller is still inside the
// send or has detached it to a goroutine.
type blockingEmailProvider struct {
	started chan struct{}
	release chan struct{}
	once    sync.Once
	mu      sync.Mutex
	sends   int
}

func (m *blockingEmailProvider) SendEmail(_ context.Context, _, _, _ string) error {
	m.once.Do(func() { close(m.started) })
	<-m.release
	m.mu.Lock()
	m.sends++
	m.mu.Unlock()
	return nil
}
func (m *blockingEmailProvider) IsConfigured() bool      { return true }
func (m *blockingEmailProvider) GetProviderName() string { return "blocking-mock" }

// Fix 3. stop() promises that nothing is still writing to the database once
// it returns, so cmd/api/main.go can close the connection pool immediately
// afterwards. That promise rests on notifyGroupOfOpenCoverageRequests
// sending synchronously - if it detaches the send to a goroutine, a SIGTERM
// just after a claim closes the pool underneath it and the announcement is
// lost permanently, because its rows are already stamped.
//
// This drives the REAL notifier rather than an injected stub: stubbing it
// would assert only that the sweep waits for whatever notify does, which
// stays true however the notifier behaves internally.
func TestNotifyGroupOfOpenCoverageRequests_SendsSynchronously(t *testing.T) {
	t.Setenv("SCHEDULE_EMAIL_NOTIFICATIONS_ENABLED", "true")
	db := SetupTestDB(t)
	requester, other, group := setupCoverageTestGroup(t, db)
	if err := db.Model(other).Update("email_notifications_enabled", true).Error; err != nil {
		t.Fatalf("Failed to enable recipient email: %v", err)
	}
	pending := createDigestRequest(t, db, group.ID, requester.ID, 10, 10*time.Minute)

	provider := &blockingEmailProvider{started: make(chan struct{}), release: make(chan struct{})}
	emailSvc := email.NewServiceWithProvider(provider, db)

	returned := make(chan struct{})
	go func() {
		notifyGroupOfOpenCoverageRequests(db, emailSvc, nil, group.ID, requester.ID, []uint{pending.ID})
		close(returned)
	}()

	select {
	case <-provider.started:
	case <-time.After(5 * time.Second):
		t.Fatal("the notifier never attempted a send")
	}

	// The send is open. A synchronous notifier is still inside it.
	select {
	case <-returned:
		t.Fatal("notifyGroupOfOpenCoverageRequests returned while its send was still in flight - it detached the send, so the sweep's stop() can no longer guarantee the DB pool is safe to close")
	case <-time.After(100 * time.Millisecond):
	}

	close(provider.release)
	select {
	case <-returned:
	case <-time.After(5 * time.Second):
		t.Fatal("notifier did not return after its send completed")
	}
}

// Fix 7. ReopenCoverageRequest announces inline, so the row it reopens must
// be stamped as announced too. Otherwise it goes back to status=open with
// notified_at NULL, the sweep sees pending work, and the group is told a
// second time about a shift it was just told about - the exact double-send
// this sweep exists to prevent.
func TestReopenCoverageRequest_DoesNotLeaveWorkForTheDigestSweep(t *testing.T) {
	withShortReopenDebounceWindow(t)
	db := SetupTestDB(t)
	requester, claimant, group := setupCoverageTestGroup(t, db)
	date, _ := time.Parse("2006-01-02", nextWeekday(time.Tuesday))
	reqRow := createOpenCoverageRequest(t, db, group.ID, requester.ID, 2, 10, date)

	// Claimed INSIDE the quiet period, i.e. before the digest ever announced
	// it - so notified_at is still NULL. That is the only state in which the
	// reopen can leave pending work behind; a request claimed after its
	// digest went out is already stamped and cannot regress.
	if err := db.Model(reqRow).Updates(map[string]interface{}{
		"status":             models.CoverageRequestClaimed,
		"claimed_by_user_id": claimant.ID,
		"claimed_at":         time.Now(),
	}).Error; err != nil {
		t.Fatalf("Failed to claim request: %v", err)
	}
	var stamped int64
	db.Model(&models.ShiftCoverageRequest{}).Where("id = ? AND notified_at IS NOT NULL", reqRow.ID).Count(&stamped)
	if stamped != 0 {
		t.Fatalf("test setup is wrong: the request must be unannounced before the reopen")
	}
	if w := performReopenCoverageRequest(db, claimant.ID, false, group.ID, reqRow.ID); w.Code != 200 {
		t.Fatalf("Expected reopen to succeed, got %d: %s", w.Code, w.Body.String())
	}

	// Backdate so the row is past the quiet period and would be picked up -
	// and sweep immediately, WITHOUT waiting for the debounced flush to run
	// first. The flush's own stamp alone cannot be what keeps the sweep
	// quiet here; this is exactly the window in which it hasn't fired yet.
	// What has to keep the sweep quiet is the reopen handler's own
	// synchronous stamp, made before it ever enqueues into the debouncer.
	if err := db.Model(&models.ShiftCoverageRequest{}).Where("id = ?", reqRow.ID).
		UpdateColumn("created_at", time.Now().Add(-10*time.Minute)).Error; err != nil {
		t.Fatalf("Failed to backdate: %v", err)
	}

	rec := &notifyRecorder{}
	sweepCoverageDigests(db, rec.record)

	if got := rec.count(); got != 0 {
		t.Errorf("reopen already announced this request; expected the sweep to stay quiet, got %d notification(s)", got)
	}

	WaitForPendingCoverageNotifications()
}

// Round-2 finding 1. The reopen announcement carries the requester's
// never-announced siblings along with the reopened shift, so it must also
// stamp those siblings - otherwise the digest sweep announces them a second
// time a few minutes later. The stamp has to cover what the announcement
// actually covered.
func TestReopenCoverageRequest_StampsEveryShiftItsAnnouncementCovered(t *testing.T) {
	withShortReopenDebounceWindow(t)
	db := SetupTestDB(t)
	requester, claimant, group := setupCoverageTestGroup(t, db)
	date, _ := time.Parse("2006-01-02", nextWeekday(time.Tuesday))

	// A sibling shift the requester flagged a minute ago: still unannounced,
	// still sitting in the digest queue.
	sibling := createDigestRequest(t, db, group.ID, requester.ID, 11, time.Minute)

	// A different shift of theirs, previously claimed, now handed back.
	reopened := createOpenCoverageRequest(t, db, group.ID, requester.ID, 2, 10, date)
	if err := db.Model(reopened).Updates(map[string]interface{}{
		"status":             models.CoverageRequestClaimed,
		"claimed_by_user_id": claimant.ID,
		"claimed_at":         time.Now(),
	}).Error; err != nil {
		t.Fatalf("Failed to claim: %v", err)
	}
	if w := performReopenCoverageRequest(db, claimant.ID, false, group.ID, reopened.ID); w.Code != 200 {
		t.Fatalf("Expected reopen to succeed, got %d: %s", w.Code, w.Body.String())
	}
	WaitForPendingCoverageNotifications()

	// The reopen's announcement listed both shifts, so both are now told.
	var stillPending int64
	db.Model(&models.ShiftCoverageRequest{}).
		Where("group_id = ? AND requested_by_user_id = ? AND notified_at IS NULL", group.ID, requester.ID).
		Count(&stillPending)
	if stillPending != 0 {
		t.Errorf("expected the reopen to stamp every shift its announcement listed, %d left pending", stillPending)
	}

	// Age the sibling past the quiet period: the sweep must stay quiet.
	if err := db.Model(&models.ShiftCoverageRequest{}).Where("id = ?", sibling.ID).
		UpdateColumn("created_at", time.Now().Add(-10*time.Minute)).Error; err != nil {
		t.Fatalf("Failed to backdate sibling: %v", err)
	}
	rec := &notifyRecorder{}
	sweepCoverageDigests(db, rec.record)

	if got := rec.count(); got != 0 {
		t.Errorf("the reopen already announced these shifts; expected no second announcement, got %d", got)
	}
}

// Round-2 finding 2. The reopen announces off-request so the caller isn't
// blocked on email delivery, but that goroutine writes to the database after
// the handler returns. Shutdown must drain it, exactly as it drains the
// write-path embed goroutines - otherwise the pool closes mid-send and the
// announcement is lost with its rows already stamped.
func TestWaitForPendingCoverageNotifications_DrainsInFlightSends(t *testing.T) {
	started := make(chan struct{})
	release := make(chan struct{})
	finished := make(chan struct{})

	trackCoverageNotification(func() {
		close(started)
		<-release
		close(finished)
	})

	<-started

	drained := make(chan struct{})
	go func() {
		WaitForPendingCoverageNotifications()
		close(drained)
	}()

	time.Sleep(100 * time.Millisecond)
	select {
	case <-drained:
		t.Fatal("WaitForPendingCoverageNotifications returned while a send was still in flight")
	default:
	}

	close(release)
	<-finished
	select {
	case <-drained:
	case <-time.After(coverageNotifyDrainTimeout + 2*time.Second):
		t.Fatal("WaitForPendingCoverageNotifications never returned")
	}
}

// Round-3 finding 1. The reminder broadcasts every open request in the
// group, which includes rows still waiting in the digest queue. If it
// doesn't stamp them, the sweep announces the same shifts again minutes
// later. Same rule as the reopen path: whatever an announcement covered
// must be marked as told.
func TestSendCoverageReminder_StampsThePendingShiftsItAnnounced(t *testing.T) {
	t.Setenv("SCHEDULE_EMAIL_NOTIFICATIONS_ENABLED", "true")
	db := SetupTestDB(t)
	requester, _, group := setupCoverageTestGroup(t, db)
	admin := CreateTestUser(t, db, "reminder-admin", "reminder-admin@example.com", "password123", false)
	AddUserToGroupWithAdmin(t, db, admin.ID, group.ID, true)

	// Two shifts the volunteer just flagged: announced by nobody yet.
	future := time.Now().UTC().AddDate(0, 0, 7).Truncate(24 * time.Hour)
	for _, hour := range []int{10, 11} {
		req := &models.ShiftCoverageRequest{
			GroupID: group.ID, RequestedByUserID: requester.ID,
			Date: future, Hour: hour, Status: models.CoverageRequestOpen,
		}
		if err := db.Create(req).Error; err != nil {
			t.Fatalf("Failed to create request: %v", err)
		}
	}

	provider := &mockEmailProvider{}
	emailSvc := email.NewServiceWithProvider(provider, db)
	if w := performSendCoverageReminder(db, emailSvc, admin.ID, false, group.ID); w.Code != 200 {
		t.Fatalf("Expected reminder to succeed, got %d: %s", w.Code, w.Body.String())
	}
	WaitForPendingCoverageNotifications()

	var pending int64
	db.Model(&models.ShiftCoverageRequest{}).Where("notified_at IS NULL").Count(&pending)
	if pending != 0 {
		t.Errorf("the reminder announced these shifts; expected them stamped, %d left pending", pending)
	}

	// Age them past the quiet period: the sweep must stay quiet.
	if err := db.Model(&models.ShiftCoverageRequest{}).Where("1 = 1").
		UpdateColumn("created_at", time.Now().Add(-10*time.Minute)).Error; err != nil {
		t.Fatalf("Failed to backdate: %v", err)
	}
	rec := &notifyRecorder{}
	sweepCoverageDigests(db, rec.record)
	if got := rec.count(); got != 0 {
		t.Errorf("the reminder already told the group; expected no digest announcement, got %d", got)
	}
}

// Round-3 finding 3. TestWaitForPendingCoverageNotifications_DrainsInFlightSends
// calls trackCoverageNotification directly, which proves the helper works but
// not that the reopen path actually uses it - swapping that call for a bare
// `go` left the whole suite green. This drives the real handler.
func TestReopenCoverageRequest_ItsAnnouncementIsDrainedAtShutdown(t *testing.T) {
	withShortReopenDebounceWindow(t)
	t.Setenv("SCHEDULE_EMAIL_NOTIFICATIONS_ENABLED", "true")
	db := SetupTestDB(t)
	requester, claimant, group := setupCoverageTestGroup(t, db)
	if err := db.Model(claimant).Update("email_notifications_enabled", true).Error; err != nil {
		t.Fatalf("Failed to enable recipient email: %v", err)
	}
	date, _ := time.Parse("2006-01-02", nextWeekday(time.Tuesday))
	reqRow := createOpenCoverageRequest(t, db, group.ID, requester.ID, 2, 10, date)
	if err := db.Model(reqRow).Updates(map[string]interface{}{
		"status":             models.CoverageRequestClaimed,
		"claimed_by_user_id": claimant.ID,
		"claimed_at":         time.Now(),
	}).Error; err != nil {
		t.Fatalf("Failed to claim: %v", err)
	}

	provider := &blockingEmailProvider{started: make(chan struct{}), release: make(chan struct{})}
	emailSvc := email.NewServiceWithProvider(provider, db)

	if w := performReopenCoverageRequestWithEmail(db, emailSvc, claimant.ID, false, group.ID, reqRow.ID); w.Code != 200 {
		t.Fatalf("Expected reopen to succeed, got %d: %s", w.Code, w.Body.String())
	}

	select {
	case <-provider.started:
	case <-time.After(5 * time.Second):
		t.Fatal("the reopen never attempted its announcement")
	}

	drained := make(chan struct{})
	go func() {
		WaitForPendingCoverageNotifications()
		close(drained)
	}()

	time.Sleep(100 * time.Millisecond)
	select {
	case <-drained:
		t.Fatal("shutdown drain returned while the reopen's announcement was still in flight - the send is untracked, so the DB pool could close underneath it")
	default:
	}

	close(provider.release)
	select {
	case <-drained:
	case <-time.After(coverageNotifyDrainTimeout + 2*time.Second):
		t.Fatal("drain never returned")
	}
}

// Independent-review finding: this is the incident's own scenario (two
// reopens, different requesters, seconds apart) and had no committed test
// at all - only a throwaway probe the reviewer wrote and deleted. Asserts
// the actual recipient-facing outcome: one email, not two, with wording
// that says a shift is available again.
func TestReopenCoverageRequest_TwoReopensAcrossRequestersCoalesceIntoOneEmail(t *testing.T) {
	t.Setenv("SCHEDULE_EMAIL_NOTIFICATIONS_ENABLED", "true")
	db := SetupTestDB(t)
	requester, claimant, group := setupCoverageTestGroup(t, db)
	otherRequester := CreateTestUser(t, db, "requester2", "requester2@example.com", "password123", false)
	AddUserToGroupWithAdmin(t, db, otherRequester.ID, group.ID, false)
	recipient := CreateTestUser(t, db, "recipient", "recipient@example.com", "password123", false)
	AddUserToGroupWithAdmin(t, db, recipient.ID, group.ID, false)
	if err := db.Model(recipient).Update("email_notifications_enabled", true).Error; err != nil {
		t.Fatalf("Failed to enable recipient email: %v", err)
	}

	date, _ := time.Parse("2006-01-02", nextWeekday(time.Tuesday))
	reqA := createOpenCoverageRequest(t, db, group.ID, requester.ID, 2, 10, date)
	reqB := createOpenCoverageRequest(t, db, group.ID, otherRequester.ID, 2, 11, date)
	// Both were announced to the group before being claimed, so handing
	// them back really is "open again".
	if err := db.Model(&models.ShiftCoverageRequest{}).Where("id IN ?", []uint{reqA.ID, reqB.ID}).
		Update("notified_at", time.Now().Add(-time.Hour)).Error; err != nil {
		t.Fatalf("Failed to mark announced: %v", err)
	}
	if w := performClaimCoverageRequest(db, claimant.ID, group.ID, reqA.ID); w.Code != http.StatusOK {
		t.Fatalf("Expected claim A to succeed, got %d: %s", w.Code, w.Body.String())
	}
	if w := performClaimCoverageRequest(db, claimant.ID, group.ID, reqB.ID); w.Code != http.StatusOK {
		t.Fatalf("Expected claim B to succeed, got %d: %s", w.Code, w.Body.String())
	}

	orig := reopenDebounceWindow
	reopenDebounceWindow = 500 * time.Millisecond
	t.Cleanup(func() { reopenDebounceWindow = orig })

	provider := &recordingEmailProvider{}
	emailSvc := email.NewServiceWithProvider(provider, db)

	// Two reopens, different requesters, landing well inside the same
	// debounce window - exactly the incident's "three seconds apart".
	if w := performReopenCoverageRequestWithEmail(db, emailSvc, claimant.ID, false, group.ID, reqA.ID); w.Code != http.StatusOK {
		t.Fatalf("Expected reopen A to succeed, got %d: %s", w.Code, w.Body.String())
	}
	if w := performReopenCoverageRequestWithEmail(db, emailSvc, claimant.ID, false, group.ID, reqB.ID); w.Code != http.StatusOK {
		t.Fatalf("Expected reopen B to succeed, got %d: %s", w.Code, w.Body.String())
	}

	WaitForPendingCoverageNotifications()

	var toRecipient []recordedEmail
	for _, e := range provider.sends {
		if e.to == recipient.Email {
			toRecipient = append(toRecipient, e)
		}
	}
	if len(toRecipient) != 1 {
		t.Fatalf("Expected exactly 1 combined email to the recipient, got %d", len(toRecipient))
	}
	if !strings.Contains(toRecipient[0].subject, "Coverage needed again") {
		t.Errorf("Expected subject to read 'Coverage needed again', got %q", toRecipient[0].subject)
	}
	body := toRecipient[0].body
	if strings.Count(body, "is open again") != 2 {
		t.Errorf("Expected both reopened shifts worded as open again, got %q", body)
	}
	for _, u := range []*models.User{requester, otherRequester} {
		if !strings.Contains(body, displayName(*u)) {
			t.Errorf("Expected the combined email to include %s's shift, got %q", displayName(*u), body)
		}
	}
}

// A shift claimed before the group was ever told about it (inside the
// digest's quiet period) is news when it's handed back, not "open again":
// the email must read as a normal request, and exactly one email goes out.
func TestReopenCoverageRequest_NeverAnnouncedShiftReadsAsNormalRequest(t *testing.T) {
	withShortReopenDebounceWindow(t)
	t.Setenv("SCHEDULE_EMAIL_NOTIFICATIONS_ENABLED", "true")
	db := SetupTestDB(t)
	requester, claimant, group := setupCoverageTestGroup(t, db)
	if err := db.Model(claimant).Update("email_notifications_enabled", true).Error; err != nil {
		t.Fatalf("Failed to enable recipient email: %v", err)
	}
	date, _ := time.Parse("2006-01-02", nextWeekday(time.Tuesday))
	reqRow := createOpenCoverageRequest(t, db, group.ID, requester.ID, 2, 10, date)
	if w := performClaimCoverageRequest(db, claimant.ID, group.ID, reqRow.ID); w.Code != http.StatusOK {
		t.Fatalf("Expected claim to succeed, got %d: %s", w.Code, w.Body.String())
	}

	// The reopen UPDATE itself must mark the row announced: if it left
	// notified_at NULL, a sweep tick on any replica landing between that
	// UPDATE and the handler's next statement would announce the row too.
	// Checked from inside the reopen UPDATE (the first update after this
	// callback is registered), since the handler's later sibling claim
	// would otherwise hide the gap.
	checked := false
	if err := db.Callback().Update().After("gorm:update").Register("test:check_reopen_stamp", func(tx *gorm.DB) {
		if checked || tx.Statement.Table != "shift_coverage_requests" {
			return
		}
		checked = true
		var unannounced int
		if err := tx.Statement.ConnPool.QueryRowContext(tx.Statement.Context,
			"SELECT COUNT(*) FROM shift_coverage_requests WHERE id = ? AND notified_at IS NULL", reqRow.ID).Scan(&unannounced); err != nil {
			t.Errorf("check stamp: %v", err)
			return
		}
		if unannounced != 0 {
			t.Error("the reopen UPDATE left notified_at NULL; a sweep tick before the handler's next statement could announce this row a second time")
		}
	}); err != nil {
		t.Fatalf("register callback: %v", err)
	}

	provider := &recordingEmailProvider{}
	emailSvc := email.NewServiceWithProvider(provider, db)
	if w := performReopenCoverageRequestWithEmail(db, emailSvc, claimant.ID, false, group.ID, reqRow.ID); w.Code != http.StatusOK {
		t.Fatalf("Expected reopen to succeed, got %d: %s", w.Code, w.Body.String())
	}
	if !checked {
		t.Fatal("test setup: the reopen UPDATE check never ran")
	}

	// And end to end: a sweep before the debounced flush stays quiet.
	if err := db.Model(&models.ShiftCoverageRequest{}).Where("id = ?", reqRow.ID).
		UpdateColumn("created_at", time.Now().Add(-10*time.Minute)).Error; err != nil {
		t.Fatalf("backdate: %v", err)
	}
	rec := &notifyRecorder{}
	sweepCoverageDigests(db, rec.record)
	if got := rec.count(); got != 0 {
		t.Errorf("expected the sweep to leave the reopened row to the reopen email, got %d announcement(s)", got)
	}

	WaitForPendingCoverageNotifications()
	if len(provider.sends) != 1 {
		t.Fatalf("Expected exactly 1 email, got %d", len(provider.sends))
	}
	if strings.Contains(provider.sends[0].subject, "again") || strings.Contains(provider.sends[0].body, "again") {
		t.Errorf("Expected normal-request wording for a shift the group never heard about, got %q / %q",
			provider.sends[0].subject, provider.sends[0].body)
	}
}

// claimUnannouncedCoverageRequests reads candidates, then claims each with
// its own conditional update. A row the digest sweep (or another replica)
// stamps in between must be dropped from the result - that row's email
// belongs to whoever stamped it. Forces that interleaving with a GORM
// callback that stamps the second candidate just before the first
// candidate's update runs.
func TestClaimUnannouncedCoverageRequests_DropsRowStampedBetweenReadAndClaim(t *testing.T) {
	db := SetupTestDB(t)
	requester, _, group := setupCoverageTestGroup(t, db)
	tuesday, _ := time.Parse("2006-01-02", nextWeekday(time.Tuesday))
	first := createOpenCoverageRequest(t, db, group.ID, requester.ID, 2, 10, tuesday)
	second := createOpenCoverageRequest(t, db, group.ID, requester.ID, 2, 11, tuesday)

	fired := false
	if err := db.Callback().Update().Before("gorm:update").Register("test:race_stamp", func(tx *gorm.DB) {
		if fired || tx.Statement.Table != "shift_coverage_requests" {
			return
		}
		fired = true
		if _, err := tx.Statement.ConnPool.ExecContext(tx.Statement.Context,
			"UPDATE shift_coverage_requests SET notified_at = ? WHERE id = ?", time.Now(), second.ID); err != nil {
			t.Errorf("race stamp: %v", err)
		}
	}); err != nil {
		t.Fatalf("register callback: %v", err)
	}

	got := claimUnannouncedCoverageRequests(db, group.ID, requester.ID)
	if !fired {
		t.Fatal("test setup: the race callback never ran")
	}
	if !reflect.DeepEqual(got, []uint{first.ID}) {
		t.Errorf("Expected only %d (the second was stamped by someone else first), got %v", first.ID, got)
	}
}

// Independent-review finding: notifyGroupOfOpenCoverageRequestsForReopens
// falls back to the fresh-request subject when every reopened row got
// re-claimed again before the debounce flush ran (so none of them are
// still open) - sending "needs coverage again" over a body that reads as
// an entirely fresh ask would recreate the exact mismatch this file exists
// to fix.
func TestNotifyGroupOfOpenCoverageRequestsForReopens_FallsBackToFreshSubjectWhenReopenedRowNoLongerOpen(t *testing.T) {
	t.Setenv("SCHEDULE_EMAIL_NOTIFICATIONS_ENABLED", "true")
	db := SetupTestDB(t)
	requester, claimant, group := setupCoverageTestGroup(t, db)
	if err := db.Model(claimant).Update("email_notifications_enabled", true).Error; err != nil {
		t.Fatalf("Failed to enable recipient email: %v", err)
	}
	date, _ := time.Parse("2006-01-02", nextWeekday(time.Tuesday))

	// A never-announced sibling carried in the same batch, so allOpenRequests
	// isn't empty even though the reopened row itself won't be in it.
	sibling := createOpenCoverageRequest(t, db, group.ID, requester.ID, 2, 11, date)

	// This id never actually appears in allOpenRequests: no row with this
	// id is open, simulating a reopened row that was re-claimed before the
	// flush ran.
	const longGoneReopenedID = 99999

	provider := &recordingEmailProvider{}
	emailSvc := email.NewServiceWithProvider(provider, db)

	notifyGroupOfOpenCoverageRequestsForReopens(db, emailSvc, nil, group.ID,
		map[uint]map[uint]bool{requester.ID: {longGoneReopenedID: true, sibling.ID: false}})

	if len(provider.sends) != 1 {
		t.Fatalf("Expected 1 email (to claimant, the only member with email enabled), got %d", len(provider.sends))
	}
	if strings.Contains(provider.sends[0].subject, "again") {
		t.Errorf("Expected the fresh-request subject since nothing reopened is still open, got %q", provider.sends[0].subject)
	}
	if strings.Contains(provider.sends[0].body, "again") {
		t.Errorf("Expected plain fresh-request body wording for the sibling, got %q", provider.sends[0].body)
	}
}

// An account deleted while its announcement waited has no name to announce, and
// nobody has its shifts any more.
func TestCoverageAnnouncements_LeaveOutDeletedAccounts(t *testing.T) {
	t.Setenv("SCHEDULE_EMAIL_NOTIFICATIONS_ENABLED", "true")
	db := SetupTestDB(t)
	requester, member, group := setupCoverageTestGroup(t, db)
	if err := db.Model(member).Update("email_notifications_enabled", true).Error; err != nil {
		t.Fatalf("Failed to enable recipient email: %v", err)
	}
	date, _ := time.Parse("2006-01-02", nextWeekday(time.Tuesday))
	request := createOpenCoverageRequest(t, db, group.ID, requester.ID, 2, 11, date)
	provider := &recordingEmailProvider{}
	emailSvc := email.NewServiceWithProvider(provider, db)
	announce := func() int {
		provider.sends = nil
		notifyGroupOfOpenCoverageRequests(db, emailSvc, nil, group.ID, requester.ID, []uint{request.ID})
		notifyGroupOfOpenCoverageRequestsForReopens(db, emailSvc, nil, group.ID,
			map[uint]map[uint]bool{requester.ID: {request.ID: true}})
		return len(provider.sends)
	}

	if got := announce(); got != 2 {
		t.Fatalf("expected a new and a reopened announcement, got %d", got)
	}
	if err := db.Delete(requester).Error; err != nil {
		t.Fatalf("Failed to delete the requester: %v", err)
	}
	if got := announce(); got != 0 {
		t.Errorf("expected no announcement for a deleted account, got:\n%s", provider.sends[0].body)
	}
}

// The reopen email lists only what's news to the group: the reopened
// shift and any never-announced sibling. A sibling the group was already
// told about is left out - repeating an unchanged list buried the one shift
// that changed and made back-to-back reopen emails read as duplicates.
func TestReopenCoverageRequest_EmailOmitsShiftsAlreadyAnnounced(t *testing.T) {
	withShortReopenDebounceWindow(t)
	t.Setenv("SCHEDULE_EMAIL_NOTIFICATIONS_ENABLED", "true")
	db := SetupTestDB(t)
	requester, claimant, group := setupCoverageTestGroup(t, db)
	recipient := CreateTestUser(t, db, "recipient", "recipient@example.com", "password123", false)
	AddUserToGroupWithAdmin(t, db, recipient.ID, group.ID, false)
	if err := db.Model(recipient).Update("email_notifications_enabled", true).Error; err != nil {
		t.Fatalf("Failed to enable recipient email: %v", err)
	}

	tuesday, _ := time.Parse("2006-01-02", nextWeekday(time.Tuesday))
	wednesday, _ := time.Parse("2006-01-02", nextWeekday(time.Wednesday))
	thursday, _ := time.Parse("2006-01-02", nextWeekday(time.Thursday))

	// Already announced to the group earlier and still open: unchanged news.
	announced := createOpenCoverageRequest(t, db, group.ID, requester.ID, 2, 10, tuesday)
	if err := db.Model(announced).Update("notified_at", time.Now().Add(-time.Hour)).Error; err != nil {
		t.Fatalf("Failed to mark sibling announced: %v", err)
	}
	// Flagged moments ago, never announced: should ride along.
	fresh := createOpenCoverageRequest(t, db, group.ID, requester.ID, 4, 12, thursday)
	// Announced, claimed, now handed back.
	reopened := createOpenCoverageRequest(t, db, group.ID, requester.ID, 3, 11, wednesday)
	if err := db.Model(reopened).Updates(map[string]interface{}{
		"notified_at":        time.Now().Add(-time.Hour),
		"status":             models.CoverageRequestClaimed,
		"claimed_by_user_id": claimant.ID,
		"claimed_at":         time.Now(),
	}).Error; err != nil {
		t.Fatalf("Failed to claim: %v", err)
	}

	provider := &recordingEmailProvider{}
	emailSvc := email.NewServiceWithProvider(provider, db)
	if w := performReopenCoverageRequestWithEmail(db, emailSvc, claimant.ID, false, group.ID, reopened.ID); w.Code != http.StatusOK {
		t.Fatalf("Expected reopen to succeed, got %d: %s", w.Code, w.Body.String())
	}
	WaitForPendingCoverageNotifications()

	var body string
	for _, e := range provider.sends {
		if e.to == recipient.Email {
			body = e.body
		}
	}
	if body == "" {
		t.Fatal("Expected the recipient to get the reopen email")
	}
	if !strings.Contains(body, wednesday.Format("Monday, January 2")) {
		t.Errorf("Expected the reopened shift in the email, got %q", body)
	}
	if !strings.Contains(body, thursday.Format("Monday, January 2")) {
		t.Errorf("Expected the never-announced shift in the email, got %q", body)
	}
	if strings.Contains(body, tuesday.Format("Monday, January 2")) {
		t.Errorf("Expected the already-announced shift to be left out, got %q", body)
	}
	if !strings.Contains(body, "2 shifts") {
		t.Errorf("Expected the header to count only the 2 listed shifts, got %q", body)
	}

	var reloaded models.ShiftCoverageRequest
	if err := db.First(&reloaded, fresh.ID).Error; err != nil {
		t.Fatalf("Failed to reload: %v", err)
	}
	if reloaded.NotifiedAt == nil {
		t.Error("Expected the never-announced shift to be stamped, so the digest sweep doesn't announce it again")
	}
}

// claimUnannouncedCoverageRequests must not return a row someone else (the
// digest sweep, possibly on another replica) already stamped - that row's
// announcement belongs to them.
func TestClaimUnannouncedCoverageRequests_SkipsRowsAlreadyStamped(t *testing.T) {
	db := SetupTestDB(t)
	requester, _, group := setupCoverageTestGroup(t, db)
	tuesday, _ := time.Parse("2006-01-02", nextWeekday(time.Tuesday))
	open := createOpenCoverageRequest(t, db, group.ID, requester.ID, 2, 10, tuesday)
	stamped := createOpenCoverageRequest(t, db, group.ID, requester.ID, 2, 11, tuesday)
	if err := db.Model(stamped).Update("notified_at", time.Now()).Error; err != nil {
		t.Fatalf("Failed to stamp: %v", err)
	}

	got := claimUnannouncedCoverageRequests(db, group.ID, requester.ID)
	if !reflect.DeepEqual(got, []uint{open.ID}) {
		t.Errorf("Expected to claim only %d, got %v", open.ID, got)
	}
	if again := claimUnannouncedCoverageRequests(db, group.ID, requester.ID); len(again) != 0 {
		t.Errorf("Expected a second claim to find nothing, got %v", again)
	}
}

// Round-3 finding 4. startCoverageDigestSweepWithNotify exists so a test can
// assert stop() waits for an in-flight ANNOUNCEMENT, not merely for the tick
// loop - removing the wait entirely left the suite green, because the only
// other stop() test runs with nil services and no pending rows, so no tick
// ever has a body to be in flight.
func TestStartCoverageDigestSweep_StopWaitsForTheAnnouncement(t *testing.T) {
	db := SetupTestDB(t)
	requester, _, group := setupCoverageTestGroup(t, db)
	createDigestRequest(t, db, group.ID, requester.ID, 10, 10*time.Minute)

	started := make(chan struct{})
	release := make(chan struct{})
	notifyDone := make(chan struct{})
	slowNotify := func(coverageDigestTarget) {
		close(started)
		<-release
		close(notifyDone)
	}

	stop := startCoverageDigestSweepWithNotify(db, slowNotify, 5*time.Millisecond)

	// Only call stop() once an announcement is genuinely in flight, or stop()
	// can win the race against the first tick and the test proves nothing.
	select {
	case <-started:
	case <-time.After(5 * time.Second):
		t.Fatal("the sweep never started an announcement")
	}

	stopReturned := make(chan struct{})
	go func() {
		stop()
		close(stopReturned)
	}()

	time.Sleep(100 * time.Millisecond)
	select {
	case <-stopReturned:
		t.Fatal("stop() returned while an announcement was still in flight - the DB pool could be closed underneath it")
	default:
	}

	close(release)
	<-notifyDone
	select {
	case <-stopReturned:
	case <-time.After(coverageDigestStopTimeout + 2*time.Second):
		t.Fatal("stop() did not return after the announcement finished")
	}
}

// A request created in the gap between the sweep's claim and its notify
// must not be swept into that announcement: the email lists exactly what
// the claim stamped. The late arrival stays notified_at NULL and gets its
// own announcement on a later tick - announced exactly once, never twice
// and never silently.
//
// Drives the sweep's real path, injecting the race immediately after a
// real claim succeeds by wrapping claimCoverageDigest rather than stubbing
// it, so the claim's DB effects are real and only the timing is
// manufactured.
func TestNotifyGroupOfOpenCoverageRequests_LateArrivalGetsItsOwnAnnouncement(t *testing.T) {
	t.Setenv("SCHEDULE_EMAIL_NOTIFICATIONS_ENABLED", "true")
	db := SetupTestDB(t)
	requester, other, group := setupCoverageTestGroup(t, db)
	if err := db.Model(other).Update("email_notifications_enabled", true).Error; err != nil {
		t.Fatalf("Failed to enable recipient email: %v", err)
	}

	// Past the quiet period: the sweep will claim and announce this one.
	createDigestRequest(t, db, group.ID, requester.ID, 10, 10*time.Minute)

	provider := &recordingEmailProvider{}
	emailSvc := email.NewServiceWithProvider(provider, db)
	notify := coverageDigestNotifier(db, emailSvc, nil)

	var lateArrival *models.ShiftCoverageRequest
	claimThenSimulateRace := func(db *gorm.DB, cutoff, hardCutoff time.Time, target coverageDigestTarget) ([]uint, error) {
		claimed, err := claimCoverageDigest(db, cutoff, hardCutoff, target)
		if err != nil || len(claimed) == 0 {
			return claimed, err
		}
		lateArrival = createDigestRequest(t, db, group.ID, requester.ID, 11, 0)
		return claimed, err
	}

	sweepCoverageDigestsWithClaim(db, claimThenSimulateRace, notify)

	if len(provider.sends) != 1 {
		t.Fatalf("expected exactly 1 email for this tick, got %d", len(provider.sends))
	}
	if strings.Contains(provider.sends[0].body, "shifts") {
		t.Errorf("expected only the claimed shift in this email, not the late arrival, got %q", provider.sends[0].body)
	}

	var reloaded models.ShiftCoverageRequest
	if err := db.First(&reloaded, lateArrival.ID).Error; err != nil {
		t.Fatalf("reload late arrival: %v", err)
	}
	if reloaded.NotifiedAt != nil {
		t.Fatal("the late arrival was stamped as announced but never appeared in an email - the group would never hear about it")
	}

	// Once it ages past the quiet period, it gets its own announcement.
	if err := db.Model(&reloaded).UpdateColumn("created_at", time.Now().Add(-10*time.Minute)).Error; err != nil {
		t.Fatalf("backdate: %v", err)
	}
	rec := &notifyRecorder{}
	sweepCoverageDigests(db, rec.record)
	if got := rec.count(); got != 1 {
		t.Errorf("expected the late arrival to get exactly 1 announcement of its own, got %d", got)
	}
}

// The new-request email lists only shifts the group hasn't been told about.
// A requester's earlier, already-announced open shift is not repeated when
// they add another one later.
func TestCoverageDigest_EmailOmitsShiftsAlreadyAnnounced(t *testing.T) {
	t.Setenv("SCHEDULE_EMAIL_NOTIFICATIONS_ENABLED", "true")
	db := SetupTestDB(t)
	requester, other, group := setupCoverageTestGroup(t, db)
	if err := db.Model(other).Update("email_notifications_enabled", true).Error; err != nil {
		t.Fatalf("Failed to enable recipient email: %v", err)
	}

	tuesday, _ := time.Parse("2006-01-02", nextWeekday(time.Tuesday))
	friday, _ := time.Parse("2006-01-02", nextWeekday(time.Friday))
	announced := createOpenCoverageRequest(t, db, group.ID, requester.ID, 2, 10, tuesday)
	if err := db.Model(announced).Update("notified_at", time.Now().Add(-time.Hour)).Error; err != nil {
		t.Fatalf("Failed to mark announced: %v", err)
	}
	fresh := createOpenCoverageRequest(t, db, group.ID, requester.ID, 5, 10, friday)
	if err := db.Model(fresh).UpdateColumn("created_at", time.Now().Add(-10*time.Minute)).Error; err != nil {
		t.Fatalf("backdate: %v", err)
	}

	provider := &recordingEmailProvider{}
	emailSvc := email.NewServiceWithProvider(provider, db)
	sweepCoverageDigests(db, coverageDigestNotifier(db, emailSvc, nil))

	if len(provider.sends) != 1 {
		t.Fatalf("expected 1 email, got %d", len(provider.sends))
	}
	body := provider.sends[0].body
	if !strings.Contains(body, friday.Format("Monday, January 2")) {
		t.Errorf("expected the new Friday shift in the email, got %q", body)
	}
	if strings.Contains(body, tuesday.Format("Monday, January 2")) {
		t.Errorf("expected the already-announced Tuesday shift to be left out, got %q", body)
	}
}

// Round-4 finding 1. sweepCoverageDigests's own use of the claim's return
// value - "if !claimed, don't announce" - had no test of its own: the
// Postgres replica test exercises claimCoverageDigest directly under real
// concurrency, but nothing proved the sweep's LOOP actually honors what it
// gets back. A stub claim that reports losing (as a slower replica would)
// makes that assertion directly, without needing two real connections.
func TestSweepCoverageDigests_DoesNotNotifyWhenAnotherReplicaWinsTheClaim(t *testing.T) {
	db := SetupTestDB(t)
	requester, _, group := setupCoverageTestGroup(t, db)
	createDigestRequest(t, db, group.ID, requester.ID, 10, 10*time.Minute)

	rec := &notifyRecorder{}
	lostClaim := func(*gorm.DB, time.Time, time.Time, coverageDigestTarget) ([]uint, error) {
		return nil, nil
	}
	sweepCoverageDigestsWithClaim(db, lostClaim, rec.record)

	if got := rec.count(); got != 0 {
		t.Errorf("expected no notification when the claim is lost to another replica, got %d", got)
	}
}

// Round-4 finding 1 (error path). A claim that fails outright must be
// treated the same as losing it - definitely not "assume we won and
// announce anyway".
func TestSweepCoverageDigests_DoesNotNotifyWhenClaimErrors(t *testing.T) {
	db := SetupTestDB(t)
	requester, _, group := setupCoverageTestGroup(t, db)
	createDigestRequest(t, db, group.ID, requester.ID, 10, 10*time.Minute)

	rec := &notifyRecorder{}
	erroringClaim := func(*gorm.DB, time.Time, time.Time, coverageDigestTarget) ([]uint, error) {
		return nil, errors.New("boom")
	}
	sweepCoverageDigestsWithClaim(db, erroringClaim, rec.record)

	if got := rec.count(); got != 0 {
		t.Errorf("expected no notification when the claim errors, got %d", got)
	}
}

// Round-4 finding 2. TestWaitForPendingCoverageNotifications_DrainsInFlightSends
// calls trackCoverageNotification directly, which proves the helper works
// but not that SendCoverageReminder actually uses it - the same gap round 3
// found and closed for the reopen path, left open here. This drives the
// real handler.
func TestSendCoverageReminder_ItsAnnouncementIsDrainedAtShutdown(t *testing.T) {
	t.Setenv("SCHEDULE_EMAIL_NOTIFICATIONS_ENABLED", "true")
	db := SetupTestDB(t)
	requester, other, group := setupCoverageTestGroup(t, db)
	admin := CreateTestUser(t, db, "reminder-drain-admin", "reminder-drain-admin@example.com", "password123", false)
	AddUserToGroupWithAdmin(t, db, admin.ID, group.ID, true)
	// sendGroupAnnouncementEmails only mails members with notifications
	// enabled - without a recipient, blockingEmailProvider.SendEmail is
	// never called and this test would hang waiting for provider.started.
	if err := db.Model(other).Update("email_notifications_enabled", true).Error; err != nil {
		t.Fatalf("Failed to enable recipient email: %v", err)
	}

	future := time.Now().UTC().AddDate(0, 0, 7).Truncate(24 * time.Hour)
	req := &models.ShiftCoverageRequest{
		GroupID: group.ID, RequestedByUserID: requester.ID,
		Date: future, Hour: 10, Status: models.CoverageRequestOpen,
	}
	if err := db.Create(req).Error; err != nil {
		t.Fatalf("Failed to create request: %v", err)
	}

	provider := &blockingEmailProvider{started: make(chan struct{}), release: make(chan struct{})}
	emailSvc := email.NewServiceWithProvider(provider, db)

	if w := performSendCoverageReminder(db, emailSvc, admin.ID, false, group.ID); w.Code != 200 {
		t.Fatalf("Expected reminder to succeed, got %d: %s", w.Code, w.Body.String())
	}

	select {
	case <-provider.started:
	case <-time.After(5 * time.Second):
		t.Fatal("the reminder never attempted its announcement")
	}

	drained := make(chan struct{})
	go func() {
		WaitForPendingCoverageNotifications()
		close(drained)
	}()

	time.Sleep(100 * time.Millisecond)
	select {
	case <-drained:
		t.Fatal("shutdown drain returned while the reminder's announcement was still in flight - the send is untracked, so the DB pool could close underneath it")
	default:
	}

	close(provider.release)
	select {
	case <-drained:
	case <-time.After(coverageNotifyDrainTimeout + 2*time.Second):
		t.Fatal("drain never returned")
	}
}

// Round-4 finding 3. The reminder's stamp is gated on willSend so that a
// reminder which sends nothing (every channel disabled) doesn't stamp
// anything either - stamping with nothing sent would permanently hide those
// rows from the digest sweep. Nothing asserted that gate directly.
func TestSendCoverageReminder_LeavesRequestsUnstampedWhenNothingWillBeSent(t *testing.T) {
	t.Setenv("SCHEDULE_EMAIL_NOTIFICATIONS_ENABLED", "")
	db := SetupTestDB(t)
	requester, _, group := setupCoverageTestGroup(t, db)
	admin := CreateTestUser(t, db, "reminder-noop-admin", "reminder-noop-admin@example.com", "password123", false)
	AddUserToGroupWithAdmin(t, db, admin.ID, group.ID, true)

	future := time.Now().UTC().AddDate(0, 0, 7).Truncate(24 * time.Hour)
	req := &models.ShiftCoverageRequest{
		GroupID: group.ID, RequestedByUserID: requester.ID,
		Date: future, Hour: 10, Status: models.CoverageRequestOpen,
	}
	if err := db.Create(req).Error; err != nil {
		t.Fatalf("Failed to create request: %v", err)
	}

	// No email service, no GroupMe service, and the flag is off: nothing
	// will actually be sent.
	if w := performSendCoverageReminder(db, nil, admin.ID, false, group.ID); w.Code != 200 {
		t.Fatalf("Expected reminder call to succeed, got %d: %s", w.Code, w.Body.String())
	}

	var reloaded models.ShiftCoverageRequest
	if err := db.First(&reloaded, req.ID).Error; err != nil {
		t.Fatalf("Failed to reload request: %v", err)
	}
	if reloaded.NotifiedAt != nil {
		t.Error("expected the request to stay unstamped since nothing was sent - stamping here would permanently hide it from the digest sweep")
	}
}

// Round-4 finding 4 (end to end). The unit test above proves the helper's
// own id-scoping is correct; this proves SendCoverageReminder's call site
// actually reaches it - so a regression that reverted the call site to
// re-running the group/status/date predicate (the exact bug being fixed)
// would be caught even though that mutation wouldn't touch the helper
// itself.
func TestSendCoverageReminder_CallsTheIDBasedStampWithExactlyWhatItAnnounced(t *testing.T) {
	t.Setenv("SCHEDULE_EMAIL_NOTIFICATIONS_ENABLED", "true")
	db := SetupTestDB(t)
	requester, _, group := setupCoverageTestGroup(t, db)
	admin := CreateTestUser(t, db, "reminder-spy-admin", "reminder-spy-admin@example.com", "password123", false)
	AddUserToGroupWithAdmin(t, db, admin.ID, group.ID, true)

	future := time.Now().UTC().AddDate(0, 0, 7).Truncate(24 * time.Hour)
	var wantIDs []uint
	for _, hour := range []int{10, 11} {
		req := createOpenCoverageRequest(t, db, group.ID, requester.ID, 2, hour, future)
		wantIDs = append(wantIDs, req.ID)
	}

	original := stampCoverageRequestsAsAnnouncedFunc
	t.Cleanup(func() { stampCoverageRequestsAsAnnouncedFunc = original })
	var calls int
	var gotIDs []uint
	stampCoverageRequestsAsAnnouncedFunc = func(db *gorm.DB, ids []uint) error {
		calls++
		gotIDs = append([]uint(nil), ids...)
		return original(db, ids)
	}

	provider := &mockEmailProvider{}
	emailSvc := email.NewServiceWithProvider(provider, db)
	if w := performSendCoverageReminder(db, emailSvc, admin.ID, false, group.ID); w.Code != 200 {
		t.Fatalf("Expected reminder to succeed, got %d: %s", w.Code, w.Body.String())
	}

	if calls != 1 {
		t.Fatalf("expected the reminder to stamp through stampCoverageRequestsAsAnnouncedFunc exactly once, got %d calls - a reversion to inline predicate-based stamping would leave this at 0", calls)
	}
	sort.Slice(gotIDs, func(i, j int) bool { return gotIDs[i] < gotIDs[j] })
	sort.Slice(wantIDs, func(i, j int) bool { return wantIDs[i] < wantIDs[j] })
	if !reflect.DeepEqual(gotIDs, wantIDs) {
		t.Errorf("expected the stamp to cover exactly the ids read into the announcement %v, got %v", wantIDs, gotIDs)
	}
}

// Round-4 finding 4. SendCoverageReminder stamps by id, from the exact rows
// it already read into its announcement, rather than by re-running the
// group/status/date predicate that selected them. Re-running it would also
// stamp a row that starts matching only after the read - never part of the
// message that went out, silently marked as told anyway. This tests the
// stamping mechanism directly: given an explicit id list, a second row that
// matches the SAME broader predicate but is not in that list must be left
// alone.
func TestStampCoverageRequestsAsAnnounced_OnlyTouchesTheGivenIDs(t *testing.T) {
	db := SetupTestDB(t)
	requester, _, group := setupCoverageTestGroup(t, db)
	future := time.Now().UTC().AddDate(0, 0, 7).Truncate(24 * time.Hour)

	announced := createOpenCoverageRequest(t, db, group.ID, requester.ID, 2, 10, future)
	// Same group, same status, same future date - matches exactly the
	// predicate SendCoverageReminder's read used - but its id is deliberately
	// left out, standing in for a request filed after that read happened.
	notPartOfThisAnnouncement := createOpenCoverageRequest(t, db, group.ID, requester.ID, 2, 11, future)

	if err := stampCoverageRequestsAsAnnounced(db, []uint{announced.ID}); err != nil {
		t.Fatalf("stampCoverageRequestsAsAnnounced: %v", err)
	}

	var stamped models.ShiftCoverageRequest
	if err := db.First(&stamped, announced.ID).Error; err != nil {
		t.Fatalf("reload announced: %v", err)
	}
	if stamped.NotifiedAt == nil {
		t.Error("expected the announced row to be stamped")
	}

	var untouched models.ShiftCoverageRequest
	if err := db.First(&untouched, notPartOfThisAnnouncement.ID).Error; err != nil {
		t.Fatalf("reload untouched: %v", err)
	}
	if untouched.NotifiedAt != nil {
		t.Error("stamping by id touched a row outside the given set - a request filed in the read-to-stamp gap would be silently marked as announced despite never being in the message")
	}
}
