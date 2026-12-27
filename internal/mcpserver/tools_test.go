package mcpserver

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/handlers"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"gorm.io/gorm"
)

func TestTools(t *testing.T) { runToolChecks(t, newTestDB(t)) }

// toolFixture is one volunteer in one of two groups. The shelter is in
// Chicago, the default zone.
type toolFixture struct {
	t             *testing.T
	db            *gorm.DB
	s             *Server
	me, colleague *models.User
	dogs, cats    *models.Group // I am only in dogs
	rex, tom      *models.Animal
}

// runToolChecks runs every tool check on db, SQLite or Postgres.
func runToolChecks(t *testing.T, db *gorm.DB) {
	s, err := New(db, everyone{}, nil, "https://portal.example.org")
	must(t, err)
	for i, check := range []struct {
		name string
		run  func(*testing.T, *toolFixture)
	}{
		{"today is the shelter's date", checkToday},
		{"a day of changes is a shelter day", checkChangeDays},
		{"last shift", checkLastShift},
		{"future schedule changes", checkPendingSchedule},
		{"long results", checkTruncation},
		{"other groups stay hidden", checkGroups},
		{"attention", checkAttention},
		{"handling details in the summary", checkSummaryHandling},
		{"tags in the summary", checkSummaryTags},
		{"long notes in the summary", checkSummaryLongNotes},
		{"quarantine notes in a busy summary", checkSummaryBusy},
		{"too many long routine changes", checkSummaryBudget},
		{"too many long quarantine notes", checkSummaryQuarantineBudget},
		{"bite incidents without an end date", checkOpenIncidents},
		{"bulk edits in and out of quarantine", checkBulkQuarantine},
		{"exact names", checkExactName},
		{"changes", checkChangeTypes},
		{"bad input", checkBadInput},
	} {
		t.Run(check.name, func(t *testing.T) {
			f := &toolFixture{t: t, db: db, s: s}
			user := func(name string) *models.User {
				u := &models.User{Username: fmt.Sprintf("%s%d", name, i), FirstName: name, LastName: "V",
					Email: fmt.Sprintf("%s%d@example.org", name, i), Password: "x", PhoneNumber: "555-0100"}
				must(t, db.Create(u).Error)
				return u
			}
			group := func(name string) *models.Group {
				g := &models.Group{Name: fmt.Sprintf("Test %s %d", name, i), SchedulingEnabled: true}
				must(t, db.Create(g).Error)
				return g
			}
			f.me, f.colleague = user("me"), user("colleague")
			f.dogs, f.cats = group("dogs"), group("cats")
			handlers.AddUserToGroupWithAdmin(t, db, f.me.ID, f.dogs.ID, false)
			f.rex = handlers.CreateTestAnimal(t, db, f.dogs.ID, "Rex", "Dog")
			f.tom = handlers.CreateTestAnimal(t, db, f.cats.ID, "Tom", "Cat")
			check.run(t, f)
		})
	}
}

// at is the call I would make at that moment.
func (f *toolFixture) at(rfc3339 string) *call {
	f.t.Helper()
	now, err := time.Parse(time.RFC3339, rfc3339)
	must(f.t, err)
	f.s.now = func() time.Time { return now }
	c, err := f.s.newCall(context.Background(), f.me)
	must(f.t, err)
	return c
}

func (f *toolFixture) note(animal *models.Animal, at, text string) {
	f.t.Helper()
	created, err := time.Parse(time.RFC3339, at)
	must(f.t, err)
	must(f.t, f.db.Create(&models.AnimalComment{AnimalID: animal.ID, UserID: f.colleague.ID, Content: text, CreatedAt: created.UTC()}).Error)
}

func (f *toolFixture) slot(u *models.User, day time.Weekday, hour int) {
	f.t.Helper()
	must(f.t, f.db.Create(&models.ShiftSlot{UserID: u.ID, GroupID: f.dogs.ID, DayOfWeek: int(day), Hour: hour, Cadence: "weekly"}).Error)
}

// coverage records from's request to have a shift covered, taken by to if set.
func (f *toolFixture) coverage(from, to *models.User, date string, hour int) {
	f.t.Helper()
	r := models.ShiftCoverageRequest{GroupID: f.dogs.ID, RequestedByUserID: from.ID, Date: day(f.t, date), Hour: hour,
		Status: models.CoverageRequestOpen, Priority: "normal"}
	if to != nil {
		r.Status, r.ClaimedByUserID = models.CoverageRequestClaimed, &to.ID
	}
	must(f.t, f.db.Create(&r).Error)
}

func day(t *testing.T, date string) time.Time {
	t.Helper()
	d, err := time.Parse(dateLayout, date)
	must(t, err)
	return d
}

func texts(changes []change) []string {
	out := []string{}
	for _, ch := range changes {
		out = append(out, ch.Text)
	}
	return out
}

func checkToday(t *testing.T, f *toolFixture) {
	for _, tt := range []struct{ now, today string }{
		{"2026-07-14T23:00:00-05:00", "2026-07-14"}, // already the 15th in UTC
		{"2026-07-15T00:30:00-05:00", "2026-07-15"},
		{"2026-01-14T23:00:00-06:00", "2026-01-14"},
		{"2026-03-07T23:00:00-06:00", "2026-03-07"}, // the night the clocks go forward
		{"2026-03-08T23:30:00-05:00", "2026-03-08"},
		{"2026-10-31T23:30:00-05:00", "2026-10-31"}, // and back
		{"2026-11-01T23:30:00-06:00", "2026-11-01"},
	} {
		out, err := f.at(tt.now).listShifts(listShiftsInput{})
		must(t, err)
		if out.Today != tt.today || out.StartDate != tt.today {
			t.Errorf("at %s: today %s, start %s, want %s", tt.now, out.Today, out.StartDate, tt.today)
		}
	}

	// A late-evening question is still about that evening's date.
	f.slot(f.me, time.Tuesday, 10)
	out, err := f.at("2026-07-14T23:00:00-05:00").listShifts(listShiftsInput{EndDate: "2026-07-14"})
	must(t, err)
	if len(out.Shifts) != 1 || out.Shifts[0].Date != "2026-07-14" || out.Shifts[0].Weekday != "Tuesday" {
		t.Errorf("got %+v", out.Shifts)
	}
}

func checkChangeDays(t *testing.T, f *toolFixture) {
	for _, tt := range []struct{ date, first, last string }{
		{"2026-07-14", "2026-07-14T05:00:00Z", "2026-07-15T04:59:59Z"},
		{"2026-03-08", "2026-03-08T06:00:00Z", "2026-03-09T04:59:59Z"}, // 23 hours long
		{"2026-11-01", "2026-11-01T05:00:00Z", "2026-11-02T05:59:59Z"}, // 25 hours long
	} {
		first, _ := time.Parse(time.RFC3339, tt.first)
		last, _ := time.Parse(time.RFC3339, tt.last)
		f.note(f.rex, first.Add(-time.Second).Format(time.RFC3339), "day before "+tt.date)
		f.note(f.rex, tt.first, "start of "+tt.date)
		f.note(f.rex, tt.last, "end of "+tt.date)
		f.note(f.rex, last.Add(time.Second).Format(time.RFC3339), "day after "+tt.date)

		out, err := f.at("2026-12-01T12:00:00-06:00").listChanges(listChangesInput{Since: tt.date, Until: tt.date})
		must(t, err)
		if got, want := texts(out.Changes), []string{"end of " + tt.date, "start of " + tt.date}; !slices.Equal(got, want) {
			t.Errorf("%s: got %q, want %q", tt.date, got, want)
		}
		if !strings.HasPrefix(out.Changes[0].At, tt.date+"T23:59:59-0") {
			t.Errorf("%s: shown as %s, want shelter time", tt.date, out.Changes[0].At)
		}
	}

	// Times without a zone are the shelter's.
	out, err := f.at("2026-12-01T12:00:00-06:00").listChanges(listChangesInput{Since: "2026-07-14T23:59", Until: "2026-07-15 00:00"})
	must(t, err)
	if got := texts(out.Changes); !slices.Equal(got, []string{"end of 2026-07-14"}) {
		t.Errorf("times: got %q", got)
	}
}

func checkLastShift(t *testing.T, f *toolFixture) {
	// 2026-07-15 is a Wednesday. I work Tuesdays 9 to 11, my colleague Mondays.
	f.slot(f.me, time.Tuesday, 9)
	f.slot(f.me, time.Tuesday, 10)
	f.slot(f.colleague, time.Monday, 14)
	f.slot(f.colleague, time.Tuesday, 10)
	summary := func() preShiftOutput {
		t.Helper()
		out, err := f.at("2026-07-15T12:00:00-05:00").preShiftSummary(preShiftInput{})
		must(t, err)
		return out
	}

	out := summary()
	if out.LastShift == nil || out.LastShift.Date != "2026-07-14" || out.ChangesSince != "2026-07-14T11:00:00-05:00" {
		t.Errorf("usual shift: got %+v since %s", out.LastShift, out.ChangesSince)
	}
	if out.Shift == nil || out.Shift.Date != "2026-07-21" || out.Shift.Time != "9:00–11:00 AM" {
		t.Errorf("next shift: got %+v", out.Shift)
	}

	// I gave Tuesday away and covered Monday, so Monday is my last shift.
	f.coverage(f.me, f.colleague, "2026-07-14", 9)
	f.coverage(f.me, f.colleague, "2026-07-14", 10)
	f.coverage(f.colleague, f.me, "2026-07-13", 14)
	f.note(f.rex, "2026-07-13T14:59:00-05:00", "during my shift")
	f.note(f.rex, "2026-07-13T15:01:00-05:00", "after my shift")
	// The next shift has one open request, by my colleague; another is on a
	// different day.
	f.coverage(f.colleague, nil, "2026-07-21", 10)
	f.coverage(f.colleague, nil, "2026-07-20", 14)
	out = summary()
	if out.LastShift == nil || out.LastShift.Date != "2026-07-13" || out.ChangesSince != "2026-07-13T15:00:00-05:00" {
		t.Errorf("covered shift: got %+v since %s", out.LastShift, out.ChangesSince)
	}
	if ch := out.Changes; len(ch) != 1 || ch[0].Text != "after my shift" {
		t.Errorf("changes: got %+v", ch)
	}
	if r := out.OpenCoverageRequests; len(r) != 1 || r[0].Date != "2026-07-21" || r[0].Name != "colleague V" || r[0].IsYours {
		t.Errorf("open requests: got %+v", r)
	}

	// The next shift is also given away, so it's the one after.
	f.coverage(f.me, f.colleague, "2026-07-21", 9)
	f.coverage(f.me, f.colleague, "2026-07-21", 10)
	if out = summary(); out.Shift == nil || out.Shift.Date != "2026-07-28" {
		t.Errorf("next shift given away: got %+v", out.Shift)
	}

	// During a shift, that shift is the one to prepare for.
	during, err := f.at("2026-07-28T10:30:00-05:00").preShiftSummary(preShiftInput{})
	must(t, err)
	if during.Shift == nil || during.Shift.Date != "2026-07-28" || during.LastShift == nil || during.LastShift.Date == "2026-07-28" {
		t.Errorf("during a shift: got %+v after %+v", during.Shift, during.LastShift)
	}

	// Without any shift: the last seven days, and it says so.
	must(t, f.db.Where("user_id = ?", f.me.ID).Delete(&models.ShiftSlot{}).Error)
	must(t, f.db.Where("group_id = ?", f.dogs.ID).Delete(&models.ShiftCoverageRequest{}).Error)
	if out = summary(); out.Shift != nil || out.LastShift != nil || out.ChangesSince != "2026-07-08T12:00:00-05:00" ||
		!strings.Contains(out.Note, "last 7 days") || !strings.Contains(out.Note, "no shift") {
		t.Errorf("no shifts: got %+v", out)
	}

	// A group that doesn't use scheduling still gets its changes.
	must(t, f.db.Model(f.dogs).Update("scheduling_enabled", false).Error)
	if out = summary(); out.Shift != nil || len(out.Changes) != 2 || !strings.Contains(out.Note, "Scheduling is not turned on") {
		t.Errorf("without scheduling: got %+v", out)
	}
}

func checkPendingSchedule(t *testing.T, f *toolFixture) {
	f.slot(f.me, time.Tuesday, 9)
	must(t, f.db.Create(&models.PendingScheduleChange{
		UserID: f.me.ID, GroupID: f.dogs.ID, EffectiveDate: day(t, "2026-07-20"), CreatedByUserID: f.me.ID,
		Added:   []models.PendingScheduleSlot{{DayOfWeek: int(time.Thursday), Hour: 11, Cadence: "weekly"}},
		Removed: []models.PendingScheduleSlot{{DayOfWeek: int(time.Tuesday), Hour: 9, Cadence: "weekly"}},
	}).Error)

	out, err := f.at("2026-07-14T08:00:00-05:00").listShifts(listShiftsInput{EndDate: "2026-07-31", OnlyMine: true})
	must(t, err)
	var got []string
	for _, s := range out.Shifts {
		got = append(got, s.Date+" "+s.Time)
	}
	want := []string{"2026-07-14 9:00 AM", "2026-07-23 11:00 AM", "2026-07-30 11:00 AM"}
	if !slices.Equal(got, want) {
		t.Errorf("got %q, want %q", got, want)
	}
	summary, err := f.at("2026-07-14T12:00:00-05:00").preShiftSummary(preShiftInput{})
	must(t, err)
	if summary.Shift == nil || summary.Shift.Date != "2026-07-23" {
		t.Errorf("next shift: got %+v", summary.Shift)
	}
	// Reading must not apply the change early.
	var pending int64
	f.db.Model(&models.PendingScheduleChange{}).Where("group_id = ?", f.dogs.ID).Count(&pending)
	if pending != 1 {
		t.Error("the pending change is gone")
	}
}

func checkTruncation(t *testing.T, f *toolFixture) {
	const total = 130
	start := time.Date(2026, 7, 1, 12, 0, 0, 0, time.UTC)
	var notes []models.AnimalComment
	for i := range total {
		// In pairs with the same time, so that ties are covered too.
		notes = append(notes, models.AnimalComment{AnimalID: f.rex.ID, UserID: f.colleague.ID, Content: fmt.Sprint("note ", i), CreatedAt: start.Add(time.Duration(i/2) * time.Minute)})
	}
	must(t, f.db.Create(&notes).Error)
	c := f.at("2026-07-02T12:00:00-05:00")

	seen := map[string]bool{}
	in := listChangesInput{Since: "2026-07-01", Limit: 50}
	for pages := 1; ; pages++ {
		out, err := c.listChanges(in)
		must(t, err)
		for _, text := range texts(out.Changes) {
			if seen[text] {
				t.Errorf("%s came twice", text)
			}
			seen[text] = true
		}
		if !out.Truncated {
			if pages != 3 {
				t.Errorf("took %d pages, want 3", pages)
			}
			break
		}
		in.Offset += len(out.Changes)
		in.Until = out.Until
	}
	if len(seen) != total {
		t.Errorf("read %d changes, want %d", len(seen), total)
	}
	if out, err := c.listChanges(listChangesInput{Since: "2026-07-01", Limit: 100000}); err != nil || len(out.Changes) != maxLimit || !out.Truncated {
		t.Errorf("a huge limit: got %d, truncated %v, %v", len(out.Changes), out.Truncated, err)
	}

	animal, err := c.getAnimal(getAnimalInput{Name: "Rex"})
	must(t, err)
	if !animal.Truncated || len(animal.Animal.Notes) != 10 || animal.Animal.TotalNotes != total {
		t.Errorf("animal: truncated %v, %d of %d notes", animal.Truncated, len(animal.Animal.Notes), animal.Animal.TotalNotes)
	}

	f.note(f.rex, "2026-07-02T11:00:00-05:00", strings.Repeat("ü", longText+1))
	animal, err = c.getAnimal(getAnimalInput{AnimalID: f.rex.ID})
	must(t, err)
	if text := animal.Animal.Notes[0].Text; text != strings.Repeat("ü", longText)+"… [cut off]" {
		t.Errorf("a long note isn't marked as cut off")
	}

	handlers.CreateTestAnimal(t, f.db, f.dogs.ID, "Ace", "Dog")
	list, err := c.listAnimals(listAnimalsInput{Limit: 1})
	must(t, err)
	if !list.Truncated || list.Total != 2 || len(list.Animals) != 1 || list.Animals[0].Name != "Ace" {
		t.Errorf("list: %+v", list)
	}
	list, err = c.listAnimals(listAnimalsInput{Limit: 1, Offset: 1})
	must(t, err)
	if list.Truncated || list.Animals[0].LatestNote == nil || !strings.HasSuffix(list.Animals[0].LatestNote.Text, "[cut off]") {
		t.Errorf("second page: %+v", list)
	}

	// Two groups with every slot of the week filled, for the longest range.
	handlers.AddUserToGroupWithAdmin(t, f.db, f.me.ID, f.cats.ID, false)
	var slots []models.ShiftSlot
	for _, g := range []*models.Group{f.dogs, f.cats} {
		for weekday := range 7 {
			for hour := 8; hour <= 15; hour++ {
				slots = append(slots, models.ShiftSlot{UserID: f.colleague.ID, GroupID: g.ID, DayOfWeek: weekday, Hour: hour, Cadence: "weekly"})
			}
		}
	}
	must(t, f.db.Create(&slots).Error)
	shifts, err := f.at("2026-07-02T12:00:00-05:00").listShifts(listShiftsInput{EndDate: "2026-08-01"})
	must(t, err)
	if !shifts.Truncated || len(shifts.Shifts) != maxShiftSlots || shifts.Shifts[0].Date != "2026-07-02" {
		t.Errorf("shifts: truncated %v, %d", shifts.Truncated, len(shifts.Shifts))
	}
	if first, second := shifts.Shifts[0].Group, shifts.Shifts[8].Group; first == second {
		t.Error("cutting off must drop the latest dates, not a whole group")
	}

	pip := handlers.CreateTestAnimal(t, f.db, f.dogs.ID, "Pip", "Dog")
	images := models.ImageList{"/api/images/a", "/api/images/b", "/api/images/c"}
	must(t, f.db.Create(&models.AnimalComment{AnimalID: pip.ID, UserID: f.colleague.ID, ImageURL: images[0], ImageURLs: images,
		CreatedAt: time.Date(2026, 7, 2, 17, 0, 0, 0, time.UTC)}).Error)
	animal, err = c.getAnimal(getAnimalInput{AnimalID: pip.ID})
	must(t, err)
	if data, err := json.Marshal(animal.Animal.Notes[0]); err != nil || !strings.Contains(string(data), `"more_photos":[`) {
		t.Errorf("a note's later photos aren't in the answer: %s, %v", data, err)
	}
	photos := append([]string{animal.Animal.Notes[0].Photo}, animal.Animal.Notes[0].More...)
	if want := []string{c.link(images[0]), c.link(images[1]), c.link(images[2])}; !slices.Equal(photos, want) {
		t.Errorf("a note's photos: got %v, want %v", photos, want)
	}
}

func checkGroups(t *testing.T, f *toolFixture) {
	const now = "2026-07-15T12:00:00-05:00"
	f.note(f.tom, "2026-07-15T10:00:00-05:00", "a cat's secret")
	f.note(f.rex, "2026-07-15T10:00:00-05:00", "a dog's note")
	c := f.at(now)
	for name, in := range map[string]getAnimalInput{
		"by ID": {AnimalID: f.tom.ID}, "by name": {Name: "Tom"}, "by group": {Name: "Tom", Group: f.cats.Name},
	} {
		if out, err := c.getAnimal(in); err == nil {
			t.Errorf("%s: got %+v", name, out)
		}
	}
	if _, err := c.listAnimals(listAnimalsInput{Group: fmt.Sprint(f.cats.ID)}); err == nil {
		t.Error("listed another group's animals")
	}
	if _, err := c.listShifts(listShiftsInput{Group: f.cats.Name}); err == nil {
		t.Error("listed another group's shifts")
	}
	out, err := c.listChanges(listChangesInput{Since: "2026-07-15"})
	must(t, err)
	if got := texts(out.Changes); !slices.Equal(got, []string{"a dog's note"}) {
		t.Errorf("changes: got %q", got)
	}

	// Removed from the group: gone at the next call.
	must(t, f.db.Where("user_id = ?", f.me.ID).Delete(&models.UserGroup{}).Error)
	if _, err := f.at(now).getAnimal(getAnimalInput{AnimalID: f.rex.ID}); err == nil {
		t.Error("still sees the group after being removed from it")
	}

	// A site admin sees every group, as in the app, until demoted.
	must(t, f.db.Model(f.me).Update("is_admin", true).Error)
	if _, err := f.at(now).getAnimal(getAnimalInput{AnimalID: f.tom.ID}); err != nil {
		t.Errorf("site admin: %v", err)
	}
	must(t, f.db.Exec("UPDATE users SET is_admin = ? WHERE id = ?", false, f.me.ID).Error)
	if _, err := f.at(now).getAnimal(getAnimalInput{AnimalID: f.tom.ID}); err == nil {
		t.Error("a demoted admin still sees every group")
	}
}

func checkAttention(t *testing.T, f *toolFixture) {
	add := func(name, status string) *models.Animal {
		a := handlers.CreateTestAnimal(t, f.db, f.dogs.ID, name, "Dog")
		must(t, f.db.Model(a).Update("status", status).Error)
		return a
	}
	bite := func(a *models.Animal, start string, end *time.Time) {
		must(t, f.db.Create(&models.AnimalBQIncident{AnimalID: a.ID, StartDate: day(t, start), EndDate: end, IncidentDetails: "nipped"}).Error)
	}
	recentEnd, oldEnd := day(t, "2026-07-01"), day(t, "2026-01-10")
	add("Quarantined", "bite_quarantine")
	add("Vet", "under_vet_care")
	add("Behavior", "under_behavior_mod")
	add("Fostered", "foster")
	bite(add("Recent", "available"), "2026-06-21", &recentEnd)
	bite(add("Longago", "available"), "2026-01-01", &oldEnd)
	bite(add("Archived", "archived"), "2026-07-10", nil)
	bite(f.tom, "2026-07-10", nil) // another group

	out, err := f.at("2026-07-15T12:00:00-05:00").preShiftSummary(preShiftInput{})
	must(t, err)
	var got []string
	for _, a := range out.Attention {
		got = append(got, a.Name)
		if (a.Name == "Recent") != (len(a.BiteIncidents) == 1) || (a.Name == "Quarantined") != (a.Quarantine != nil) {
			t.Errorf("%+v", a)
		}
	}
	if want := []string{"Recent", "Quarantined", "Behavior", "Vet"}; !slices.Equal(got, want) {
		t.Errorf("got %q, want %q", got, want)
	}
}

// tag gives an animal a tag of its group.
func (f *toolFixture) tag(a *models.Animal, name string) {
	f.t.Helper()
	tag := models.AnimalTag{GroupID: a.GroupID, Name: name, Category: "behavior"}
	must(f.t, f.db.Create(&tag).Error)
	must(f.t, f.db.Model(a).Association("Tags").Append(&tag))
}

func checkSummaryHandling(t *testing.T, f *toolFixture) {
	// Longer than get_animal returns: here the end must not go missing.
	description := strings.Repeat("ü", longText) + " Wear gloves, long sleeves and boots."
	trainer := strings.Repeat("ü", longText) + " Two handlers."
	incident := strings.Repeat("ü", longText) + " Grabbed a hand."
	must(t, f.db.Model(f.rex).Updates(map[string]any{"status": "bite_quarantine", "description": description,
		"trainer_notes": trainer, "quarantine_incident_details": incident}).Error)
	must(t, f.db.Create(&models.AnimalBQIncident{AnimalID: f.rex.ID, StartDate: day(t, "2026-07-14"), IncidentDetails: incident}).Error)
	f.tag(f.rex, "reactive")
	must(t, f.db.Model(f.tom).Updates(map[string]any{"status": "bite_quarantine", "description": "a cat's secret"}).Error)

	out, err := f.at("2026-07-15T12:00:00-05:00").preShiftSummary(preShiftInput{})
	must(t, err)
	if len(out.Attention) != 1 {
		t.Fatalf("got %+v, want only Rex", out.Attention)
	}
	a := out.Attention[0]
	if a.Name != "Rex" || a.Description != description || a.TrainerNotes != trainer || !slices.Equal(a.Tags, []string{"reactive"}) {
		t.Errorf("handling details are missing or cut: %+v", a)
	}
	if a.Quarantine == nil || a.Quarantine.Incident != incident || len(a.BiteIncidents) != 1 || a.BiteIncidents[0].Details != incident {
		t.Errorf("the bite is missing or cut: %+v", a)
	}
}

func checkSummaryTags(t *testing.T, f *toolFixture) {
	for name, status := range map[string]string{"Fostered": "foster", "Archived": "archived", "Vet": "under_vet_care"} {
		a := handlers.CreateTestAnimal(t, f.db, f.dogs.ID, name, "Dog")
		must(t, f.db.Model(a).Update("status", status).Error)
	}
	f.tag(f.rex, "reactive")
	f.tag(f.rex, "mouthy")
	f.tag(f.tom, "shy") // another group

	// Weeks after the last change to any of them.
	out, err := f.at(time.Now().AddDate(0, 0, 40).Format(time.RFC3339)).preShiftSummary(preShiftInput{})
	must(t, err)
	if len(out.Changes) != 0 {
		t.Errorf("changes: got %+v", out.Changes)
	}
	got := map[string]string{}
	for _, a := range out.Animals {
		if a.Tags == nil {
			t.Errorf("%s: no tags must be an empty list", a.Name)
		}
		slices.Sort(a.Tags)
		got[a.Name] = strings.Join(a.Tags, ", ")
	}
	if want := map[string]string{"Rex": "mouthy, reactive", "Vet": ""}; !maps.Equal(got, want) {
		t.Errorf("got %q, want %q", got, want)
	}
}

func checkSummaryLongNotes(t *testing.T, f *toolFixture) {
	quarantined := handlers.CreateTestAnimal(t, f.db, f.dogs.ID, "Quarantined", "Dog")
	must(t, f.db.Model(quarantined).Update("status", "bite_quarantine").Error)
	fits, long := strings.Repeat("ü", longText), strings.Repeat("ü", longText)+" then grabbed a hand"
	cut := fits + "… [cut off]"
	when := time.Date(2026, 7, 15, 15, 0, 0, 0, time.UTC)
	add := func(a *models.Animal, content, behavior string) {
		t.Helper()
		must(t, f.db.Create(&models.AnimalComment{AnimalID: a.ID, UserID: f.colleague.ID, Content: content,
			Metadata: &models.SessionMetadata{BehaviorNotes: behavior}, CreatedAt: when}).Error)
		when = when.Add(-time.Minute)
	}
	add(quarantined, long, long)
	add(f.rex, long, "calm")
	add(f.rex, "short", long)
	add(f.rex, fits, "calm")

	c := f.at("2026-07-15T12:00:00-05:00")
	out, err := c.preShiftSummary(preShiftInput{})
	must(t, err)
	want := []struct {
		text, behavior string
		truncated      bool
	}{{long, long, false}, {cut, "calm", true}, {"short", cut, true}, {fits, "calm", false}}
	if len(out.Changes) != len(want) {
		t.Fatalf("got %d changes, want %d", len(out.Changes), len(want))
	}
	for i, w := range want {
		if ch := out.Changes[i]; ch.Text != w.text || ch.Session.BehaviorNotes != w.behavior || ch.Truncated != w.truncated {
			t.Errorf("note %d: %d and %d characters, truncated %v", i, len([]rune(ch.Text)), len([]rune(ch.Session.BehaviorNotes)), ch.Truncated)
		}
	}

	// list_changes keeps its shorter limit, for every animal.
	list, err := c.listChanges(listChangesInput{Since: "2026-07-15"})
	must(t, err)
	if got := list.Changes[0].Text; got != strings.Repeat("ü", shortText)+"… [cut off]" {
		t.Errorf("list_changes returned %d characters", len([]rune(got)))
	}
}

// However much else happened since, no note about a quarantined animal is left out.
func checkSummaryBusy(t *testing.T, f *toolFixture) {
	quarantined := handlers.CreateTestAnimal(t, f.db, f.dogs.ID, "Quarantined", "Dog")
	must(t, f.db.Model(quarantined).Update("status", "bite_quarantine").Error)
	long := strings.Repeat("ü", shortText) + " then grabbed a hand"
	when := time.Date(2026, 7, 15, 15, 0, 0, 0, time.UTC)
	add := func(a *models.Animal, content string, n int) {
		t.Helper()
		for range n {
			must(t, f.db.Create(&models.AnimalComment{AnimalID: a.ID, UserID: f.colleague.ID, Content: content, CreatedAt: when}).Error)
			when = when.Add(-time.Second)
		}
	}
	summary := func(wantQuarantined, wantOther int, wantTruncated bool) preShiftOutput {
		t.Helper()
		out, err := f.at("2026-07-15T12:00:00-05:00").preShiftSummary(preShiftInput{})
		must(t, err)
		got := map[string]int{}
		for _, ch := range out.Changes {
			got[ch.Animal]++
			if ch.Animal == "Quarantined" && (ch.Text != long || ch.Truncated) {
				t.Errorf("a quarantine note was cut to %d characters", len([]rune(ch.Text)))
			}
		}
		if got["Quarantined"] != wantQuarantined || got["Rex"] != wantOther || out.ChangesTruncated != wantTruncated {
			t.Errorf("got %v, truncated %v; want %d quarantine notes, %d others, truncated %v",
				got, out.ChangesTruncated, wantQuarantined, wantOther, wantTruncated)
		}
		if !slices.IsSortedFunc(out.Changes, func(a, b clippedChange) int { return strings.Compare(b.At, a.At) }) {
			t.Error("changes are not newest first")
		}
		return out
	}

	// Quarantine notes don't use up the limit for the others either.
	add(quarantined, long, maxLimit+1)
	add(f.rex, "routine", maxLimit)
	summary(maxLimit+1, maxLimit, false)
	add(f.rex, "routine", 1)
	add(quarantined, long, 1) // older than everything else
	out := summary(maxLimit+2, maxLimit, true)
	if last := out.Changes[len(out.Changes)-1]; last.Animal != "Quarantined" {
		t.Errorf("the oldest change is %+v, want the quarantine note", last)
	}
}

// sessions adds n session reports about a, a second apart, the newest at when.
func (f *toolFixture) sessions(a *models.Animal, when time.Time, n int, content string, m models.SessionMetadata) {
	f.t.Helper()
	for i := range n {
		must(f.t, f.db.Create(&models.AnimalComment{AnimalID: a.ID, UserID: f.colleague.ID, Content: content,
			Metadata: &m, CreatedAt: when.Add(-time.Duration(i) * time.Second)}).Error)
	}
}

// A result that Claude won't take helps nobody: routine changes make way for
// how to handle the animals.
func checkSummaryBudget(t *testing.T, f *toolFixture) {
	quarantined := handlers.CreateTestAnimal(t, f.db, f.dogs.ID, "Quarantined", "Dog")
	profile := strings.Repeat("ü", 2*longText) + " Two handlers."
	must(t, f.db.Model(quarantined).Updates(map[string]any{"status": "bite_quarantine", "description": profile, "trainer_notes": profile}).Error)
	bite := strings.Repeat("ü", 2*longText) + " then grabbed a hand"
	when := time.Date(2026, 7, 15, 15, 0, 0, 0, time.UTC)
	f.sessions(quarantined, when.Add(-time.Hour), 2, bite, models.SessionMetadata{BehaviorNotes: bite}) // the oldest

	summary := func() (out preShiftOutput, routine, cut int) {
		t.Helper()
		out, err := f.at("2026-07-15T12:00:00-05:00").preShiftSummary(preShiftInput{})
		must(t, err)
		size, err := jsonSize(out)
		must(t, err)
		if size > maxSummary {
			t.Errorf("the summary is %d characters", size)
		}
		if a := out.Attention; len(a) != 1 || a[0].Description != profile || a[0].TrainerNotes != profile {
			t.Error("handling details are missing or cut")
		}
		if strings.Contains(out.Note, quarantineCutNote) {
			t.Error("says that quarantine notes were cut")
		}
		full := 0
		for _, ch := range out.Changes {
			switch {
			case ch.Animal != "Quarantined":
				routine++
				if ch.Truncated {
					cut++
				} else if cut > 0 {
					t.Error("a newer change was cut before an older one")
				}
			case ch.Text == bite && ch.Session.BehaviorNotes == bite && !ch.Truncated:
				full++
			}
		}
		if full != 2 {
			t.Errorf("got %d quarantine notes in full, want 2", full)
		}
		return out, routine, cut
	}

	long := strings.Repeat("ü", 2000)
	f.sessions(f.rex, when, 10, "routine", models.SessionMetadata{SessionOutcome: long})
	if out, routine, cut := summary(); routine != 10 || cut != 0 || out.ChangesTruncated {
		t.Errorf("it fits, but got %d routine changes, %d cut, truncated %v", routine, cut, out.ChangesTruncated)
	}
	// Shortening is enough.
	f.sessions(f.rex, when.Add(-time.Minute), 50, "routine", models.SessionMetadata{SessionOutcome: long})
	if out, routine, cut := summary(); routine != 60 || cut == 0 || cut == 60 || out.ChangesTruncated {
		t.Errorf("got %d routine changes, %d cut, truncated %v; want all 60, only the older ones cut", routine, cut, out.ChangesTruncated)
	}
	// Shortening isn't enough.
	f.sessions(f.rex, when.Add(-2*time.Minute), 40, long, models.SessionMetadata{SessionOutcome: long, BehaviorNotes: long, OtherNotes: long})
	if out, routine, cut := summary(); routine == 0 || routine == 100 || cut != routine || !out.ChangesTruncated {
		t.Errorf("got %d routine changes, %d cut, truncated %v; want fewer than 100, all cut", routine, cut, out.ChangesTruncated)
	}
}

// Quarantine notes that are too long by themselves are cut, never left out.
func checkSummaryQuarantineBudget(t *testing.T, f *toolFixture) {
	quarantined := handlers.CreateTestAnimal(t, f.db, f.dogs.ID, "Quarantined", "Dog")
	profile := strings.Repeat("ü", 2*longText) + " Two handlers."
	must(t, f.db.Model(quarantined).Updates(map[string]any{"status": "bite_quarantine", "description": profile}).Error)
	long := strings.Repeat("ü", 2*longText)
	when := time.Date(2026, 7, 15, 15, 0, 0, 0, time.UTC)
	f.sessions(f.rex, when, 1, "routine", models.SessionMetadata{})

	for _, n := range []int{15, 60} { // 60 don't fit at shortText either
		must(t, f.db.Where("animal_id = ?", quarantined.ID).Delete(&models.AnimalComment{}).Error)
		f.sessions(quarantined, when, n, long, models.SessionMetadata{SessionOutcome: long, BehaviorNotes: long, OtherNotes: long})
		out, err := f.at("2026-07-15T12:00:00-05:00").preShiftSummary(preShiftInput{})
		must(t, err)
		size, err := jsonSize(out)
		must(t, err)
		if size > maxSummary {
			t.Errorf("%d notes: the summary is %d characters", n, size)
		}
		if len(out.Changes) != n || slices.ContainsFunc(out.Changes, func(ch clippedChange) bool { return ch.Animal != "Quarantined" }) {
			t.Errorf("got %d changes, want the %d quarantine notes", len(out.Changes), n)
		}
		if last := out.Changes[len(out.Changes)-1]; !last.Truncated || !strings.HasPrefix(last.Text, strings.Repeat("ü", minText)) {
			t.Errorf("%d notes: the oldest isn't marked as cut, or too little is left of it: %+v", n, last)
		}
		if !out.ChangesTruncated || !strings.HasSuffix(out.Note, quarantineCutNote) {
			t.Errorf("%d notes: truncated %v, note %q", n, out.ChangesTruncated, out.Note)
		}
		if len(out.Attention) != 1 || out.Attention[0].Description != profile {
			t.Error("handling details are missing or cut")
		}
	}
}

// Old incidents that were left open or closed with a later quarantine's end date.
func checkOpenIncidents(t *testing.T, f *toolFixture) {
	add := func(name, status string, starts ...string) {
		a := handlers.CreateTestAnimal(t, f.db, f.dogs.ID, name, "Dog")
		must(t, f.db.Model(a).Update("status", status).Error)
		for _, start := range starts {
			must(t, f.db.Create(&models.AnimalBQIncident{AnimalID: a.ID, StartDate: day(t, start)}).Error)
		}
	}
	add("Left long ago", "available", "2026-01-05")
	add("Left lately", "available", "2026-07-01")
	add("Vet", "under_vet_care", "2026-01-05")
	add("Again", "bite_quarantine", "2026-01-05", "2026-05-01")
	// A release used to give every open incident its own end date.
	sharedEnd := func(name, end string, starts ...string) {
		add(name, "available", starts...)
		must(t, f.db.Exec("UPDATE animal_bq_incidents SET end_date = ? WHERE animal_id = (SELECT id FROM animals WHERE name = ? AND group_id = ?)", day(t, end), name, f.dogs.ID).Error)
	}
	sharedEnd("Twice", "2026-07-10", "2026-01-05", "2026-07-01")
	// The same, but too long ago to need attention.
	sharedEnd("Stale", "2026-05-11", "2026-01-05", "2026-05-01")
	// Quarantined again for a bite before its release: the first end date is right.
	add("Overlap", "bite_quarantine", "2025-12-10", "2025-12-15")
	must(t, f.db.Exec("UPDATE animal_bq_incidents SET end_date = ? WHERE start_date = ?", day(t, "2025-12-16"), day(t, "2025-12-10")).Error)

	c := f.at("2026-07-15T12:00:00-05:00")
	summary, err := c.preShiftSummary(preShiftInput{})
	must(t, err)
	states := func(bites []biteIncident) string {
		var out []string
		for _, b := range bites {
			out = append(out, strings.TrimSpace(b.StartDate+" "+b.State+" "+b.EndDate))
		}
		return strings.Join(out, ", ")
	}
	got := map[string]string{}
	for _, a := range summary.Attention {
		got[a.Name] = states(a.BiteIncidents)
	}
	want := map[string]string{"Left lately": "2026-07-01 end_unknown", "Vet": "", "Again": "2026-05-01 ongoing",
		"Twice": "2026-07-01 ended 2026-07-10", "Overlap": "2025-12-15 ongoing"}
	if !maps.Equal(got, want) {
		t.Errorf("attention: got %q, want %q", got, want)
	}
	for name, want := range map[string]string{
		"Left long ago": "2026-01-05 end_unknown",
		"Again":         "2026-01-05 end_unknown, 2026-05-01 ongoing",
		"Twice":         "2026-01-05 end_unknown, 2026-07-01 ended 2026-07-10",
		"Stale":         "2026-01-05 end_unknown, 2026-05-01 ended 2026-05-11",
		"Overlap":       "2025-12-10 ended 2025-12-16, 2025-12-15 ongoing",
	} {
		out, err := c.getAnimal(getAnimalInput{Name: name})
		must(t, err)
		if got := states(out.Animal.BiteIncidents); got != want {
			t.Errorf("%s: got %q, want %q", name, got, want)
		}
	}
}

// The whole way through: the bulk edit page's handler, then what Claude is told.
func checkBulkQuarantine(t *testing.T, f *toolFixture) {
	must(t, f.db.Model(f.me).Update("is_admin", true).Error)
	now := time.Now()
	states := func() string {
		c := f.at(now.Add(time.Minute).Format(time.RFC3339))
		out, err := c.getAnimal(getAnimalInput{AnimalID: f.rex.ID})
		must(t, err)
		got := out.Animal.Status
		for _, b := range out.Animal.BiteIncidents {
			got += " " + b.State
		}
		return got
	}
	for _, step := range []struct{ status, want string }{
		{"bite_quarantine", "bite_quarantine ongoing"},
		{"available", "available ended"},
		{"bite_quarantine", "bite_quarantine ended ongoing"},
		{"under_vet_care", "under_vet_care ended ended"},
	} {
		w := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(w)
		c.Set("user_id", f.me.ID)
		c.Set("is_admin", true)
		c.Request = httptest.NewRequest(http.MethodPost, "/", strings.NewReader(fmt.Sprintf(`{"animal_ids":[%d],"status":%q}`, f.rex.ID, step.status)))
		handlers.BulkUpdateAnimals(f.db)(c)
		if w.Code != http.StatusOK {
			t.Fatalf("bulk edit: %d %s", w.Code, w.Body)
		}
		if got := states(); got != step.want {
			t.Errorf("after a bulk edit to %s: got %q, want %q", step.status, got, step.want)
		}
	}
}

func checkExactName(t *testing.T, f *toolFixture) {
	for i := range 27 {
		handlers.CreateTestAnimal(t, f.db, f.dogs.ID, fmt.Sprintf("Betty %02d", i), "Dog")
	}
	ty := handlers.CreateTestAnimal(t, f.db, f.dogs.ID, "Ty", "Dog")
	c := f.at("2026-07-15T12:00:00-05:00")

	out, err := c.getAnimal(getAnimalInput{Name: " tY "})
	must(t, err)
	if out.Animal == nil || out.Animal.AnimalID != ty.ID {
		t.Errorf("asking for Ty gave %+v", out)
	}
	out, err = c.getAnimal(getAnimalInput{Name: "bett"})
	must(t, err)
	if len(out.Matches) != 25 || !out.Truncated {
		t.Errorf("part of a name: %d matches, truncated %v", len(out.Matches), out.Truncated)
	}
}

func checkChangeTypes(t *testing.T, f *toolFixture) {
	when := time.Date(2026, 7, 14, 15, 0, 0, 0, time.UTC)
	must(t, f.db.Create(&models.AnimalImage{AnimalID: &f.rex.ID, UserID: f.colleague.ID, ImageURL: "/api/images/x", Caption: "a photo", CreatedAt: when}).Error)
	must(t, f.db.Create(&models.AnimalVideo{AnimalID: f.rex.ID, UserID: f.colleague.ID, VideoURL: "/api/videos/x", Caption: "a video", CreatedAt: when.Add(1)}).Error)
	must(t, f.db.Create(&models.Update{GroupID: f.dogs.ID, UserID: f.colleague.ID, Title: "Heat", Content: "Bring water", CreatedAt: when.Add(2 * time.Second)}).Error)
	must(t, f.db.Create(&models.AnimalNameHistory{AnimalID: f.rex.ID, OldName: "Max", NewName: "Rex", ChangedBy: f.colleague.ID, CreatedAt: when.Add(3 * time.Second)}).Error)
	must(t, f.db.Create(&models.AnimalBQIncident{AnimalID: f.rex.ID, StartDate: day(t, "2026-07-14"), IncidentDetails: "nipped", CreatedAt: when.Add(4 * time.Second)}).Error)
	must(t, f.db.Model(f.rex).Updates(map[string]any{"status": "under_vet_care", "last_status_change": when.Add(5 * time.Second), "created_at": when.AddDate(-1, 0, 0)}).Error)
	gone := handlers.CreateTestAnimal(t, f.db, f.dogs.ID, "Gone", "Dog")
	f.note(gone, "2026-07-14T10:00:00-05:00", "on a deleted animal")
	must(t, f.db.Delete(gone).Error)

	c := f.at("2026-07-15T12:00:00-05:00")
	out, err := c.listChanges(listChangesInput{Since: "2026-07-14"})
	must(t, err)
	var got []string
	for _, ch := range out.Changes {
		got = append(got, ch.Type+": "+ch.Text)
		if ch.Type != "group_update" && (ch.Animal != "Rex" || ch.AnimalID != f.rex.ID) || ch.Group != f.dogs.Name {
			t.Errorf("%+v", ch)
		}
		if strings.HasPrefix(ch.URL, "/") {
			t.Errorf("%s has a relative link %s", ch.Type, ch.URL)
		}
	}
	slices.Sort(got)
	want := []string{
		"bite_incident: Bite quarantine started 2026-07-14: nipped",
		"group_update: Heat: Bring water",
		"photo: a photo",
		"rename: Renamed from Max to Rex",
		"status_change: Status is now under_vet_care",
		"video: a video",
	}
	if !slices.Equal(got, want) {
		t.Errorf("got  %q\nwant %q", got, want)
	}

	animal, err := c.getAnimal(getAnimalInput{Name: "rex"})
	must(t, err)
	d := animal.Animal
	if len(d.Media) != 2 || d.TotalMedia != 2 || len(d.PastNames) != 1 || len(d.BiteIncidents) != 1 || d.Status != "under_vet_care" {
		t.Errorf("animal: %+v", d)
	}
}

func checkBadInput(t *testing.T, f *toolFixture) {
	c := f.at("2026-07-15T12:00:00-05:00")
	for name, run := range map[string]func() error{
		"no since":         func() error { _, err := c.listChanges(listChangesInput{}); return err },
		"since later":      func() error { _, err := c.listChanges(listChangesInput{Since: "2027-01-01"}); return err },
		"offset":           func() error { _, err := c.listChanges(listChangesInput{Since: "2026-07-01", Offset: -1}); return err },
		"no animal":        func() error { _, err := c.getAnimal(getAnimalInput{}); return err },
		"unknown status":   func() error { _, err := c.listAnimals(listAnimalsInput{Status: "lost"}); return err },
		"bad date":         func() error { _, err := c.listShifts(listShiftsInput{StartDate: "07/15/2026"}); return err },
		"backwards":        func() error { _, err := c.listShifts(listShiftsInput{EndDate: "2026-07-01"}); return err },
		"too many days":    func() error { _, err := c.listShifts(listShiftsInput{EndDate: "2026-08-15"}); return err },
		"summary for past": func() error { _, err := c.preShiftSummary(preShiftInput{Date: "2026-07-14"}); return err },
	} {
		var forUser userError
		if err := run(); !errors.As(err, &forUser) {
			t.Errorf("%s: got %v, want an error meant for the user", name, err)
		}
	}

	// Several animals with one name: ask which, rather than guess.
	handlers.CreateTestAnimal(t, f.db, f.dogs.ID, "Rex", "Dog")
	handlers.CreateTestAnimal(t, f.db, f.dogs.ID, "Rexy", "Dog")
	out, err := c.getAnimal(getAnimalInput{Name: "REX"})
	must(t, err)
	if out.Animal != nil || len(out.Matches) != 2 {
		t.Errorf("two animals called Rex: got %+v", out)
	}
}
