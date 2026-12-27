package models

import "time"

// LoginAttempt counts recent failed sign-ins to one username from one place.
// See internal/handlers/login_attempts.go for how it decides who is locked out.
//
// The username and address are stored as SHA-256 hex digests. Usernames that
// don't exist are counted too, so that a login answers the same way for them.
type LoginAttempt struct {
	UsernameHash string    `gorm:"primaryKey;size:64"`
	SourceHash   string    `gorm:"primaryKey;size:64"`
	Count        int       `gorm:"not null"`
	ExpiresAt    time.Time `gorm:"not null;index"`
}
