package models

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
)

// The day counts below are in UTC days, so these tests subtract days in UTC: in
// local time, a clock change in between can make it a day more or less.
func TestAnimal_LengthOfStay(t *testing.T) {
	tests := []struct {
		name        string
		arrivalDate *time.Time
		expected    int
	}{
		{
			name:        "no arrival date",
			arrivalDate: nil,
			expected:    0,
		},
		{
			name: "arrived today",
			arrivalDate: func() *time.Time {
				now := time.Now().UTC()
				return &now
			}(),
			expected: 0,
		},
		{
			name: "arrived 1 day ago",
			arrivalDate: func() *time.Time {
				yesterday := time.Now().UTC().AddDate(0, 0, -1)
				return &yesterday
			}(),
			expected: 1,
		},
		{
			name: "arrived 7 days ago",
			arrivalDate: func() *time.Time {
				weekAgo := time.Now().UTC().AddDate(0, 0, -7)
				return &weekAgo
			}(),
			expected: 7,
		},
		{
			name: "arrived 30 days ago",
			arrivalDate: func() *time.Time {
				monthAgo := time.Now().UTC().AddDate(0, 0, -30)
				return &monthAgo
			}(),
			expected: 30,
		},
		{
			name: "arrived 365 days ago",
			arrivalDate: func() *time.Time {
				yearAgo := time.Now().UTC().AddDate(0, 0, -365)
				return &yearAgo
			}(),
			expected: 365,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			animal := &Animal{
				ArrivalDate: tt.arrivalDate,
			}
			result := animal.LengthOfStay()
			if result != tt.expected {
				t.Errorf("LengthOfStay() = %d, expected %d", result, tt.expected)
			}
		})
	}
}

func TestAnimal_CurrentStatusDuration(t *testing.T) {
	tests := []struct {
		name             string
		lastStatusChange *time.Time
		expected         int
	}{
		{
			name:             "no status change",
			lastStatusChange: nil,
			expected:         0,
		},
		{
			name: "status changed today",
			lastStatusChange: func() *time.Time {
				now := time.Now().UTC()
				return &now
			}(),
			expected: 0,
		},
		{
			name: "status changed 1 day ago",
			lastStatusChange: func() *time.Time {
				yesterday := time.Now().UTC().AddDate(0, 0, -1)
				return &yesterday
			}(),
			expected: 1,
		},
		{
			name: "status changed 10 days ago",
			lastStatusChange: func() *time.Time {
				tenDaysAgo := time.Now().UTC().AddDate(0, 0, -10)
				return &tenDaysAgo
			}(),
			expected: 10,
		},
		{
			name: "status changed 45 days ago",
			lastStatusChange: func() *time.Time {
				ago := time.Now().UTC().AddDate(0, 0, -45)
				return &ago
			}(),
			expected: 45,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			animal := &Animal{
				LastStatusChange: tt.lastStatusChange,
			}
			result := animal.CurrentStatusDuration()
			if result != tt.expected {
				t.Errorf("CurrentStatusDuration() = %d, expected %d", result, tt.expected)
			}
		})
	}
}

func TestComputeQuarantineEndDate(t *testing.T) {
	tests := []struct {
		name                string
		quarantineStartDate *time.Time
		checkResult         func(*testing.T, *time.Time)
	}{
		{
			name:                "no quarantine start date",
			quarantineStartDate: nil,
			checkResult: func(t *testing.T, result *time.Time) {
				if result != nil {
					t.Error("Expected nil for no quarantine start date")
				}
			},
		},
		{
			name: "quarantine ends on a weekday",
			quarantineStartDate: func() *time.Time {
				// Set to a Monday so 10 days later is a Thursday
				date := time.Date(2025, 11, 3, 0, 0, 0, 0, time.UTC) // Monday
				return &date
			}(),
			checkResult: func(t *testing.T, result *time.Time) {
				if result == nil {
					t.Fatal("Expected non-nil result")
				}
				// Should be Thursday, 10 days later
				expected := time.Date(2025, 11, 13, 0, 0, 0, 0, time.UTC)
				if !result.Equal(expected) {
					t.Errorf("Expected %v, got %v", expected, result)
				}
				if result.Weekday() == time.Saturday || result.Weekday() == time.Sunday {
					t.Error("End date should not be on a weekend")
				}
			},
		},
		{
			name: "quarantine would end on Saturday - adjust to Monday",
			quarantineStartDate: func() *time.Time {
				// Set to a Wednesday so 10 days later is a Saturday
				date := time.Date(2025, 11, 5, 0, 0, 0, 0, time.UTC) // Wednesday
				return &date
			}(),
			checkResult: func(t *testing.T, result *time.Time) {
				if result == nil {
					t.Fatal("Expected non-nil result")
				}
				// 10 days from Wednesday would be Saturday, should adjust to Monday
				// Nov 5 (Wed) + 10 days = Nov 15 (Sat) → Nov 17 (Mon)
				if result.Weekday() == time.Saturday || result.Weekday() == time.Sunday {
					t.Error("End date should not be on a weekend")
				}
				if result.Weekday() != time.Monday {
					t.Errorf("Expected Monday when 10 days ends on Saturday, got %v", result.Weekday())
				}
			},
		},
		{
			name: "quarantine would end on Sunday - adjust to Monday",
			quarantineStartDate: func() *time.Time {
				// Set to a Thursday so 10 days later is a Sunday
				date := time.Date(2025, 11, 6, 0, 0, 0, 0, time.UTC) // Thursday
				return &date
			}(),
			checkResult: func(t *testing.T, result *time.Time) {
				if result == nil {
					t.Fatal("Expected non-nil result")
				}
				// 10 days from Thursday would be Sunday, should adjust to Monday
				if result.Weekday() == time.Saturday || result.Weekday() == time.Sunday {
					t.Error("End date should not be on a weekend")
				}
				if result.Weekday() != time.Monday {
					t.Errorf("Expected Monday when 10 days ends on Sunday, got %v", result.Weekday())
				}
			},
		},
		{
			name: "quarantine start date in the past",
			quarantineStartDate: func() *time.Time {
				// 20 days ago
				date := time.Now().AddDate(0, 0, -20)
				return &date
			}(),
			checkResult: func(t *testing.T, result *time.Time) {
				if result == nil {
					t.Fatal("Expected non-nil result")
				}
				// Should be 10 days after start date (possibly already past).
				if result.Weekday() == time.Saturday || result.Weekday() == time.Sunday {
					t.Error("End date should not be on a weekend")
				}
			},
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			result := ComputeQuarantineEndDate(tt.quarantineStartDate)
			tt.checkResult(t, result)
		})
	}
}

func TestAnimal_ageAt(t *testing.T) {
	date := func(year int, month time.Month, day int) *time.Time {
		d := time.Date(year, month, day, 0, 0, 0, 0, time.UTC)
		return &d
	}
	midMonth := date(2026, time.June, 15)

	tests := []struct {
		name           string
		now            *time.Time
		birthDate      *time.Time
		ageFallback    int
		expectedYears  int
		expectedMonths int
	}{
		{name: "nil birth date falls back to Age field", now: midMonth, ageFallback: 5, expectedYears: 5},
		{name: "exactly 2 years ago", now: midMonth, birthDate: date(2024, time.June, 15), expectedYears: 2},
		{name: "1 year 6 months ago", now: midMonth, birthDate: date(2024, time.December, 15), expectedYears: 1, expectedMonths: 6},
		{name: "3 months ago", now: midMonth, birthDate: date(2026, time.March, 15), expectedMonths: 3},
		{name: "a day short of 3 months", now: midMonth, birthDate: date(2026, time.March, 16), expectedMonths: 2},
		{name: "born today", now: midMonth, birthDate: midMonth},
		{name: "future date returns 0,0", now: midMonth, birthDate: date(2027, time.June, 15)},

		// Around the end of a month, where the two months differ in length.
		{name: "Dec 31, born on the 30th", now: date(2026, time.December, 31), birthDate: date(2026, time.September, 30), expectedMonths: 3},
		{name: "Dec 31, born on the 1st", now: date(2026, time.December, 31), birthDate: date(2026, time.October, 1), expectedMonths: 2},
		{name: "born on the 31st, last day of a 30-day month", now: date(2026, time.April, 30), birthDate: date(2026, time.January, 31), expectedMonths: 2},
		{name: "born on the 31st, the day after a 30-day month", now: date(2026, time.May, 1), birthDate: date(2026, time.January, 31), expectedMonths: 3},
		{name: "born on the 31st, last day of February", now: date(2026, time.February, 28), birthDate: date(2026, time.January, 31)},
		{name: "day before the first birthday", now: date(2026, time.December, 30), birthDate: date(2025, time.December, 31), expectedMonths: 11},
		{name: "a day old across New Year", now: date(2027, time.January, 1), birthDate: date(2026, time.December, 31)},
		{name: "born on Feb 29, Feb 28 of a common year", now: date(2026, time.February, 28), birthDate: date(2024, time.February, 29), expectedYears: 1, expectedMonths: 11},
		{name: "born on Feb 29, Mar 1 of a common year", now: date(2026, time.March, 1), birthDate: date(2024, time.February, 29), expectedYears: 2},
		{name: "born on Feb 29, next leap day", now: date(2028, time.February, 29), birthDate: date(2024, time.February, 29), expectedYears: 4},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			animal := &Animal{
				Age:                tt.ageFallback,
				EstimatedBirthDate: tt.birthDate,
			}
			years, months := animal.ageAt(*tt.now)
			if years != tt.expectedYears {
				t.Errorf("ageAt() years = %d, expected %d", years, tt.expectedYears)
			}
			if months != tt.expectedMonths {
				t.Errorf("ageAt() months = %d, expected %d", months, tt.expectedMonths)
			}
		})
	}
}

// AgeDisplay goes by today's date. The extra 15 days keep the birth date clear of
// month ends, where AddDate can land in the next month; TestAnimal_ageAt has those.
func TestAnimal_AgeDisplay(t *testing.T) {
	bd := time.Now().AddDate(-2, 0, -15)
	animal := &Animal{EstimatedBirthDate: &bd}
	if years, months := animal.AgeDisplay(); years != 2 || months != 0 {
		t.Errorf("AgeDisplay() = %d, %d, expected 2, 0", years, months)
	}
}

func TestAnimal_AgeYearsFromBirthDate(t *testing.T) {
	bd := time.Now().AddDate(-3, -7, 0)
	animal := &Animal{EstimatedBirthDate: &bd}
	if got := animal.AgeYearsFromBirthDate(); got != 3 {
		t.Errorf("AgeYearsFromBirthDate() = %d, expected 3", got)
	}

	// Fallback when no birth date
	animal2 := &Animal{Age: 8}
	if got := animal2.AgeYearsFromBirthDate(); got != 8 {
		t.Errorf("AgeYearsFromBirthDate() fallback = %d, expected 8", got)
	}
}

func TestAnimal_MethodsWithRealData(t *testing.T) {
	// Test with a realistic animal scenario
	t.Run("realistic shelter animal", func(t *testing.T) {
		arrivalDate := time.Now().UTC().AddDate(0, 0, -15)    // Arrived 15 days ago
		statusChange := time.Now().UTC().AddDate(0, 0, -5)    // Status changed 5 days ago
		quarantineStart := time.Now().UTC().AddDate(0, 0, -7) // Quarantine started 7 days ago

		animal := &Animal{
			Name:                "Buddy",
			Species:             "Dog",
			Status:              "bite_quarantine",
			ArrivalDate:         &arrivalDate,
			LastStatusChange:    &statusChange,
			QuarantineStartDate: &quarantineStart,
		}

		lengthOfStay := animal.LengthOfStay()
		if lengthOfStay != 15 {
			t.Errorf("Expected length of stay to be 15 days, got %d", lengthOfStay)
		}

		statusDuration := animal.CurrentStatusDuration()
		if statusDuration != 5 {
			t.Errorf("Expected status duration to be 5 days, got %d", statusDuration)
		}

		endDate := ComputeQuarantineEndDate(animal.QuarantineStartDate)
		if endDate == nil {
			t.Fatal("Expected quarantine end date to be set")
		}
		if endDate.Weekday() == time.Saturday || endDate.Weekday() == time.Sunday {
			t.Error("Quarantine end date should not be on a weekend")
		}
	})
}

func TestAnimal_QuarantineIncidentDetails_JSONTag(t *testing.T) {
	a := Animal{QuarantineIncidentDetails: "bit a volunteer on the hand"}
	b, err := json.Marshal(a)
	if err != nil {
		t.Fatalf("marshal failed: %v", err)
	}
	if !strings.Contains(string(b), `"quarantine_incident_details":"bit a volunteer on the hand"`) {
		t.Errorf("expected quarantine_incident_details in JSON, got %s", string(b))
	}
}

func TestUser_PublicID(t *testing.T) {
	db, err := gorm.Open(sqlite.Open("file:"+t.Name()+"?mode=memory&cache=shared"), &gorm.Config{})
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	if err := db.AutoMigrate(&User{}); err != nil {
		t.Fatalf("migrate: %v", err)
	}

	preset := uuid.New()
	nilUUID := uuid.Nil
	users := []User{
		{Username: "a", Email: "a@example.com"},
		{Username: "b", Email: "b@example.com", PublicID: &nilUUID},
		{Username: "c", Email: "c@example.com", PublicID: &preset},
	}
	if err := db.Create(&users).Error; err != nil {
		t.Fatalf("create: %v", err)
	}

	seen := map[uuid.UUID]bool{}
	for _, u := range users {
		var stored User
		if err := db.First(&stored, u.ID).Error; err != nil {
			t.Fatalf("reload: %v", err)
		}
		if stored.PublicID == nil || *stored.PublicID == uuid.Nil {
			t.Fatalf("user %s has no public id", u.Username)
		}
		if *stored.PublicID != *u.PublicID {
			t.Errorf("user %s: stored %s, in memory %s", u.Username, stored.PublicID, u.PublicID)
		}
		seen[*stored.PublicID] = true
	}
	if len(seen) != len(users) {
		t.Errorf("public ids are not unique: %v", seen)
	}
	if *users[2].PublicID != preset {
		t.Errorf("a preset public id was replaced: got %s, want %s", users[2].PublicID, preset)
	}

	// It never changes afterwards, even when a stale or partial user is saved.
	changed := users[2]
	other := uuid.New()
	changed.PublicID = &other
	changed.FirstName = "New"
	if err := db.Save(&changed).Error; err != nil {
		t.Fatalf("save: %v", err)
	}
	var stored User
	if err := db.First(&stored, changed.ID).Error; err != nil {
		t.Fatalf("reload: %v", err)
	}
	if stored.FirstName != "New" || *stored.PublicID != preset {
		t.Errorf("after save: first name %q, public id %s (want %s)", stored.FirstName, stored.PublicID, preset)
	}
}
