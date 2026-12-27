package ratelimit

import "time"

// AuthLimits are the per-route limits for the unauthenticated auth routes.
type AuthLimits struct {
	// PerAccountPerMinute caps attempts per username (login) or email
	// (reset request) from one IP.
	PerAccountPerMinute int
	// LoginPerIPPerMinute caps logins from one IP across all usernames. It
	// is loose because the shelter's volunteers share one public IP.
	LoginPerIPPerMinute int
	// RecoveryPerIPPerMinute and RecoveryPerIPPerHour cap the account
	// recovery routes (request reset, reset, setup) together, per IP. They
	// are tight: each reset request can send an email, and reset and setup
	// take a token that must not be guessable by volume. Few people use
	// these at once, even from the shelter's shared IP.
	RecoveryPerIPPerMinute int
	RecoveryPerIPPerHour   int
}

// DefaultAuthLimits are used for any AuthLimits field left at zero.
var DefaultAuthLimits = AuthLimits{
	PerAccountPerMinute:    5,
	LoginPerIPPerMinute:    60,
	RecoveryPerIPPerMinute: 5,
	RecoveryPerIPPerHour:   20,
}

// AuthChecks are the Middleware checks for each auth route.
type AuthChecks struct {
	Login, RequestPasswordReset, ResetPassword, SetupPassword []Check
}

// NewAuthChecks builds the checks for the auth routes. The recovery rules
// keep one name across the three recovery routes, so a single counter per
// IP covers all of them: spreading attempts across the routes does not
// raise the ceiling.
func NewAuthChecks(lim AuthLimits) AuthChecks {
	orDefault := func(v, def int) int {
		if v > 0 {
			return v
		}
		return def
	}
	d := DefaultAuthLimits
	perAccount := orDefault(lim.PerAccountPerMinute, d.PerAccountPerMinute)

	recovery := []Check{
		{Rule: Rule{Name: "account_recovery:ip", Limit: orDefault(lim.RecoveryPerIPPerMinute, d.RecoveryPerIPPerMinute), Window: time.Minute}},
		{Rule: Rule{Name: "account_recovery:ip_hourly", Limit: orDefault(lim.RecoveryPerIPPerHour, d.RecoveryPerIPPerHour), Window: time.Hour}},
	}

	return AuthChecks{
		Login: []Check{
			{Rule: Rule{Name: "login:user_ip", Limit: perAccount, Window: time.Minute}, Field: "username"},
			{Rule: Rule{Name: "login:ip", Limit: orDefault(lim.LoginPerIPPerMinute, d.LoginPerIPPerMinute), Window: time.Minute}},
		},
		RequestPasswordReset: append([]Check{
			{Rule: Rule{Name: "password_reset_request:email_ip", Limit: perAccount, Window: time.Minute}, Field: "email"},
		}, recovery...),
		ResetPassword: append([]Check(nil), recovery...),
		SetupPassword: append([]Check(nil), recovery...),
	}
}
