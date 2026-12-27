package mcpserver

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/networkengineer-cloud/go-volunteer-media/internal/handlers"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/shelterclock"
)

const (
	maxShiftDays  = 31
	maxShiftSlots = 400

	// How far to look for the user's own next and last shift.
	shiftSearchDays = 60
	// What to summarise when there is no last shift.
	fallbackDays = 7
	// How long a bite is worth pointing out after the quarantine ended.
	recentBiteDays = 30
	maxAttention   = 100

	// How many characters of JSON a summary may be. Claude takes about 150,000
	// per tool result: https://claude.com/docs/connectors/building
	maxSummary = 120_000
	// The least to keep of each text about an animal in bite quarantine.
	minText = 100

	quarantineCutNote = "There was too much to show in full: some older texts about animals in bite quarantine are cut off. The full texts are in the portal."
)

// today is the shelter's current calendar date, as UTC midnight.
func (c *call) today() time.Time { return shelterclock.DateOf(c.now, c.loc) }

func parseDate(field, raw string) (time.Time, error) {
	d, err := time.Parse(dateLayout, strings.TrimSpace(raw))
	if err != nil {
		return time.Time{}, userErrorf("%s must be a date such as 2026-03-08.", field)
	}
	return d, nil
}

// schedulingGroups narrows the user's groups to ref, and to those that use
// scheduling.
func (c *call) schedulingGroups(ref string) ([]models.Group, error) {
	groups, err := c.groupsFor(ref)
	if err != nil {
		return nil, err
	}
	groups = slices.DeleteFunc(slices.Clone(groups), func(g models.Group) bool { return !g.SchedulingEnabled })
	if len(groups) == 0 {
		if strings.TrimSpace(ref) != "" {
			return nil, userError("Scheduling is not turned on for that group.")
		}
		return nil, userError("Scheduling is not turned on for any of your groups.")
	}
	return groups, nil
}

// --- list_shifts ---

type listShiftsInput struct {
	StartDate string `json:"start_date,omitempty" jsonschema:"YYYY-MM-DD at the shelter (default today)"`
	EndDate   string `json:"end_date,omitempty" jsonschema:"YYYY-MM-DD, included; at most 31 days in all (default 6 days after start_date)"`
	Group     string `json:"group,omitempty" jsonschema:"group name or ID; leave out for all your groups"`
	OnlyMine  bool   `json:"only_mine,omitempty" jsonschema:"only your own shifts, including ones you are covering"`
}

type onShift struct {
	Name     string `json:"name"`
	Status   string `json:"status" jsonschema:"normal, covering (took someone's shift) or needs_coverage (is looking for someone to take it)"`
	Priority string `json:"priority,omitempty" jsonschema:"for needs_coverage: normal or optional"`
	IsYou    bool   `json:"is_you,omitempty"`
}

type shiftSlot struct {
	Group      string    `json:"group"`
	Date       string    `json:"date"`
	Weekday    string    `json:"weekday"`
	Time       string    `json:"time"`
	Volunteers []onShift `json:"volunteers"`
}

type listShiftsOutput struct {
	TimeZone  string      `json:"time_zone"`
	Today     string      `json:"today"`
	StartDate string      `json:"start_date"`
	EndDate   string      `json:"end_date"`
	Shifts    []shiftSlot `json:"shifts"`
	Note      string      `json:"note,omitempty"`
	Truncated bool        `json:"truncated" jsonschema:"true when later shifts were left out; ask for fewer days"`
}

func (c *call) listShifts(in listShiftsInput) (listShiftsOutput, error) {
	out := listShiftsOutput{TimeZone: c.loc.String(), Today: c.today().Format(dateLayout), Shifts: []shiftSlot{}}
	start := c.today()
	var err error
	if strings.TrimSpace(in.StartDate) != "" {
		if start, err = parseDate("start_date", in.StartDate); err != nil {
			return out, err
		}
	}
	end := start.AddDate(0, 0, 6)
	if strings.TrimSpace(in.EndDate) != "" {
		if end, err = parseDate("end_date", in.EndDate); err != nil {
			return out, err
		}
	}
	if end.Before(start) {
		return out, userError("end_date must not be before start_date.")
	}
	if end.After(start.AddDate(0, 0, maxShiftDays-1)) {
		return out, userErrorf("Ask for at most %d days at a time.", maxShiftDays)
	}
	out.StartDate, out.EndDate = start.Format(dateLayout), end.Format(dateLayout)
	if start.Before(c.today()) {
		out.Note = "Dates before today are worked out from today's schedule; old schedules aren't kept."
	}
	groups, err := c.schedulingGroups(in.Group)
	if err != nil {
		return out, err
	}

	for _, g := range groups {
		roster, err := handlers.ScheduleRoster(c.db, g.ID, c.user.ID, start, end)
		if err != nil {
			return out, err
		}
		for _, slot := range roster {
			if len(slot.Members) == 0 || (in.OnlyMine && !c.isOn(slot)) {
				continue
			}
			s := shiftSlot{
				Group: g.Name, Date: slot.Date, Weekday: time.Weekday(slot.DayOfWeek).String(),
				Time: handlers.SlotLabel(slot.DayOfWeek, slot.Hour),
			}
			for _, m := range slot.Members {
				s.Volunteers = append(s.Volunteers, onShift{
					Name:   person(models.User{FirstName: m.FirstName, LastName: m.LastName, Username: m.Username}),
					Status: m.Status, Priority: m.Priority, IsYou: m.UserID == c.user.ID,
				})
			}
			out.Shifts = append(out.Shifts, s)
		}
	}
	// Each group's slots are in order already; interleave the groups by date
	// so that cutting the list off drops the latest dates, not whole groups.
	slices.SortStableFunc(out.Shifts, func(a, b shiftSlot) int { return strings.Compare(a.Date, b.Date) })
	if len(out.Shifts) > maxShiftSlots {
		out.Shifts, out.Truncated = out.Shifts[:maxShiftSlots], true
	}
	return out, nil
}

// isOn reports whether the user works this slot. The roster has already
// swapped out anyone whose shift was taken over and added whoever took it.
func (c *call) isOn(slot handlers.RosterSlot) bool {
	for _, m := range slot.Members {
		if m.UserID == c.user.ID {
			return true
		}
	}
	return false
}

// --- pre_shift_summary ---

// myShift is a run of consecutive slots the user works on one date.
type myShift struct {
	group       models.Group
	date        time.Time
	first, last int
	start, end  time.Time
}

func (c *call) myShifts(g models.Group, roster []handlers.RosterSlot) ([]myShift, error) {
	var shifts []myShift
	for _, slot := range roster {
		if !c.isOn(slot) {
			continue
		}
		date, err := time.Parse(dateLayout, slot.Date)
		if err != nil {
			return nil, err
		}
		at := func(minutes int) time.Time {
			return time.Date(date.Year(), date.Month(), date.Day(), slot.Hour, minutes, 0, 0, c.loc)
		}
		end := at(handlers.SlotMinutes(slot.DayOfWeek, slot.Hour))
		if n := len(shifts); n > 0 && shifts[n-1].date.Equal(date) && shifts[n-1].last == slot.Hour-1 {
			shifts[n-1].last, shifts[n-1].end = slot.Hour, end
			continue
		}
		shifts = append(shifts, myShift{group: g, date: date, first: slot.Hour, last: slot.Hour, start: at(0), end: end})
	}
	return shifts, nil
}

type preShiftInput struct {
	Date  string `json:"date,omitempty" jsonschema:"YYYY-MM-DD, today or later; leave out for your next shift"`
	Group string `json:"group,omitempty" jsonschema:"group name or ID; leave out to use whichever group the shift is in"`
}

type shiftInfo struct {
	Group   string `json:"group"`
	Date    string `json:"date"`
	Weekday string `json:"weekday"`
	Time    string `json:"time"`
}

type attention struct {
	animalRef
	StatusSince   string         `json:"status_since,omitempty"`
	Description   string         `json:"description,omitempty" jsonschema:"the animal's profile in full; may hold handling instructions"`
	TrainerNotes  string         `json:"trainer_notes,omitempty"`
	Tags          []string       `json:"tags"`
	Quarantine    *quarantine    `json:"quarantine,omitempty"`
	BiteIncidents []biteIncident `json:"bite_incidents,omitempty" jsonschema:"ongoing, or from the last 30 days"`
}

type taggedAnimal struct {
	animalRef
	Tags []string `json:"tags"`
}

type coverageRequest struct {
	Group    string `json:"group"`
	Date     string `json:"date"`
	Time     string `json:"time"`
	Name     string `json:"name"`
	Priority string `json:"priority" jsonschema:"normal or optional"`
	IsYours  bool   `json:"is_yours,omitempty"`
}

type preShiftOutput struct {
	TimeZone             string            `json:"time_zone"`
	Now                  string            `json:"now"`
	Shift                *shiftInfo        `json:"shift,omitempty" jsonschema:"the shift this is for; missing if you have none"`
	LastShift            *shiftInfo        `json:"last_shift,omitempty" jsonschema:"your previous shift in that group, going by the current schedule"`
	Groups               []string          `json:"groups" jsonschema:"the groups covered by changes, attention and animals"`
	ChangesSince         string            `json:"changes_since"`
	Changes              []clippedChange   `json:"changes" jsonschema:"every note about an animal in bite quarantine, and at most the newest 100 other changes; texts that are cut off are marked truncated, and those about animals in bite quarantine are in full unless note says otherwise"`
	ChangesTruncated     bool              `json:"changes_truncated" jsonschema:"true when there are older changes, other than notes about animals in bite quarantine, which are all here; use list_changes with since set to changes_since for the rest"`
	Attention            []attention       `json:"attention"`
	AttentionTruncated   bool              `json:"attention_truncated"`
	Animals              []taggedAnimal    `json:"animals" jsonschema:"every animal at the shelter in these groups, changed or not; leaves out fostered and archived animals"`
	OpenCoverageRequests []coverageRequest `json:"open_coverage_requests"`
	Note                 string            `json:"note,omitempty"`
}

func (s myShift) info() *shiftInfo {
	weekday := s.date.Weekday()
	return &shiftInfo{
		Group: s.group.Name, Date: s.date.Format(dateLayout), Weekday: weekday.String(),
		Time: handlers.HoursLabel(int(weekday), s.first, s.last),
	}
}

func (c *call) preShiftSummary(in preShiftInput) (preShiftOutput, error) {
	out := preShiftOutput{TimeZone: c.loc.String(), Now: c.moment(c.now), Groups: []string{}, OpenCoverageRequests: []coverageRequest{}}
	groups, err := c.groupsFor(in.Group)
	if err != nil {
		return out, err
	}
	today := c.today()
	from, to := today.AddDate(0, 0, -shiftSearchDays), today.AddDate(0, 0, shiftSearchDays)
	var date time.Time // zero when not asked for
	if strings.TrimSpace(in.Date) != "" {
		if date, err = parseDate("date", in.Date); err != nil {
			return out, err
		}
		if date.Before(today) || date.After(to) {
			return out, userErrorf("date must be from today up to %d days ahead.", shiftSearchDays)
		}
	}

	var next, last *myShift
	rosters := map[uint][]handlers.RosterSlot{}
	var mine []myShift
	for _, g := range groups {
		if !g.SchedulingEnabled {
			continue
		}
		roster, err := handlers.ScheduleRoster(c.db, g.ID, c.user.ID, from, to)
		if err != nil {
			return out, err
		}
		rosters[g.ID] = roster
		shifts, err := c.myShifts(g, roster)
		if err != nil {
			return out, err
		}
		mine = append(mine, shifts...)
	}
	for i, s := range mine {
		// A shift that has started but not ended still counts as the next one.
		if s.end.After(c.now) && (date.IsZero() || s.date.Equal(date)) && (next == nil || s.start.Before(next.start)) {
			next = &mine[i]
		}
	}
	if next != nil {
		groups = []models.Group{next.group}
		out.Shift = next.info()
	}
	for i, s := range mine {
		if !s.end.After(c.now) && slices.Contains(groupIDs(groups), s.group.ID) && (last == nil || s.end.After(last.end)) {
			last = &mine[i]
		}
	}

	var notes []string
	since := c.now.AddDate(0, 0, -fallbackDays)
	if last != nil {
		since = last.end
		out.LastShift = last.info()
	} else {
		notes = append(notes, fmt.Sprintf("No earlier shift was found, so changes cover the last %d days.", fallbackDays))
	}
	switch {
	case len(rosters) == 0:
		notes = append(notes, "Scheduling is not turned on here, so there are no shifts or coverage requests to show.")
	case next == nil && date.IsZero():
		notes = append(notes, fmt.Sprintf("You have no shift in the next %d days, so there are no coverage requests to show.", shiftSearchDays))
	case next == nil:
		notes = append(notes, "You have no shift left on that date; coverage requests are for the whole day.")
	}
	out.Note = strings.Join(notes, " ")
	out.ChangesSince = c.moment(since)
	for _, g := range groups {
		out.Groups = append(out.Groups, g.Name)
	}

	if out.Animals, err = c.taggedAnimals(groups); err != nil {
		return out, err
	}
	var quarantined []uint
	for _, a := range out.Animals {
		if a.Status == "bite_quarantine" {
			quarantined = append(quarantined, a.AnimalID)
		}
	}
	if out.Changes, out.ChangesTruncated, err = c.changes(groups, since, c.now, maxLimit, 0, longText, quarantined); err != nil {
		return out, err
	}
	if out.Attention, out.AttentionTruncated, err = c.attention(groups); err != nil {
		return out, err
	}

	if next != nil {
		date = next.date
	}
	for _, g := range groups {
		for _, slot := range rosters[g.ID] {
			if slot.Date != date.Format(dateLayout) || (next != nil && (slot.Hour < next.first || slot.Hour > next.last)) {
				continue
			}
			for _, m := range slot.Members {
				if m.Status == handlers.RosterNeedsCoverage {
					out.OpenCoverageRequests = append(out.OpenCoverageRequests, coverageRequest{
						Group: g.Name, Date: slot.Date, Time: handlers.SlotLabel(slot.DayOfWeek, slot.Hour),
						Name:     person(models.User{FirstName: m.FirstName, LastName: m.LastName, Username: m.Username}),
						Priority: m.Priority, IsYours: m.UserID == c.user.ID,
					})
				}
			}
		}
	}
	err = out.fit(quarantined)
	return out, err
}

// fit makes out at most maxSummary characters of JSON by cutting its changes,
// older ones first. Those about the quarantined animals are cut only when
// shortening and then dropping the others isn't enough, and are never dropped.
// Nothing else is cut, so out can stay too long if the rest alone is.
func (out *preShiftOutput) fit(quarantined []uint) error {
	size, err := jsonSize(out)
	if err != nil || size <= maxSummary {
		return err
	}
	aboutQuarantined := func(ch clippedChange) bool { return slices.Contains(quarantined, ch.AnimalID) }

	// shorten cuts texts to maxText, oldest first, until size is at most target.
	shorten := func(quarantine bool, maxText, target int) (cut bool, err error) {
		for i := len(out.Changes) - 1; i >= 0 && size > target; i-- {
			ch := out.Changes[i]
			if aboutQuarantined(ch) != quarantine {
				continue
			}
			before, err := jsonSize(ch)
			if err != nil {
				return cut, err
			}
			ch = ch.shortened(maxText)
			after, err := jsonSize(ch)
			if err != nil {
				return cut, err
			}
			if after < before {
				out.Changes[i], size, cut = ch, size-before+after, true
			}
		}
		return cut, nil
	}

	if _, err := shorten(false, shortText, maxSummary); err != nil {
		return err
	}
	for i := len(out.Changes) - 1; i >= 0 && size > maxSummary; i-- {
		if aboutQuarantined(out.Changes[i]) {
			continue
		}
		dropped, err := jsonSize(out.Changes[i])
		if err != nil {
			return err
		}
		out.Changes = slices.Delete(out.Changes, i, i+1)
		out.ChangesTruncated = true
		size -= dropped
	}
	if size <= maxSummary {
		return nil
	}

	// Leave room for the note, its key and the punctuation around it.
	target, anyCut := maxSummary-len(quarantineCutNote)-20, false
	for _, maxText := range []int{longText, shortText, minText} {
		cut, err := shorten(true, maxText, target)
		if err != nil {
			return err
		}
		anyCut = anyCut || cut
	}
	if anyCut {
		out.Note = strings.TrimSpace(out.Note + " " + quarantineCutNote)
	}
	return nil
}

// jsonSize is how many characters v is as JSON.
func jsonSize(v any) (int, error) {
	b, err := json.Marshal(v)
	return utf8.RuneCount(b), err
}

// taggedAnimals lists every animal at the shelter in groups with its tags.
func (c *call) taggedAnimals(groups []models.Group) ([]taggedAnimal, error) {
	out := []taggedAnimal{}
	for _, g := range groups {
		var animals []models.Animal
		if err := handlers.GroupAnimalsQuery(c.db, g.ID, "", "").Preload("Tags").
			Select("id, name, group_id, status").Order("name, id").Find(&animals).Error; err != nil {
			return nil, err
		}
		for _, a := range animals {
			out = append(out, taggedAnimal{animalRef: c.ref(a), Tags: append([]string{}, tagNames(a.Tags)...)})
		}
	}
	return out, nil
}

var attentionStatuses = []string{"bite_quarantine", "under_vet_care", "under_behavior_mod"}

// attention lists the animals in quarantine, vet care or behavior
// modification, and those with a recent bite. Their texts are never cut: they
// can say how to handle the animal safely.
func (c *call) attention(groups []models.Group) ([]attention, bool, error) {
	recent := c.now.AddDate(0, 0, -recentBiteDays).UTC()
	bitten := c.db.Model(&models.AnimalBQIncident{}).Select("animal_id").Where("end_date >= ? OR start_date >= ?", recent, recent)
	var animals []models.Animal
	err := c.db.Preload("BQIncidents").Preload("Tags").Omit("protocol_document_data").
		Where("group_id IN ?", groupIDs(groups)).
		Where("status IN ? OR (status <> ? AND id IN (?))",
			attentionStatuses, "archived", bitten).
		Order("status, name, id").Limit(maxAttention + 1).Find(&animals).Error
	if err != nil {
		return nil, false, err
	}
	truncated := len(animals) > maxAttention
	out := []attention{}
	for _, a := range animals[:min(len(animals), maxAttention)] {
		item := attention{
			animalRef: c.ref(a), StatusSince: c.date(a.LastStatusChange),
			Description: a.Description, TrainerNotes: a.TrainerNotes, Tags: append([]string{}, tagNames(a.Tags)...),
			Quarantine: c.quarantine(a, fullText),
		}
		bites, ongoing := handlers.BQHistory(a, c.loc)
		for _, b := range bites {
			ended := b.EndDate != nil && !b.EndDate.Before(recent)
			if b.ID == ongoing || ended || !b.StartDate.Before(recent) {
				item.BiteIncidents = append(item.BiteIncidents, c.biteIncident(b, ongoing, fullText))
			}
		}
		out = append(out, item)
	}
	return out, truncated, nil
}
