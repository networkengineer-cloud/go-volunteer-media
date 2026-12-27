package handlers

import (
	"cmp"
	"slices"
	"strings"
	"time"

	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/shelterclock"
	"gorm.io/gorm"
)

// Queries and formatting shared by the REST handlers and the MCP tools
// (internal/mcpserver), so both answer the same question the same way. None of
// them check access: the caller does that first, through internal/authz.
// ScheduleRoster, in schedule.go, belongs here too.

// RosterSlot is one date and hour of a schedule with the people on it.
type RosterSlot = scheduleOverviewSlot

// Values of a RosterSlot member's Status.
const (
	RosterNeedsCoverage = "needs_coverage"
	RosterCovering      = "covering"
)

// activeAnimalStatuses are the statuses shown when no status filter is given.
var activeAnimalStatuses = []string{"available", "bite_quarantine", "under_vet_care", "under_behavior_mod"}

// GroupAnimalsQuery scopes a query to a group's animals. status is empty for
// the active statuses, "all", or a comma-separated list. name matches any part
// of the name, ignoring case.
func GroupAnimalsQuery(db *gorm.DB, groupID any, status, name string) *gorm.DB {
	query := db.Where("group_id = ?", groupID)
	if status == "" {
		query = query.Where("status IN ?", activeAnimalStatuses)
	} else if status != "all" {
		query = query.Where("status IN ?", strings.Split(status, ","))
	}
	if name != "" {
		// Escape SQL wildcards to prevent unintended pattern matching
		query = query.Where("LOWER(name) LIKE ?", "%"+escapeSQLWildcards(strings.ToLower(name))+"%")
	}
	return query
}

// AnimalProfileQuery preloads what an animal's profile shows.
func AnimalProfileQuery(db *gorm.DB) *gorm.DB {
	return db.Preload("Tags").Preload("NameHistory").Preload("Scripts")
}

// BQHistory returns an animal's bite incidents, which must all be loaded, in the
// order they were recorded, and the ID of the ongoing one (0 if none). The rest
// are over; one without an end date ended on an unknown date.
//
// Bulk edits used to leave incidents open, so an open one is only ongoing when
// it is the newest and the animal is in quarantine. The next release then gave
// every open incident the same end date, so one that a later incident shares, and
// that is after the later one started, is wrong and is left out. Differing end
// dates are right even if the incidents overlap.
func BQHistory(a models.Animal, loc *time.Location) (history []models.AnimalBQIncident, ongoing uint) {
	history = slices.Clone(a.BQIncidents)
	slices.SortFunc(history, func(x, y models.AnimalBQIncident) int { return cmp.Compare(x.ID, y.ID) })
	for i := range history {
		b := &history[i]
		if b.EndDate == nil {
			if i == len(history)-1 && a.Status == "bite_quarantine" {
				ongoing = b.ID
			}
			continue
		}
		start, end := shelterclock.StoredDate(b.StartDate, loc), shelterclock.StoredDate(*b.EndDate, loc)
		for _, later := range history[i+1:] {
			if later.EndDate == nil || !later.EndDate.Equal(*b.EndDate) {
				continue
			}
			// One recorded later but dated earlier says nothing about this one.
			if next := shelterclock.StoredDate(later.StartDate, loc); !next.Before(start) && end.After(next) {
				b.EndDate = nil
				break
			}
		}
	}
	return history, ongoing
}

// AnimalImagesQuery selects images with their uploader but without the image
// data itself.
func AnimalImagesQuery(db *gorm.DB) *gorm.DB {
	return db.Preload("User").
		Select("id, created_at, updated_at, animal_id, user_id, image_url, caption, is_profile_picture, width, height, file_size")
}

// DisplayName is a volunteer's name as shown to other volunteers: first and
// last name, or the username if neither is set.
func DisplayName(u models.User) string { return displayName(u) }

// SlotLabel renders a shift slot's time, e.g. "10:00 AM", or a range for the
// day's longer last slot.
func SlotLabel(dayOfWeek, hour int) string { return formatSlotRangeLabel(dayOfWeek, hour) }

// HoursLabel renders a run of consecutive slots as a range, e.g. "8:00–11:00 AM".
func HoursLabel(dayOfWeek, firstHour, lastHour int) string {
	return formatHourRangeLabel(dayOfWeek, firstHour, lastHour)
}

// SlotMinutes is how long the slot starting at hour lasts.
func SlotMinutes(dayOfWeek, hour int) int { return slotDurationMinutes(dayOfWeek, hour) }
