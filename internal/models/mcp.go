package models

import "time"

// MCPGrant is one approval, by one user, for Claude to connect as them over
// MCP (internal/mcpserver). Every token issued from that approval belongs to
// it, so revoking the grant ends the connection.
type MCPGrant struct {
	ID        uint      `gorm:"primaryKey"`
	CreatedAt time.Time `gorm:"index"`
	UserID    uint      `gorm:"not null;index"`
	// RedirectURI and CodeChallenge (PKCE S256) are what the authorization
	// code must be redeemed with.
	RedirectURI   string `gorm:"not null"`
	CodeChallenge string `gorm:"not null"`
	RevokedAt     *time.Time
}

// Kinds of MCPToken.
const (
	MCPTokenCode    = "code"
	MCPTokenAccess  = "access"
	MCPTokenRefresh = "refresh"
)

// MCPToken is an authorization code, access token or refresh token. Only the
// SHA-256 of its value is stored. Codes and refresh tokens work once: UsedAt is
// set when they are redeemed, and the row is kept until it expires so that a
// second use is recognised.
type MCPToken struct {
	ID        uint `gorm:"primaryKey"`
	CreatedAt time.Time
	GrantID   uint      `gorm:"not null;index"`
	Grant     MCPGrant  `gorm:"foreignKey:GrantID;constraint:OnDelete:CASCADE"`
	Kind      string    `gorm:"not null"`
	TokenHash string    `gorm:"uniqueIndex;not null"`
	ExpiresAt time.Time `gorm:"not null;index"`
	UsedAt    *time.Time
}
