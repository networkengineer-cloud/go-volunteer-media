package handlers

import (
	"cmp"
	"errors"
	"math"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/authz"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/middleware"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/shelterclock"
	"gorm.io/gorm"
)

const (
	isoDate = "2006-01-02"
	// An animal had a rough week with this many sessions rated Fair or Poor
	// in the last roughWeekDays days, today included.
	roughWeekSessions = 2
	roughWeekDays     = 7
	// An animal without a session in this many days, today included, stands out.
	noSessionDays = 14
	longestStays  = 5
)

// numbersStatuses are the statuses the numbers cover, in the order they are
// shown. Archived is left out on purpose: it can mean that an animal died, so
// the numbers never count or name one, nor its sessions, and have nothing that
// tells how many animals left.
var numbersStatuses = []string{"available", "under_behavior_mod", "under_vet_care", "bite_quarantine", "foster"}

type animalNumbers struct {
	AsOf     string         `json:"as_of"` // Today at the shelter
	Animals  animalCounts   `json:"animals"`
	Sessions sessionNumbers `json:"sessions"`
	// Only for people who chose to see it in their settings (ShowLengthOfStay).
	LengthOfStay *lengthOfStay `json:"length_of_stay,omitempty"`
}

type animalCounts struct {
	Total            int                 `json:"total"`
	ByStatus         []statusCount       `json:"by_status"`
	InQuarantine     []quarantinedAnimal `json:"in_quarantine"`
	ArrivedThisMonth int                 `json:"arrived_this_month"`
}

type statusCount struct {
	Status string `json:"status"`
	Count  int    `json:"count"`
}

type quarantinedAnimal struct {
	ID             uint    `json:"id"`
	Name           string  `json:"name"`
	EndDate        *string `json:"quarantine_end_date"`
	ApprovalStatus string  `json:"quarantine_approval_status"`
}

type sessionNumbers struct {
	ThisMonth  int           `json:"this_month"` // Also the ones without a rating
	ByWeek     []weekCount   `json:"by_week"`
	ByRating   []ratingCount `json:"by_rating"`
	RoughWeek  []roughWeek   `json:"rough_week"`
	LastLogged []lastSession `json:"last_logged"`
}

// weekCount counts only the days of the week that are in this month.
type weekCount struct {
	Start string `json:"start"` // A Sunday, which can be in the month before
	Count int    `json:"count"`
}

type ratingCount struct {
	Rating int `json:"rating"`
	Count  int `json:"count"`
}

type roughWeek struct {
	ID         uint   `json:"id"`
	Name       string `json:"name"`
	Status     string `json:"status"`
	FairOrPoor int    `json:"fair_or_poor"`
	Rated      int    `json:"rated"`
}

type lastSession struct {
	ID   uint    `json:"id"`
	Name string  `json:"name"`
	Date *string `json:"date"`
	// None in the last noSessionDays days, or none since the animal arrived.
	NoneLately bool `json:"none_lately"`
}

type lengthOfStay struct {
	AverageDays *int   `json:"average_days"` // Null when no arrival date is known
	Longest     []stay `json:"longest"`
}

type stay struct {
	ID   uint   `json:"id"`
	Name string `json:"name"`
	Days int    `json:"days"`
}

// GetAnimalNumbers returns counts about a group's animals that aren't archived,
// and about their sessions, for anyone who can see the group.
func GetAnimalNumbers(db *gorm.DB) gin.HandlerFunc {
	return animalNumbersAt(db, time.Now)
}

// animalNumbersAt is GetAnimalNumbers with a clock, for the tests.
func animalNumbersAt(db *gorm.DB, now func() time.Time) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		groupID := c.Param("id")

		if !callerCan(c, db, authz.ViewGroup, groupID) {
			c.JSON(http.StatusForbidden, gin.H{"error": "Access denied"})
			return
		}
		userID, ok := middleware.GetUserID(c)
		if !ok {
			respondInternalError(c, "User context not found")
			return
		}

		var viewer models.User
		var animals []models.Animal
		var sessions []loggedSession
		err := errors.Join(
			db.Select("id", "show_length_of_stay").First(&viewer, userID).Error,
			GroupAnimalsQuery(db, groupID, strings.Join(numbersStatuses, ","), "").
				Select("id", "name", "status", "arrival_date", "quarantine_start_date", "quarantine_end_date", "quarantine_approval_status").
				Order("LOWER(name), id").Find(&animals).Error,
		)
		if err == nil {
			sessions, err = loggedSessions(db, animals)
		}
		if err != nil {
			middleware.GetLogger(c).Error("Failed to fetch the numbers of a group's animals", err)
			respondInternalError(c, "Failed to fetch numbers")
			return
		}

		loc := shelterclock.Location(db)
		today := shelterclock.DateOf(now(), loc)
		numbers := animalNumbers{
			AsOf:     today.Format(isoDate),
			Animals:  countAnimals(animals, today, loc),
			Sessions: countSessions(animals, sessions, today, loc),
		}
		if viewer.ShowLengthOfStay {
			numbers.LengthOfStay = staysOf(animals, today, loc)
		}
		c.JSON(http.StatusOK, numbers)
	}
}

type loggedSession struct {
	AnimalID    uint
	CreatedAt   time.Time
	SessionDate string
	Rating      int // 0 if it has none
}

// day is the calendar day the session was on. An old one without a date counts
// on the day it was written, which is also what the notes show.
func (s loggedSession) day(loc *time.Location) string {
	if s.SessionDate != "" {
		return s.SessionDate
	}
	return shelterclock.DateOf(s.CreatedAt, loc).Format(isoDate)
}

func loggedSessions(db *gorm.DB, animals []models.Animal) ([]loggedSession, error) {
	if len(animals) == 0 {
		return nil, nil
	}
	ids := make([]uint, len(animals))
	for i, a := range animals {
		ids[i] = a.ID
	}
	var sessions []loggedSession
	err := db.Model(&models.AnimalComment{}).
		Select(`animal_id, created_at,
			COALESCE(metadata->>'session_date', '') AS session_date,
			COALESCE((metadata->>'session_rating')::int, 0) AS rating`).
		Where("animal_id IN ?", ids).
		Where(isSessionSQL).
		Scan(&sessions).Error
	return sessions, err
}

func firstOfMonth(today time.Time) time.Time {
	return today.AddDate(0, 0, 1-today.Day())
}

func countAnimals(animals []models.Animal, today time.Time, loc *time.Location) animalCounts {
	counts := animalCounts{Total: len(animals), InQuarantine: []quarantinedAnimal{}}
	byStatus := map[string]int{}
	for _, a := range animals {
		byStatus[a.Status]++
		if a.Status == "bite_quarantine" {
			counts.InQuarantine = append(counts.InQuarantine, quarantinedAnimal{
				ID: a.ID, Name: a.Name, EndDate: quarantineEnd(a), ApprovalStatus: a.QuarantineApprovalStatus,
			})
		}
		if a.ArrivalDate != nil {
			if arrived := shelterclock.StoredDate(*a.ArrivalDate, loc); !arrived.Before(firstOfMonth(today)) && !arrived.After(today) {
				counts.ArrivedThisMonth++
			}
		}
	}
	for _, status := range numbersStatuses {
		counts.ByStatus = append(counts.ByStatus, statusCount{Status: status, Count: byStatus[status]})
	}
	return counts
}

// quarantineEnd is the UTC date, as on the animal's card and everywhere else in
// the app. Some older quarantines have a time of day, and at the shelter that
// can be the evening before, which would end them a day early.
func quarantineEnd(a models.Animal) *string {
	end := a.QuarantineEndDate
	if end == nil {
		end = models.ComputeQuarantineEndDate(a.QuarantineStartDate)
	}
	if end == nil {
		return nil
	}
	date := end.UTC().Format(isoDate)
	return &date
}

// countSessions compares days as text (YYYY-MM-DD), as that is how a session's
// date is stored.
func countSessions(animals []models.Animal, sessions []loggedSession, today time.Time, loc *time.Location) sessionNumbers {
	day := func(t time.Time) string { return t.Format(isoDate) }
	month, until := day(firstOfMonth(today)), day(today)
	roughFrom, latelyFrom := day(today.AddDate(0, 0, 1-roughWeekDays)), day(today.AddDate(0, 0, 1-noSessionDays))

	numbers := sessionNumbers{RoughWeek: []roughWeek{}, LastLogged: []lastSession{}}
	for start := shelterclock.WeekStart(firstOfMonth(today)); !start.After(today); start = start.AddDate(0, 0, 7) {
		numbers.ByWeek = append(numbers.ByWeek, weekCount{Start: day(start)})
	}

	byRating := map[int]int{}
	last := map[uint]string{}
	rated, fairOrPoor := map[uint]int{}, map[uint]int{}
	for _, s := range sessions {
		on := s.day(loc)
		if on > until {
			continue // A mistyped date: it can't have been yet.
		}
		last[s.AnimalID] = max(last[s.AnimalID], on)
		if on >= month {
			numbers.ThisMonth++
			for i := len(numbers.ByWeek) - 1; i >= 0; i-- {
				if on >= numbers.ByWeek[i].Start {
					numbers.ByWeek[i].Count++
					break
				}
			}
			byRating[s.Rating]++
		}
		if on >= roughFrom && s.Rating > 0 {
			rated[s.AnimalID]++
			if s.Rating <= 2 {
				fairOrPoor[s.AnimalID]++
			}
		}
	}
	for rating := 5; rating >= 1; rating-- {
		numbers.ByRating = append(numbers.ByRating, ratingCount{Rating: rating, Count: byRating[rating]})
	}

	for _, a := range animals {
		if fairOrPoor[a.ID] >= roughWeekSessions {
			numbers.RoughWeek = append(numbers.RoughWeek, roughWeek{
				ID: a.ID, Name: a.Name, Status: a.Status, FairOrPoor: fairOrPoor[a.ID], Rated: rated[a.ID],
			})
		}
		entry := lastSession{ID: a.ID, Name: a.Name, NoneLately: true}
		if on, ok := last[a.ID]; ok {
			entry.Date = &on
			sinceArrival := a.ArrivalDate == nil || on >= day(shelterclock.StoredDate(*a.ArrivalDate, loc))
			entry.NoneLately = on < latelyFrom || !sinceArrival
		}
		numbers.LastLogged = append(numbers.LastLogged, entry)
	}
	// The animals are in order of name, which stays for the ones that are equal.
	slices.SortStableFunc(numbers.RoughWeek, func(a, b roughWeek) int {
		return cmp.Or(cmp.Compare(b.FairOrPoor, a.FairOrPoor), cmp.Compare(a.Rated, b.Rated))
	})
	// The longest ago first, and before those the ones without any.
	slices.SortStableFunc(numbers.LastLogged, func(a, b lastSession) int {
		return cmp.Compare(last[a.ID], last[b.ID])
	})
	return numbers
}

func staysOf(animals []models.Animal, today time.Time, loc *time.Location) *lengthOfStay {
	stays := []stay{}
	total := 0
	for _, a := range animals {
		if a.ArrivalDate == nil {
			continue
		}
		days := int(today.Sub(shelterclock.StoredDate(*a.ArrivalDate, loc)).Hours() / 24)
		if days < 0 {
			continue // Still to arrive.
		}
		stays = append(stays, stay{ID: a.ID, Name: a.Name, Days: days})
		total += days
	}
	result := lengthOfStay{}
	if len(stays) > 0 {
		average := int(math.Round(float64(total) / float64(len(stays))))
		result.AverageDays = &average
	}
	slices.SortStableFunc(stays, func(a, b stay) int { return cmp.Compare(b.Days, a.Days) })
	result.Longest = stays[:min(len(stays), longestStays)]
	return &result
}
