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

// countLoginAttempt records an attempt to sign in as username from source and
// reports whether it may go ahead. It must run before the password is checked:
// counting afterwards would let a burst of parallel guesses all pass on the
// same count. A successful sign-in then calls forgetLoginAttempts.
func countLoginAttempt(db *gorm.DB, username, source string) (loginAttemptState, error) {
	now := time.Now().UTC()
	user := hashLoginSubject(username)
	var row models.LoginAttempt
	if err := db.Raw(upsertLoginAttemptSQL, map[string]interface{}{
		"user":    user,
		"source":  hashLoginSubject(source),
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

	var active []models.LoginAttempt
	if err := db.Where("username_hash = ? AND expires_at > ?", user, now).
		Order("expires_at DESC").Limit(MaxFailedLoginAttemptsAllSources + 1).Find(&active).Error; err != nil {
		return loginAttemptState{}, err
	}
	total := 0
	for _, a := range active {
		total += min(a.Count, MaxFailedLoginAttempts)
	}
	if total > MaxFailedLoginAttemptsAllSources {
		state.Refused = true
	}
	return state, nil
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
