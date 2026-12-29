package handlers

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/shelterclock"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// The numbers of a group's animals. They need Postgres for the JSONB fields of
// a session. It is Sunday Dec 27, noon at the shelter, unless a test says otherwise.
type numbersFixture struct {
	t     *testing.T
	tx    *gorm.DB
	group models.Group
	user  models.User // A member
	now   time.Time
}

func newNumbersFixture(t *testing.T) *numbersFixture {
	t.Helper()
	tx := openSearchTestPostgres(t).Begin()
	t.Cleanup(func() { tx.Rollback() })
	f := &numbersFixture{t: t, tx: tx, now: time.Date(2026, 12, 27, 18, 0, 0, 0, time.UTC)}
	require.NoError(t, tx.Where("key = ?", shelterclock.SettingKey).Delete(&models.SiteSetting{}).Error)
	require.NoError(t, tx.Create(&models.SiteSetting{Key: shelterclock.SettingKey, Value: "America/Chicago"}).Error)
	f.group = models.Group{Name: fmt.Sprintf("NumbersTest-%d", time.Now().UnixNano())}
	require.NoError(t, tx.Create(&f.group).Error)
	f.user = f.person("member")
	require.NoError(t, tx.Create(&models.UserGroup{UserID: f.user.ID, GroupID: f.group.ID}).Error)
	return f
}

func (f *numbersFixture) person(name string) models.User {
	f.t.Helper()
	unique := fmt.Sprintf("numbers-%s-%d", name, time.Now().UnixNano())
	user := models.User{Username: unique, Email: unique + "@example.com", Password: "x"}
	require.NoError(f.t, f.tx.Create(&user).Error)
	return user
}

func (f *numbersFixture) animal(name, status string, change ...func(*models.Animal)) models.Animal {
	f.t.Helper()
	animal := models.Animal{GroupID: f.group.ID, Name: name, Status: status}
	for _, c := range change {
		c(&animal)
	}
	require.NoError(f.t, f.tx.Create(&animal).Error)
	return animal
}

func arrived(date string) func(*models.Animal) {
	return func(a *models.Animal) { a.ArrivalDate = datePtr(date) }
}

func datePtr(date string) *time.Time {
	t, err := time.Parse(time.DateOnly, date)
	if err != nil {
		panic(err)
	}
	return &t
}

// session logs one on a date. A rating of 0 is none.
func (f *numbersFixture) session(animal models.Animal, date string, rating int) models.AnimalComment {
	f.t.Helper()
	return f.note(animal, &models.SessionMetadata{SessionDate: date, SessionRating: rating, SessionGoal: "Walk"})
}

func (f *numbersFixture) note(animal models.Animal, metadata *models.SessionMetadata) models.AnimalComment {
	f.t.Helper()
	note := models.AnimalComment{AnimalID: animal.ID, UserID: f.user.ID, Content: "x", Metadata: metadata}
	require.NoError(f.t, f.tx.Create(&note).Error)
	return note
}

func (f *numbersFixture) request(userID uint, isAdmin bool) *httptest.ResponseRecorder {
	gin.SetMode(gin.TestMode)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Set("user_id", userID)
	c.Set("is_admin", isAdmin)
	c.Params = gin.Params{{Key: "id", Value: itoa(f.group.ID)}}
	c.Request = httptest.NewRequest(http.MethodGet, "/test", nil)
	animalNumbersAt(f.tx, func() time.Time { return f.now })(c)
	return w
}

func (f *numbersFixture) numbers() (animalNumbers, string) {
	f.t.Helper()
	w := f.request(f.user.ID, false)
	require.Equal(f.t, http.StatusOK, w.Code, w.Body.String())
	var numbers animalNumbers
	require.NoError(f.t, json.Unmarshal(w.Body.Bytes(), &numbers))
	return numbers, w.Body.String()
}

func weekCounts(n animalNumbers) map[string]int {
	counts := map[string]int{}
	for _, week := range n.Sessions.ByWeek {
		counts[week.Start] = week.Count
	}
	return counts
}

func ratingCounts(n animalNumbers) map[int]int {
	counts := map[int]int{}
	for _, rating := range n.Sessions.ByRating {
		counts[rating.Rating] = rating.Count
	}
	return counts
}

func TestAnimalNumbers_Access(t *testing.T) {
	f := newNumbersFixture(t)
	f.animal("Juniper", "available")
	outsider := f.person("outsider")

	w := f.request(outsider.ID, false)
	assert.Equal(t, http.StatusForbidden, w.Code)
	assert.NotContains(t, w.Body.String(), "Juniper")

	assert.Equal(t, http.StatusOK, f.request(f.user.ID, false).Code)
	admin := f.person("admin")
	require.NoError(t, f.tx.Model(&admin).Update("is_admin", true).Error)
	assert.Equal(t, http.StatusOK, f.request(admin.ID, true).Code, "a site admin sees every group")
}

func TestAnimalNumbers_RightNow(t *testing.T) {
	f := newNumbersFixture(t)
	f.animal("Juniper", "available", arrived("2026-12-01"))
	f.animal("Tater", "available", arrived("2026-11-30"))
	f.animal("Pepper", "under_behavior_mod", arrived("2026-12-27"))
	f.animal("Olive", "under_vet_care")
	f.animal("Mochi", "foster", arrived("2026-12-28")) // Not here yet
	moved := f.animal("Biscuit", "bite_quarantine", func(a *models.Animal) {
		a.QuarantineStartDate, a.QuarantineEndDate, a.QuarantineApprovalStatus = datePtr("2026-12-17"), datePtr("2026-12-29"), "granted"
	})
	// Without an end date, it is ten days later and not in a weekend.
	usual := f.animal("Ziggy", "bite_quarantine", func(a *models.Animal) { a.QuarantineStartDate = datePtr("2026-12-16") })

	n, _ := f.numbers()
	assert.Equal(t, "2026-12-27", n.AsOf)
	assert.Equal(t, 7, n.Animals.Total)
	assert.Equal(t, []statusCount{
		{"available", 2}, {"under_behavior_mod", 1}, {"under_vet_care", 1}, {"bite_quarantine", 2}, {"foster", 1},
	}, n.Animals.ByStatus)
	first, second := "2026-12-29", "2026-12-28"
	assert.Equal(t, []quarantinedAnimal{
		{moved.ID, "Biscuit", &first, "granted"}, {usual.ID, "Ziggy", &second, "requested"},
	}, n.Animals.InQuarantine)
	assert.Equal(t, 2, n.Animals.ArrivedThisMonth)
}

// Quarantines used to start at the time of day they were entered. Theirs must end
// on the date the animal's card shows, not on the evening before in Chicago.
func TestAnimalNumbers_QuarantineStartedInTheEvening(t *testing.T) {
	f := newNumbersFixture(t)
	start := time.Date(2026, 12, 17, 3, 0, 0, 0, time.UTC) // 9 PM on Dec 16
	f.animal("Computed", "bite_quarantine", func(a *models.Animal) { a.QuarantineStartDate = &start })
	f.animal("Stored", "bite_quarantine", func(a *models.Animal) {
		a.QuarantineStartDate, a.QuarantineEndDate = &start, models.ComputeQuarantineEndDate(&start)
	})

	n, _ := f.numbers()
	require.Len(t, n.Animals.InQuarantine, 2)
	for _, a := range n.Animals.InQuarantine {
		assert.Equal(t, "2026-12-28", *a.EndDate, a.Name)
	}
}

func TestAnimalNumbers_NothingAboutArchivedAnimals(t *testing.T) {
	f := newNumbersFixture(t)
	require.NoError(t, f.tx.Model(&f.user).Update("show_length_of_stay", true).Error)
	juniper := f.animal("Juniper", "available", arrived("2026-12-20"))
	f.session(juniper, "2026-12-26", 4)
	_, before := f.numbers()

	gone := f.animal("Goneaway", "archived", arrived("2026-12-02"), func(a *models.Animal) {
		a.QuarantineStartDate, a.QuarantineEndDate = datePtr("2026-12-20"), datePtr("2026-12-30")
	})
	for _, date := range []string{"2026-12-24", "2026-12-25", "2026-12-26"} {
		f.session(gone, date, 1)
	}
	deleted := f.animal("Deletia", "available", arrived("2026-12-03"))
	f.session(deleted, "2026-12-26", 1)
	require.NoError(t, f.tx.Delete(&deleted).Error)

	_, after := f.numbers()
	assert.JSONEq(t, before, after)
}

func TestAnimalNumbers_LengthOfStay(t *testing.T) {
	f := newNumbersFixture(t)
	for name, date := range map[string]string{
		"Tater": "2026-08-09", "Juniper": "2026-10-27", "Pepper": "2026-11-23", "Mochi": "2026-12-05", "Biscuit": "2026-12-15",
		"Soon": "2027-01-02",
	} {
		f.animal(name, "available", arrived(date))
	}
	f.animal("Olive", "foster", arrived("2026-12-19"))
	f.animal("Unknown", "available")

	_, body := f.numbers()
	for _, field := range []string{"length_of_stay", "average_days", "longest", `"days"`, "arrival_date"} {
		assert.NotContains(t, body, field, "the setting is off")
	}

	require.NoError(t, f.tx.Model(&f.user).Update("show_length_of_stay", true).Error)
	n, _ := f.numbers()
	require.NotNil(t, n.LengthOfStay)
	assert.Equal(t, 46, *n.LengthOfStay.AverageDays)
	var longest []string
	for _, s := range n.LengthOfStay.Longest {
		longest = append(longest, fmt.Sprintf("%s %d", s.Name, s.Days))
	}
	assert.Equal(t, []string{"Tater 140", "Juniper 61", "Pepper 34", "Mochi 22", "Biscuit 12"}, longest)
}

func TestAnimalNumbers_SessionsThisMonth(t *testing.T) {
	f := newNumbersFixture(t)
	juniper := f.animal("Juniper", "available")
	for date, rating := range map[string]int{
		"2026-11-30": 5, // In the first week, but not in this month
		"2026-12-01": 5,
		"2026-12-05": 4,
		"2026-12-06": 3,
		"2026-12-26": 2,
		"2026-12-27": 1,
		"2026-12-28": 1, // Tomorrow, so a mistake
	} {
		f.session(juniper, date, rating)
	}
	f.session(juniper, "2026-12-26", 0)
	f.note(juniper, nil)
	f.note(juniper, &models.SessionMetadata{SessionDate: "2026-12-26"}) // The form fills in the date of a quick note too
	deleted := f.session(juniper, "2026-12-26", 5)
	require.NoError(t, f.tx.Delete(&deleted).Error)

	n, _ := f.numbers()
	assert.Equal(t, 6, n.Sessions.ThisMonth)
	assert.Equal(t, map[string]int{"2026-11-29": 2, "2026-12-06": 1, "2026-12-13": 0, "2026-12-20": 2, "2026-12-27": 1}, weekCounts(n))
	assert.Equal(t, map[int]int{5: 1, 4: 1, 3: 1, 2: 1, 1: 1}, ratingCounts(n), "without the one that has no rating")
}

func TestAnimalNumbers_RoughWeek(t *testing.T) {
	f := newNumbersFixture(t)
	log := func(name, status string, sessions ...any) models.Animal {
		animal := f.animal(name, status)
		for i := 0; i < len(sessions); i += 2 {
			f.session(animal, sessions[i].(string), sessions[i+1].(int))
		}
		return animal
	}
	log("One", "available", "2026-12-26", 1, "2026-12-26", 3)
	mochi := log("Mochi", "available", "2026-12-27", 2, "2026-12-26", 1, "2026-12-25", 5, "2026-12-25", 4, "2026-12-24", 3, "2026-12-24", 0)
	pepper := log("Pepper", "under_behavior_mod", "2026-12-27", 2, "2026-12-26", 2, "2026-12-26", 1, "2026-12-25", 4)
	// Seven days with today: Dec 21 is the first, and Dec 20 is too long ago.
	edge := log("Edge", "available", "2026-12-21", 1, "2026-12-27", 1)
	log("Before", "available", "2026-12-20", 1, "2026-12-27", 1)
	log("Unrated", "available", "2026-12-26", 0, "2026-12-27", 0, "2026-12-27", 1)

	n, _ := f.numbers()
	assert.Equal(t, []roughWeek{
		{pepper.ID, "Pepper", "under_behavior_mod", 3, 4},
		{edge.ID, "Edge", "available", 2, 2},
		{mochi.ID, "Mochi", "available", 2, 5},
	}, n.Sessions.RoughWeek)
}

func TestAnimalNumbers_LastLogged(t *testing.T) {
	f := newNumbersFixture(t)
	today := f.animal("Today", "available")
	f.session(today, "2026-12-27", 4)
	f.session(today, "2026-12-01", 4)
	f.session(f.animal("Edge", "available"), "2026-12-14", 0)
	f.session(f.animal("Old", "available"), "2026-12-13", 4)
	f.session(f.animal("Returned", "available", arrived("2026-12-26")), "2026-12-25", 4)
	f.session(f.animal("First day", "available", arrived("2026-12-26")), "2026-12-26", 4)
	f.animal("Never", "available")

	n, _ := f.numbers()
	var got []string
	for _, l := range n.Sessions.LastLogged {
		date := "none"
		if l.Date != nil {
			date = *l.Date
		}
		got = append(got, fmt.Sprintf("%s %s %v", l.Name, date, l.NoneLately))
	}
	assert.Equal(t, []string{
		"Never none true",
		"Old 2026-12-13 true",
		"Edge 2026-12-14 false",
		"Returned 2026-12-25 true",
		"First day 2026-12-26 false",
		"Today 2026-12-27 false",
	}, got)
}

func TestAnimalNumbers_MonthEdgesAtTheShelter(t *testing.T) {
	// Around midnight in Chicago, six hours after UTC's.
	lateEvening := time.Date(2027, 1, 1, 5, 30, 0, 0, time.UTC)
	afterMidnight := time.Date(2027, 1, 1, 6, 30, 0, 0, time.UTC)

	f := newNumbersFixture(t)
	animal := f.animal("Juniper", "available", func(a *models.Animal) { a.ArrivalDate = &lateEvening })
	f.session(animal, "2026-12-31", 4)
	// No date of its own, so it counts on the day it was written, which is still Dec 31.
	undated := f.note(animal, &models.SessionMetadata{SessionRating: 3})
	require.NoError(t, f.tx.Model(&undated).UpdateColumn("created_at", lateEvening).Error)

	f.now = lateEvening
	n, _ := f.numbers()
	assert.Equal(t, "2026-12-31", n.AsOf)
	assert.Equal(t, 1, n.Animals.ArrivedThisMonth)
	assert.Equal(t, 2, n.Sessions.ThisMonth)
	assert.Equal(t, map[string]int{"2026-11-29": 0, "2026-12-06": 0, "2026-12-13": 0, "2026-12-20": 0, "2026-12-27": 2}, weekCounts(n))

	f.now = afterMidnight
	f.session(animal, "2027-01-01", 5)
	n, _ = f.numbers()
	assert.Equal(t, "2027-01-01", n.AsOf)
	assert.Equal(t, 0, n.Animals.ArrivedThisMonth)
	assert.Equal(t, 1, n.Sessions.ThisMonth)
	assert.Equal(t, map[string]int{"2026-12-27": 1}, weekCounts(n), "the days of that week in December don't count")
	assert.Equal(t, "2027-01-01", *n.Sessions.LastLogged[0].Date)

	// The same moment is already January somewhere else.
	require.NoError(t, f.tx.Model(&models.SiteSetting{}).Where("key = ?", shelterclock.SettingKey).Update("value", "Europe/Paris").Error)
	f.now = lateEvening
	n, _ = f.numbers()
	assert.Equal(t, "2027-01-01", n.AsOf)
}

func TestAnimalNumbers_EmptyGroup(t *testing.T) {
	f := newNumbersFixture(t)
	require.NoError(t, f.tx.Model(&f.user).Update("show_length_of_stay", true).Error)
	_, body := f.numbers()
	assert.JSONEq(t, `{
		"as_of": "2026-12-27",
		"animals": {
			"total": 0, "in_quarantine": [], "arrived_this_month": 0,
			"by_status": [
				{"status": "available", "count": 0}, {"status": "under_behavior_mod", "count": 0},
				{"status": "under_vet_care", "count": 0}, {"status": "bite_quarantine", "count": 0}, {"status": "foster", "count": 0}
			]
		},
		"sessions": {
			"this_month": 0, "rough_week": [], "last_logged": [],
			"by_week": [
				{"start": "2026-11-29", "count": 0}, {"start": "2026-12-06", "count": 0}, {"start": "2026-12-13", "count": 0},
				{"start": "2026-12-20", "count": 0}, {"start": "2026-12-27", "count": 0}
			],
			"by_rating": [
				{"rating": 5, "count": 0}, {"rating": 4, "count": 0}, {"rating": 3, "count": 0}, {"rating": 2, "count": 0}, {"rating": 1, "count": 0}
			]
		},
		"length_of_stay": {"average_days": null, "longest": []}
	}`, body)
}
