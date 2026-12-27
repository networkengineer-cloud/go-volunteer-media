package handlers

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/authz"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/middleware"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// NullableTime is a custom type that handles empty strings from JSON
// Empty strings are treated as nil, while valid timestamps are parsed normally
type NullableTime struct {
	Time  *time.Time
	Valid bool
}

// UnmarshalJSON implements custom unmarshaling for NullableTime
// It handles empty strings ("") by treating them as null values
// It also handles date-only strings (YYYY-MM-DD) from HTML date inputs
func (nt *NullableTime) UnmarshalJSON(data []byte) error {
	// Handle null explicitly
	if string(data) == "null" {
		nt.Time = nil
		nt.Valid = false
		return nil
	}

	// Handle empty string by treating it as null
	var s string
	if err := json.Unmarshal(data, &s); err != nil {
		return err
	}

	if s == "" {
		nt.Time = nil
		nt.Valid = false
		return nil
	}

	// Try parsing as full RFC3339 timestamp first
	var t time.Time
	if err := json.Unmarshal(data, &t); err != nil {
		// If that fails, try parsing as date-only (YYYY-MM-DD) from HTML date input
		if parsedDate, parseErr := time.Parse("2006-01-02", s); parseErr == nil {
			nt.Time = &parsedDate
			nt.Valid = true
			return nil
		}
		// If both fail, return the original error
		return err
	}

	nt.Time = &t
	nt.Valid = true
	return nil
}

// MarshalJSON implements custom marshaling for NullableTime
func (nt NullableTime) MarshalJSON() ([]byte, error) {
	if !nt.Valid || nt.Time == nil {
		return []byte("null"), nil
	}
	return json.Marshal(nt.Time)
}

// AnimalRequest represents the request structure for creating/updating animals
type AnimalRequest struct {
	Name                      string       `json:"name" binding:"required"`
	Species                   string       `json:"species"`
	Breed                     string       `json:"breed"`
	Age                       int          `json:"age"`
	EstimatedBirthDate        NullableTime `json:"estimated_birth_date,omitempty"` // Estimated date of birth for real-time age
	Description               string       `json:"description"`
	TrainerNotes              string       `json:"trainer_notes"`
	ImageURL                  string       `json:"image_url,omitempty"`
	Status                    string       `json:"status"`
	GroupID                   uint         `json:"group_id,omitempty"`
	ArrivalDate               NullableTime `json:"arrival_date,omitempty"` // Date animal entered shelter
	QuarantineStartDate       NullableTime `json:"quarantine_start_date,omitempty"`
	QuarantineEndDate         NullableTime `json:"quarantine_end_date,omitempty"`
	QuarantineApprovalStatus  *string      `json:"quarantine_approval_status,omitempty"`  // nil = not provided; "" | "requested" | "granted" when set
	QuarantineIncidentDetails *string      `json:"quarantine_incident_details,omitempty"` // nil = not provided; set when entering bite quarantine
	IsReturned                *bool        `json:"is_returned,omitempty"`                 // Pointer to distinguish null from false
}

// DuplicateNameInfo represents information about animals with duplicate names
type DuplicateNameInfo struct {
	Name          string          `json:"name"`
	Count         int             `json:"count"`
	Animals       []models.Animal `json:"animals"`
	HasDuplicates bool            `json:"has_duplicates"`
}

// isValidApprovalStatus returns true when s is nil (not provided) or one of the three allowed values.
func isValidApprovalStatus(s *string) bool {
	if s == nil {
		return true
	}
	return *s == "" || *s == "requested" || *s == "granted"
}

// resolveQuarantineEndDate returns the quarantine end date to store: an explicit
// override from reqEnd when provided (validated against start), otherwise the
// computed default (models.ComputeQuarantineEndDate). Used by CreateAnimal,
// UpdateAnimal, and UpdateAnimalAdmin so the resolution rule stays identical
// across all three write paths.
func resolveQuarantineEndDate(start *time.Time, reqEnd NullableTime) (*time.Time, error) {
	if reqEnd.Valid && reqEnd.Time != nil {
		if start == nil {
			return nil, fmt.Errorf("quarantine end date cannot be set without a quarantine start date")
		}
		if quarantineEndBeforeStart(*reqEnd.Time, *start) {
			return nil, fmt.Errorf("quarantine end date cannot be before start date")
		}
		return reqEnd.Time, nil
	}
	return models.ComputeQuarantineEndDate(start), nil
}

// resolveNewQuarantineDates determines the start and end dates to store when an
// animal enters bite_quarantine — via CreateAnimal, or a status transition into it
// in UpdateAnimal/UpdateAnimalAdmin. Start defaults to today, the shelter's current
// date (see shelterclock), when not provided in the request; end is resolved by resolveQuarantineEndDate (explicit override,
// validated against start, or the computed default). Used by all three write
// paths so the "entering quarantine" resolution rule stays identical everywhere.
func resolveNewQuarantineDates(today time.Time, req AnimalRequest) (start time.Time, end *time.Time, err error) {
	start = today
	if req.QuarantineStartDate.Valid && req.QuarantineStartDate.Time != nil {
		start = *req.QuarantineStartDate.Time
	}
	end, err = resolveQuarantineEndDate(&start, req.QuarantineEndDate)
	return start, end, err
}

// resolveQuarantineDateEdits determines the start/end date updates to apply when
// editing an animal that's already in bite_quarantine (both fields can change
// independently in one request). Returns the new start date (nil if the request
// didn't change it) and the new end date (nil if it should be left untouched):
// an explicit end date is honored (validated against the resolved start date);
// otherwise a start-date change recomputes the default, discarding any prior
// override; if neither is provided, the stored end date is left alone. Used by
// UpdateAnimal and UpdateAnimalAdmin so the in-place edit rule stays identical.
func resolveQuarantineDateEdits(currentStart *time.Time, req AnimalRequest) (newStart, newEnd *time.Time, err error) {
	resolvedStart := currentStart
	startChanged := req.QuarantineStartDate.Valid && req.QuarantineStartDate.Time != nil
	if startChanged {
		newStart = req.QuarantineStartDate.Time
		resolvedStart = req.QuarantineStartDate.Time
	}

	endExplicit := req.QuarantineEndDate.Valid && req.QuarantineEndDate.Time != nil
	if endExplicit || startChanged {
		newEnd, err = resolveQuarantineEndDate(resolvedStart, req.QuarantineEndDate)
		if err != nil {
			return nil, nil, err
		}
	}
	return newStart, newEnd, nil
}

// statusChangeUpdates returns the columns to set when an animal's status changes
// to newStatus, including the dates and quarantine fields that go with it.
// Entering quarantine starts it today, the shelter's date at now, with the default
// end date and no details left over from an earlier one. Used by UpdateAnimalAdmin and BulkUpdateAnimals.
func statusChangeUpdates(newStatus string, now, today time.Time) map[string]interface{} {
	updates := map[string]interface{}{"status": newStatus, "last_status_change": now}
	switch newStatus {
	case "available", "foster", "bite_quarantine", "under_vet_care", "under_behavior_mod":
		// Vet care and behavior mod have no date field of their own;
		// last_status_change is enough.
		updates["foster_start_date"] = nil
		updates["quarantine_start_date"] = nil
		updates["quarantine_end_date"] = nil
		updates["archived_date"] = nil
	case "archived":
		updates["archived_date"] = now
	default:
		return updates
	}
	// Approval and details only mean something during a quarantine.
	updates["quarantine_approval_status"] = ""
	updates["quarantine_approval_date"] = nil
	updates["quarantine_incident_details"] = ""

	switch newStatus {
	case "foster":
		updates["foster_start_date"] = now
	case "bite_quarantine":
		updates["quarantine_start_date"] = today
		updates["quarantine_end_date"] = models.ComputeQuarantineEndDate(&today)
	}
	return updates
}

// lockAnimals makes the next query lock the animals it reads until tx ends, so
// that edits at the same time can't undo each other or leave bite incidents that
// disagree with the animal's status. Notes and media can still be added.
func lockAnimals(tx *gorm.DB) *gorm.DB {
	return tx.Clauses(clause.Locking{Strength: "NO KEY UPDATE"})
}

// currentBQIncident selects the incident of an animal's current quarantine: its
// newest one, if still open. Bulk edits used to leave incidents open for good,
// so an older open one belongs to a quarantine that ended on an unknown date and
// must not be given this one's dates.
func currentBQIncident(db *gorm.DB, animalID uint) *gorm.DB {
	newest := db.Model(&models.AnimalBQIncident{}).Select("MAX(id)").Where("animal_id = ?", animalID)
	return db.Model(&models.AnimalBQIncident{}).Where("id = (?) AND end_date IS NULL", newest)
}

// resolveBQExitEndDate determines the end date to stamp on the AnimalBQIncident row
// being closed when an animal exits bite_quarantine. An explicit end date from the
// request — typically confirmed by staff via the exit-confirmation modal — is used
// verbatim, validated against the quarantine's start date only when a start date is
// actually on record. Unlike resolveQuarantineEndDate (used when entering quarantine,
// where a missing start date signals a genuine input error), a nil start date here
// doesn't block the exit: some animals reach bite_quarantine status without ever
// getting a QuarantineStartDate (e.g. CSV import), and refusing to let staff close
// out quarantine for those animals — permanently stuck, since there's no other path
// out — would be worse than accepting the confirmed date without a start-date check.
// If there's no explicit end date, the animal's stored/computed QuarantineEndDate is
// used, capped at today, the shelter's current date (see shelterclock): an early exit
// (before that date arrives) stamps the incident with today instead of a future date, while a late closure (after
// that date has already passed) stamps it with the originally-intended date rather
// than the day someone got around to closing it out. If there was no stored end
// date either, today is used. Used by UpdateAnimal, UpdateAnimalAdmin and
// BulkUpdateAnimals (which has no explicit end date) so the "closing" rule for a
// BQ incident stays identical across all write paths.
func resolveBQExitEndDate(explicitEnd NullableTime, storedEnd *time.Time, storedStart *time.Time, today time.Time) (*time.Time, error) {
	if explicitEnd.Valid && explicitEnd.Time != nil {
		if storedStart != nil && quarantineEndBeforeStart(*explicitEnd.Time, *storedStart) {
			return nil, fmt.Errorf("quarantine end date cannot be before start date")
		}
		return explicitEnd.Time, nil
	}
	if storedEnd != nil && !storedEnd.After(today) {
		return storedEnd, nil
	}
	return &today, nil
}

// quarantineEndBeforeStart compares end and start by calendar day, not by exact
// instant. Older rows can hold the moment a quarantine was entered as their start,
// while a date-only end date parses to UTC midnight — comparing exact instants
// would wrongly reject an end date on the same day. Each value's calendar day is read in its own
// location rather than forced to UTC, so a local time.Now() near a UTC day
// boundary isn't shifted onto the wrong day.
func quarantineEndBeforeStart(end, start time.Time) bool {
	ey, em, ed := end.Date()
	sy, sm, sd := start.Date()
	endDay := time.Date(ey, em, ed, 0, 0, 0, 0, time.UTC)
	startDay := time.Date(sy, sm, sd, 0, 0, 0, 0, time.UTC)
	return endDay.Before(startDay)
}

// CheckDuplicateNames checks if any animals in a group have duplicate names
func CheckDuplicateNames(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		groupID := c.Param("id")
		name := c.Query("name")

		// Check access
		if !callerCan(c, db, authz.ViewGroup, groupID) {
			c.JSON(http.StatusForbidden, gin.H{"error": "Access denied"})
			return
		}

		if name == "" {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Name parameter is required"})
			return
		}

		var animals []models.Animal
		// Case-insensitive search for animals with the same name in the group
		// Includes all statuses (available, foster, quarantine, archived) to properly detect duplicates
		query := db.Where("group_id = ? AND LOWER(name) = ?", groupID, strings.ToLower(name))
		if err := query.Find(&animals).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to check for duplicates"})
			return
		}

		result := DuplicateNameInfo{
			Name:          name,
			Count:         len(animals),
			Animals:       animals,
			HasDuplicates: len(animals) > 1,
		}

		c.JSON(http.StatusOK, result)
	}
}
