package handlers

import (
	"time"

	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"gorm.io/gorm"
)

// changePassword stores user's new password hash, along with any extra columns,
// and ends every way into the account the old password could have led to: web
// sessions, API tokens, Claude (MCP) connections and pending reset links. A
// password is often changed because someone else got in, and they must not stay
// in. user.TokenVersion is updated, so a new token can be issued for it.
//
// It also clears failed sign-ins, so that a lockout ends with the reset.
func changePassword(db *gorm.DB, user *models.User, passwordHash string, extra map[string]interface{}) error {
	updates := map[string]interface{}{
		"password":              passwordHash,
		"reset_token":           "",
		"reset_token_lookup":    "",
		"reset_token_expiry":    nil,
		"failed_login_attempts": 0,
		"locked_until":          nil,
		"token_version":         gorm.Expr("token_version + 1"),
	}
	for column, value := range extra {
		updates[column] = value
	}
	return db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Model(&models.User{}).Where("id = ?", user.ID).Updates(updates).Error; err != nil {
			return err
		}
		if err := tx.Where("user_id = ?", user.ID).Delete(&models.APIToken{}).Error; err != nil {
			return err
		}
		if err := tx.Model(&models.MCPGrant{}).
			Where("user_id = ? AND revoked_at IS NULL", user.ID).
			Update("revoked_at", time.Now()).Error; err != nil {
			return err
		}
		if err := clearLoginAttempts(tx, user.Username); err != nil {
			return err
		}
		return tx.Model(&models.User{}).Where("id = ?", user.ID).
			Select("token_version").Scan(&user.TokenVersion).Error
	})
}
