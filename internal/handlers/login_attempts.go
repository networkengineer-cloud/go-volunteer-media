package handlers

import (
	"crypto/sha256"
	"encoding/hex"
	"strings"
	"time"

	"github.com/networkengineer-cloud/go-volunteer-media/internal/auth"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"gorm.io/gorm"
)

// Failed sign-ins are counted per username and source address, not per account.
// Locking the account itself would let anyone who knows a username keep its
// owner out. A much higher ceiling across all sources still stops guessing
// spread over many addresses.
//
// Everything here goes by the username as typed, whether or not it exists, so
// that nothing in the answer tells a stranger which usernames are real.

// upsertLoginAttemptSQL counts one attempt. The attempt that reaches the limit
// starts the lockout; later ones neither extend it nor raise the count beyond
// one over the limit, so one source can't use up the account-wide ceiling.
const upsertLoginAttemptSQL = `INSERT INTO login_attempts (username_hash, source_hash, count, expires_at) VALUES (@user, @source, 1, @expires)
ON CONFLICT (username_hash, source_hash) DO UPDATE SET
	count = CASE WHEN login_attempts.expires_at <= @now THEN 1
		WHEN login_attempts.count > @max THEN login_attempts.count
		ELSE login_attempts.count + 1 END,
	expires_at = CASE WHEN login_attempts.expires_at <= @now OR login_attempts.count < @max THEN excluded.expires_at
		ELSE login_attempts.expires_at END
RETURNING count, expires_at`

type loginAttemptState struct {
	Count     int       // attempts from this source, this one included
	ExpiresAt time.Time // when the count, or the lockout, ends
	Refused   bool      // locked out: don't look at the password
}

func hashLoginSubject(s string) string {
	sum := sha256.Sum256([]byte(strings.ToLower(s)))
	return hex.EncodeToString(sum[:])
}

// activeLoginAttempts returns the unexpired counts for some usernames, given by
// hash, those that last longest first.
func activeLoginAttempts(db *gorm.DB, now time.Time, usernameHashes ...string) ([]models.LoginAttempt, error) {
	var active []models.LoginAttempt
	err := db.Where("username_hash IN ? AND expires_at > ?", usernameHashes, now).
		Order("expires_at DESC").Find(&active).Error
	return active, err
}

// failedLogins adds up one username's active counts. lockedUntil is when they
// will have dropped below the account-wide ceiling, or zero if they are below it.
func failedLogins(active []models.LoginAttempt) (total int, lockedUntil time.Time) {
	for _, a := range active {
		total += min(a.Count, MaxFailedLoginAttempts)
		if total >= MaxFailedLoginAttemptsAllSources && lockedUntil.IsZero() {
			lockedUntil = a.ExpiresAt
		}
	}
	return total, lockedUntil
}

// countLoginAttempt records an attempt to sign in as username from source and
// reports whether it may go ahead. It must run before the password is checked:
// counting afterwards would let a burst of parallel guesses all pass on the
// same count. A successful sign-in then calls forgetLoginAttempts.
//
// Every attempt that goes ahead has been counted, so no more than
// MaxFailedLoginAttemptsAllSources guesses at a username are checked within any
// AccountLockoutDuration.
func countLoginAttempt(db *gorm.DB, username, source string) (loginAttemptState, error) {
	now := time.Now().UTC()
	user, sourceHash := hashLoginSubject(username), hashLoginSubject(source)

	// While the username is locked everywhere, an attempt is refused without
	// being counted. Its owner's own tries would otherwise prolong the lockout,
	// and leave this source locked after it ends.
	active, err := activeLoginAttempts(db, now, user)
	if err != nil {
		return loginAttemptState{}, err
	}
	if _, until := failedLogins(active); !until.IsZero() {
		state := loginAttemptState{ExpiresAt: until, Refused: true}
		for _, a := range active {
			if a.SourceHash == sourceHash && a.Count >= MaxFailedLoginAttempts && a.ExpiresAt.After(until) {
				state.ExpiresAt = a.ExpiresAt // this source is locked for longer
			}
		}
		return state, nil
	}

	var row models.LoginAttempt
	if err := db.Raw(upsertLoginAttemptSQL, map[string]interface{}{
		"user":    user,
		"source":  sourceHash,
		"now":     now,
		"expires": now.Add(AccountLockoutDuration),
		"max":     MaxFailedLoginAttempts,
	}).Scan(&row).Error; err != nil {
		return loginAttemptState{}, err
	}
	state := loginAttemptState{Count: row.Count, ExpiresAt: row.ExpiresAt, Refused: row.Count > MaxFailedLoginAttempts}
	if state.Refused {
		return state, nil
	}

	if row.Count == 1 {
		// Clear out what no longer counts. Best effort: leftovers do no harm.
		_ = db.Where("expires_at <= ?", now).Delete(&models.LoginAttempt{}).Error
	}

	// Look again now that this attempt is counted: others may have been counted
	// at the same time, and together they must not pass the ceiling.
	active, err = activeLoginAttempts(db, now, user)
	if err != nil {
		return loginAttemptState{}, err
	}
	if total, until := failedLogins(active); total > MaxFailedLoginAttemptsAllSources {
		state.Refused, state.ExpiresAt = true, until
	}
	return state, nil
}

// fillLoginLockouts sets what the admins' user list shows of failed sign-ins:
// how many count against each user, and until when the user is locked out, be it
// everywhere or from one address.
func fillLoginLockouts(db *gorm.DB, users []models.User) error {
	hashes := make([]string, len(users))
	for i, u := range users {
		hashes[i] = hashLoginSubject(u.Username)
	}
	active, err := activeLoginAttempts(db, time.Now().UTC(), hashes...)
	if err != nil {
		return err
	}
	byUser := map[string][]models.LoginAttempt{}
	for _, a := range active {
		byUser[a.UsernameHash] = append(byUser[a.UsernameHash], a)
	}
	for i := range users {
		user := &users[i]
		attempts := byUser[hashLoginSubject(user.Username)]
		total, until := failedLogins(attempts)
		for _, a := range attempts {
			if a.Count >= MaxFailedLoginAttempts && a.ExpiresAt.After(until) {
				until = a.ExpiresAt
			}
		}
		user.FailedLoginAttempts, user.LockedUntil = total, nil
		if !until.IsZero() {
			user.LockedUntil = &until
		}
	}
	return nil
}

// forgetLoginAttempts clears the count for username from source.
func forgetLoginAttempts(db *gorm.DB, username, source string) error {
	return db.Where("username_hash = ? AND source_hash = ?", hashLoginSubject(username), hashLoginSubject(source)).
		Delete(&models.LoginAttempt{}).Error
}

// clearLoginAttempts clears the count for username from everywhere, which ends
// any lockout.
func clearLoginAttempts(db *gorm.DB, username string) error {
	return db.Where("username_hash = ?", hashLoginSubject(username)).Delete(&models.LoginAttempt{}).Error
}

// placeholderPasswordHash is compared against when there is no account, so that
// the answer takes as long as it does for a real one.
var placeholderPasswordHash = func() string {
	hash, err := auth.HashPassword("no account has this password")
	if err != nil {
		panic(err)
	}
	return hash
}()
