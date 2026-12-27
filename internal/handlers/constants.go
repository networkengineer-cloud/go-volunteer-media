package handlers

import "time"

// Authentication and account lockout
const (
	// MaxFailedLoginAttempts is per username and source address.
	MaxFailedLoginAttempts = 5
	// MaxFailedLoginAttemptsAllSources is per username, from anywhere.
	MaxFailedLoginAttemptsAllSources = 50
	AccountLockoutDuration           = 30 * time.Minute
)

// Token expiry durations
const (
	PasswordResetTokenExpiry = 1 * time.Hour
	// PasswordResetCooldown is how long after sending one reset email another
	// is not sent to the same user.
	PasswordResetCooldown = 1 * time.Minute
	SetupTokenExpiry      = 7 * 24 * time.Hour
)

// TokenLookupPrefixLength is the number of plaintext token characters stored for
// indexed lookups. Must be <= the length of a token produced by generateSecureToken (64).
const TokenLookupPrefixLength = 16
