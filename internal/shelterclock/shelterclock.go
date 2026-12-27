// Package shelterclock answers "what day is it at the shelter?" (roadmap
// item AR-5). The server runs in UTC (internal/database forces time.Local
// to UTC), but shifts, check-ins, "late" and "no-show" are wall-clock
// concepts at the shelter. Anything that decides which calendar day or
// week "now" falls in must go through this package, not time.Now().UTC().
//
// The zone is the "shelter_timezone" site setting (an IANA name such as
// "America/Chicago"), editable by site admins. Unset or invalid falls back
// to DefaultZoneName: the SHELTER_TIMEZONE env var if it is a valid zone,
// otherwise America/Chicago. The setting is seeded from the same value.
//
// Date-only values (ShiftCoverageRequest.Date and the like) are stored as
// UTC midnight of the calendar date. Today and WeekStart return values in
// that same form, so they compare directly against stored dates.
package shelterclock

import (
	"errors"
	"os"
	"strings"
	"time"

	// Embed the IANA time zone database so zone lookups work regardless
	// of what the runtime image ships.
	_ "time/tzdata"

	"github.com/networkengineer-cloud/go-volunteer-media/internal/logging"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"gorm.io/gorm"
)

// SettingKey is the SiteSetting holding the shelter's IANA time zone.
const SettingKey = "shelter_timezone"

// fallbackZone is the zone used when neither the setting nor SHELTER_TIMEZONE
// names a valid one. It is what the weekly reminder and effective-date
// scheduling used before the setting existed.
const fallbackZone = "America/Chicago"

// DefaultZoneName is the zone used when the setting is unset or invalid, and
// the value the setting is seeded with: SHELTER_TIMEZONE if it is a valid
// IANA name, otherwise America/Chicago.
func DefaultZoneName() string {
	if name := strings.TrimSpace(os.Getenv("SHELTER_TIMEZONE")); name != "" {
		if _, err := ParseZone(name); err == nil {
			return name
		}
		logging.WithField("value", name).Warn("Invalid SHELTER_TIMEZONE; using " + fallbackZone)
	}
	return fallbackZone
}

func defaultLocation() *time.Location {
	loc, err := ParseZone(DefaultZoneName())
	if err != nil {
		return time.UTC // unreachable: DefaultZoneName returns a valid zone
	}
	return loc
}

// ParseZone validates an IANA zone name for the setting. It rejects the
// empty string and "Local", whose meaning depends on the server.
//
// It also rejects names Go's time.LoadLocation accepts but the frontend's
// picker (built from the browser's Intl.supportedValuesOf("timeZone")) never
// offers: single-word legacy zones ("EST5EDT", "WET", "CET", "MST", ...) and
// the "Etc/*" fixed-offset zones. Node/browser Intl accepts those names
// without throwing, but Intl.supportedValuesOf omits them, so they never
// appear as options in the admin picker; accepting them here would let a
// value into storage the frontend has no way to produce or display back
// correctly. Requiring a "/" (and rejecting "Etc/") rejects those cases;
// it does not attempt to also catch every other legacy backward-compat
// alias (e.g. "US/Central") that happens to contain a "/" - those are rare
// enough, and Go and Intl agree closely enough on them, not to be worth the
// extra complexity of embedding IANA's backward-links table just to reject
// them too.
func ParseZone(name string) (*time.Location, error) {
	name = strings.TrimSpace(name)
	if name == "" || name == "Local" {
		return nil, errors.New("time zone must be an IANA name such as America/Chicago")
	}
	if name != "UTC" && (!strings.Contains(name, "/") || strings.HasPrefix(name, "Etc/")) {
		return nil, errors.New("unknown time zone " + name + "; use an IANA name such as America/Chicago")
	}
	loc, err := time.LoadLocation(name)
	if err != nil {
		return nil, errors.New("unknown time zone " + name + "; use an IANA name such as America/Chicago")
	}
	return loc, nil
}

// Location returns the shelter's configured zone, or DefaultZoneName's zone if
// the setting is missing or invalid (logged, so a bad value is noticed). Pass the
// request-scoped db (middleware.GetDB) so the lookup carries the request's
// context.
func Location(db *gorm.DB) *time.Location {
	var setting models.SiteSetting
	res := db.Where("key = ?", SettingKey).Limit(1).Find(&setting)
	if res.Error != nil {
		logging.WithField("error", res.Error.Error()).Warn("Failed to read shelter time zone; using the default zone")
		return defaultLocation()
	}
	if res.RowsAffected == 0 || strings.TrimSpace(setting.Value) == "" {
		return defaultLocation()
	}
	loc, err := ParseZone(setting.Value)
	if err != nil {
		logging.WithField("value", setting.Value).Warn("Invalid shelter time zone setting; using the default zone")
		return defaultLocation()
	}
	return loc
}

// StoredDate returns the calendar date a stored column stands for, as UTC
// midnight. Dates people picked are already stored that way, but ones filled in
// with "now" are instants, which can already be the next day in UTC.
func StoredDate(t time.Time, loc *time.Location) time.Time {
	if u := t.UTC(); u.Equal(u.Truncate(24 * time.Hour)) {
		return u
	}
	return DateOf(t, loc)
}

// DateOf returns the calendar date that instant t falls on in loc, as UTC
// midnight of that date.
func DateOf(t time.Time, loc *time.Location) time.Time {
	y, m, d := t.In(loc).Date()
	return time.Date(y, m, d, 0, 0, 0, 0, time.UTC)
}

// Today returns the shelter's current calendar date as UTC midnight.
func Today(loc *time.Location) time.Time {
	return DateOf(time.Now(), loc)
}

// WeekStart returns the Sunday on or before date (a UTC-midnight calendar
// date, as from Today or DateOf).
func WeekStart(date time.Time) time.Time {
	return date.AddDate(0, 0, -int(date.Weekday()))
}
