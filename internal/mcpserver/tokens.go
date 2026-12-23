package mcpserver

import (
	"context"
	"errors"
	"time"

	appauth "github.com/networkengineer-cloud/go-volunteer-media/internal/auth"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/logging"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"gorm.io/gorm"
)

const (
	codeLife        = 5 * time.Minute
	accessTokenLife = time.Hour
	// refreshTokenLife restarts at every refresh, so a connection lapses only
	// after this long unused.
	refreshTokenLife = 30 * 24 * time.Hour

	// replayGrace separates two copies of one request racing each other, where
	// the loser is just turned away, from a code or refresh token presented
	// again later. The latter suggests it was stolen, so the grant is revoked.
	replayGrace = time.Minute

	// expiredTokenRetention keeps rows a little past their expiry.
	expiredTokenRetention = 24 * time.Hour
)

var (
	errInvalidGrant = errors.New("mcpserver: invalid grant")
	errNotPilot     = errors.New("mcpserver: user is not in the pilot")
)

// tokenPrefixes make each kind recognisable, e.g. to secret scanners. None may
// be appauth.APITokenPrefix, which the REST API accepts.
var tokenPrefixes = map[string]string{
	models.MCPTokenCode:    "mcpc_",
	models.MCPTokenAccess:  "mcpa_",
	models.MCPTokenRefresh: "mcpr_",
}

type issuedTokens struct{ access, refresh string }

func (s *Server) issue(tx *gorm.DB, grantID uint, kind string, life time.Duration) (string, error) {
	generated, err := appauth.GenerateOpaqueToken(tokenPrefixes[kind])
	if err != nil {
		return "", err
	}
	row := models.MCPToken{GrantID: grantID, Kind: kind, TokenHash: generated.Hash, ExpiresAt: s.now().Add(life)}
	return generated.Token, tx.Create(&row).Error
}

// findToken returns the token of that kind with its grant, or nil.
func (s *Server) findToken(tx *gorm.DB, kind, token string) (*models.MCPToken, error) {
	var rows []models.MCPToken
	err := tx.Preload("Grant").
		Where("token_hash = ? AND kind = ?", appauth.HashAPIToken(token), kind).
		Limit(1).Find(&rows).Error
	if err != nil || len(rows) == 0 {
		return nil, err
	}
	return &rows[0], nil
}

// createGrant records an approval and returns its authorization code.
func (s *Server) createGrant(ctx context.Context, userID uint, redirectURI, codeChallenge string) (code string, err error) {
	s.deleteExpired(ctx)
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		grant := models.MCPGrant{UserID: userID, RedirectURI: redirectURI, CodeChallenge: codeChallenge}
		if err := tx.Create(&grant).Error; err != nil {
			return err
		}
		code, err = s.issue(tx, grant.ID, models.MCPTokenCode, codeLife)
		return err
	})
	return code, err
}

// redeem exchanges a code or refresh token for a new pair of tokens. Exactly
// one caller can redeem a given token. check, if set, must accept the grant.
func (s *Server) redeem(ctx context.Context, kind, token string, check func(models.MCPGrant) bool) (*issuedTokens, error) {
	db := s.db.WithContext(ctx)
	row, err := s.findToken(db, kind, token)
	if err != nil {
		return nil, err
	}
	now := s.now()
	if row == nil || row.Grant.RevokedAt != nil || !row.ExpiresAt.After(now) || (check != nil && !check(row.Grant)) {
		return nil, errInvalidGrant
	}
	if row.UsedAt != nil {
		if now.Sub(*row.UsedAt) > replayGrace {
			logging.WithContext(ctx).WithField("user_id", row.Grant.UserID).Warn("An MCP token was used twice; revoking the connection")
			if err := db.Model(&models.MCPGrant{ID: row.GrantID}).Update("revoked_at", now).Error; err != nil {
				return nil, err
			}
		}
		return nil, errInvalidGrant
	}

	// Before using the token up: someone taken out of the pilot for a while
	// keeps their connection for when they are back.
	user, err := s.loadUser(ctx, row.Grant.UserID)
	if errors.Is(err, errNoUser) {
		return nil, errInvalidGrant
	}
	if err != nil {
		return nil, err
	}
	if !s.isPilot(user) {
		return nil, errNotPilot
	}

	var issued issuedTokens
	err = db.Transaction(func(tx *gorm.DB) error {
		// Of several requests at once, only one finds used_at still empty.
		res := tx.Model(&models.MCPToken{}).Where("id = ? AND used_at IS NULL", row.ID).Update("used_at", now)
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected == 0 {
			return errInvalidGrant
		}
		var err error
		if issued.access, err = s.issue(tx, row.GrantID, models.MCPTokenAccess, accessTokenLife); err != nil {
			return err
		}
		issued.refresh, err = s.issue(tx, row.GrantID, models.MCPTokenRefresh, refreshTokenLife)
		return err
	})
	if err != nil {
		return nil, err
	}
	s.deleteExpired(ctx)
	return &issued, nil
}

// deleteExpired clears out tokens past use and grants left without any. It is
// housekeeping, so a failure is only logged.
func (s *Server) deleteExpired(ctx context.Context) {
	db := s.db.WithContext(ctx)
	cutoff := s.now().Add(-expiredTokenRetention)
	err := db.Where("expires_at < ?", cutoff).Delete(&models.MCPToken{}).Error
	if err == nil {
		err = db.Where("created_at < ? AND NOT EXISTS (SELECT 1 FROM mcp_tokens WHERE mcp_tokens.grant_id = mcp_grants.id)", cutoff).
			Delete(&models.MCPGrant{}).Error
	}
	if err != nil {
		logging.WithContext(ctx).WithField("error", err.Error()).Warn("Failed to delete expired MCP tokens")
	}
}
