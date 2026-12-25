package mcpserver

import (
	"cmp"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/networkengineer-cloud/go-volunteer-media/internal/handlers"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"gorm.io/gorm"
)

type listChangesInput struct {
	Since  string `json:"since" jsonschema:"YYYY-MM-DD (from the start of that day at the shelter), YYYY-MM-DDTHH:MM (shelter time), or a full RFC 3339 time"`
	Until  string `json:"until,omitempty" jsonschema:"same formats; a date includes that whole day; leave out for now"`
	Group  string `json:"group,omitempty" jsonschema:"group name or ID; leave out for all your groups"`
	Limit  int    `json:"limit,omitempty" jsonschema:"at most 100 (default 50)"`
	Offset int    `json:"offset,omitempty" jsonschema:"skip this many, to read on after a truncated result; pass the same since and the returned until"`
}

type change struct {
	At       string                  `json:"at"`
	Type     string                  `json:"type" jsonschema:"note, photo, video, group_update, rename, status_change or bite_incident"`
	Group    string                  `json:"group"`
	AnimalID uint                    `json:"animal_id,omitempty"`
	Animal   string                  `json:"animal,omitempty"`
	By       string                  `json:"by,omitempty"`
	Text     string                  `json:"text,omitempty"`
	Tags     []string                `json:"tags,omitempty"`
	Session  *models.SessionMetadata `json:"session,omitempty"`
	URL      string                  `json:"url,omitempty"`
}

// clippedChange also says whether its text, or a session field, was cut.
type clippedChange struct {
	change
	Truncated bool `json:"truncated,omitempty" jsonschema:"true when this item's text or a session field was cut off; the rest is on the animal's or group's page in the portal"`
}

// shortened is ch with each of its texts cut to max characters.
func (ch clippedChange) shortened(max int) clippedChange {
	var cut bool
	ch.Text, cut = clipped(ch.Text, max)
	ch.Truncated = ch.Truncated || cut
	if ch.Session != nil {
		ch.Session, cut = clippedSession(*ch.Session, max)
		ch.Truncated = ch.Truncated || cut
	}
	return ch
}

type listChangesOutput struct {
	TimeZone  string   `json:"time_zone"`
	Since     string   `json:"since"`
	Until     string   `json:"until"`
	Changes   []change `json:"changes"`
	Truncated bool     `json:"truncated" jsonschema:"true when there are older changes in the range that are not returned"`
}

func (c *call) listChanges(in listChangesInput) (listChangesOutput, error) {
	out := listChangesOutput{TimeZone: c.loc.String(), Changes: []change{}}
	limit, offset, err := page(in.Limit, in.Offset)
	if err != nil {
		return out, err
	}
	groups, err := c.groupsFor(in.Group)
	if err != nil {
		return out, err
	}
	since, _, err := c.parseMoment("since", in.Since)
	if err != nil {
		return out, err
	}
	until := c.now
	if strings.TrimSpace(in.Until) != "" {
		start, wholeDay, err := c.parseMoment("until", in.Until)
		if err != nil {
			return out, err
		}
		until = start
		if wholeDay {
			y, m, d := start.Date()
			until = time.Date(y, m, d+1, 0, 0, 0, 0, c.loc)
		}
	}
	if !since.Before(until) {
		return out, userError("since must be before until, and not in the future.")
	}
	// To the nanosecond, so that passing it back as until reads the same list.
	out.Since, out.Until = c.moment(since), until.In(c.loc).Format(time.RFC3339Nano)
	changes, truncated, err := c.changes(groups, since, until, limit, offset, shortText, nil)
	if err != nil {
		return out, err
	}
	for _, ch := range changes {
		out.Changes = append(out.Changes, ch.change)
	}
	out.Truncated = truncated
	return out, nil
}

// parseMoment reads a time given in the shelter's zone. wholeDay reports that
// only a date was given, in which case the result is that day's first instant.
func (c *call) parseMoment(field, raw string) (t time.Time, wholeDay bool, err error) {
	raw = strings.TrimSpace(raw)
	if t, err := time.Parse(time.RFC3339, raw); err == nil {
		return t, false, nil
	}
	for _, layout := range []string{"2006-01-02T15:04", "2006-01-02 15:04", "2006-01-02T15:04:05"} {
		if t, err := time.ParseInLocation(layout, raw, c.loc); err == nil {
			return t, false, nil
		}
	}
	if t, err := time.ParseInLocation(dateLayout, raw, c.loc); err == nil {
		return t, true, nil
	}
	return time.Time{}, false, userErrorf("%s must be a date such as 2026-03-08 or a time such as 2026-03-08T17:00.", field)
}

// changes returns what happened in groups from since up to, but not including,
// until, newest first. Each text is cut to maxText characters, except those of
// the animals in inFull. All notes about those animals are returned too, however
// many there are: limit and offset apply only to the other changes.
func (c *call) changes(groups []models.Group, since, until time.Time, limit, offset, maxText int, inFull []uint) (_ []clippedChange, truncated bool, err error) {
	// One more than needed of each type is enough to fill this page and tell
	// whether there is another, whatever the mix of types.
	fetch := offset + limit + 1
	inRange := func(column string) func(*gorm.DB) *gorm.DB {
		return func(tx *gorm.DB) *gorm.DB {
			return tx.Where(column+" >= ? AND "+column+" < ?", since.UTC(), until.UTC()).
				Order(column + " DESC, id DESC").Limit(fetch)
		}
	}
	// Subqueries on models leave out deleted animals.
	ids := groupIDs(groups)
	ofAnimals := func(tx *gorm.DB) *gorm.DB {
		return tx.Where("animal_id IN (?)", c.db.Model(&models.Animal{}).Select("id").Where("group_id IN ?", ids))
	}

	// Goes after inRange, to lift its limit.
	onlyInFull := func(tx *gorm.DB) *gorm.DB {
		return tx.Where("animal_id IN ?", inFull).Limit(-1)
	}
	notInFull := func(tx *gorm.DB) *gorm.DB {
		if len(inFull) == 0 { // NOT IN with an empty list matches nothing
			return tx
		}
		return tx.Where("animal_id NOT IN ?", inFull)
	}
	textLimit := func(animalID uint) int {
		if slices.Contains(inFull, animalID) {
			return fullText
		}
		return maxText
	}

	var (
		fullNotes []models.AnimalComment
		notes     []models.AnimalComment
		images    []models.AnimalImage
		videos    []models.AnimalVideo
		updates   []models.Update
		renames   []models.AnimalNameHistory
		statuses  []models.Animal
		incidents []models.AnimalBQIncident
	)
	for _, err := range []error{
		c.db.Scopes(ofAnimals, inRange("created_at"), onlyInFull).Preload("User").Preload("Tags").Find(&fullNotes).Error,
		c.db.Scopes(ofAnimals, inRange("created_at"), notInFull).Preload("User").Preload("Tags").Find(&notes).Error,
		handlers.AnimalImagesQuery(c.db).Scopes(ofAnimals, inRange("created_at")).Find(&images).Error,
		c.db.Scopes(ofAnimals, inRange("created_at")).Preload("User").Find(&videos).Error,
		c.db.Where("group_id IN ?", ids).Scopes(inRange("created_at")).Preload("User").Find(&updates).Error,
		c.db.Scopes(ofAnimals, inRange("created_at")).Find(&renames).Error,
		c.db.Where("group_id IN ?", ids).Scopes(inRange("last_status_change")).Omit("protocol_document_data").Find(&statuses).Error,
		c.db.Scopes(ofAnimals, inRange("created_at")).Find(&incidents).Error,
	} {
		if err != nil {
			return nil, false, err
		}
	}

	type event struct {
		at       time.Time
		animalID uint
		groupID  uint
		clippedChange
	}
	var events []event
	add := func(at time.Time, animalID, groupID uint, ch change, cut bool) {
		events = append(events, event{at, animalID, groupID, clippedChange{ch, cut}})
	}
	addNotes := func(notes []models.AnimalComment) {
		for _, r := range notes {
			n, cut := c.note(r, textLimit(r.AnimalID))
			add(r.CreatedAt, r.AnimalID, 0, change{Type: "note", By: n.By, Text: n.Text, Tags: n.Tags, Session: n.Session, URL: n.Photo}, cut)
		}
	}
	addNotes(notes)
	for _, i := range images {
		if i.AnimalID != nil {
			text, cut := clipped(i.Caption, textLimit(*i.AnimalID))
			add(i.CreatedAt, *i.AnimalID, 0, change{Type: "photo", By: person(i.User), Text: text, URL: c.link(i.ImageURL)}, cut)
		}
	}
	for _, v := range videos {
		text, cut := clipped(v.Caption, textLimit(v.AnimalID))
		add(v.CreatedAt, v.AnimalID, 0, change{Type: "video", By: person(v.User), Text: text, URL: c.link(v.VideoURL)}, cut)
	}
	for _, u := range updates {
		text, cut := clipped(u.Title+": "+u.Content, maxText)
		add(u.CreatedAt, 0, u.GroupID, change{Type: "group_update", By: person(u.User), Text: text, URL: c.link(u.ImageURL)}, cut)
	}
	for _, h := range renames {
		add(h.CreatedAt, h.AnimalID, 0, change{Type: "rename", Text: fmt.Sprintf("Renamed from %s to %s", h.OldName, h.NewName)}, false)
	}
	for _, a := range statuses {
		text := "Status is now " + a.Status
		if a.LastStatusChange.Sub(a.CreatedAt).Abs() < time.Minute {
			text = "Added to the portal as " + a.Status
		}
		add(*a.LastStatusChange, a.ID, a.GroupID, change{Type: "status_change", Text: text}, false)
	}
	for _, b := range incidents {
		text := "Bite quarantine started " + c.date(&b.StartDate)
		if b.IncidentDetails != "" {
			text += ": " + b.IncidentDetails
		}
		text, cut := clipped(text, textLimit(b.AnimalID))
		add(b.CreatedAt, b.AnimalID, 0, change{Type: "bite_incident", Text: text}, cut)
	}

	// Stable, so ties keep each query's order and pages don't overlap.
	newestFirst := func(a, b event) int {
		return cmp.Or(b.at.Compare(a.at), cmp.Compare(a.Type, b.Type))
	}
	slices.SortStableFunc(events, newestFirst)
	truncated = len(events) > offset+limit
	events = events[min(offset, len(events)):min(offset+limit, len(events))]
	addNotes(fullNotes)
	slices.SortStableFunc(events, newestFirst)

	var animalIDs []uint
	for _, e := range events {
		if e.animalID != 0 {
			animalIDs = append(animalIDs, e.animalID)
		}
	}
	var animals []models.Animal
	if len(animalIDs) > 0 {
		if err := c.db.Select("id, name, group_id").Where("id IN ?", animalIDs).Find(&animals).Error; err != nil {
			return nil, false, err
		}
	}
	byID := make(map[uint]models.Animal, len(animals))
	for _, a := range animals {
		byID[a.ID] = a
	}
	out := []clippedChange{}
	for _, e := range events {
		ch := e.clippedChange
		ch.At = c.moment(e.at)
		ch.Group = c.groupName(e.groupID)
		if a, ok := byID[e.animalID]; ok {
			ch.AnimalID, ch.Animal, ch.Group = a.ID, a.Name, c.groupName(a.GroupID)
		}
		out = append(out, ch)
	}
	return out, truncated, nil
}
