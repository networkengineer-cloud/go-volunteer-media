package database

import (
	"crypto/rand"
	"errors"
	"net/netip"
	"os"
	"strings"
)

// DemoPasswords are the passwords of the demo accounts SeedData creates.
type DemoPasswords struct {
	Admin     string // the site admin and the group admins
	Volunteer string
}

// localDemoPasswords are public: they are in this repository and its docs.
var localDemoPasswords = DemoPasswords{Admin: "demo1234", Volunteer: "volunteer2026!"}

const (
	minSeedPasswordLength = 12
	maxSeedPasswordLength = 72 // bcrypt's limit, in bytes
)

// newDemoPasswords chooses the demo accounts' passwords. The public ones are
// only for a database on this machine or its container network. Any other
// belongs to a deployed site, where anyone could sign in with them as site
// admin, so those accounts get SEED_PASSWORD, or a random password without it.
func newDemoPasswords(dbHost string) (*DemoPasswords, error) {
	password := os.Getenv("SEED_PASSWORD")
	switch {
	case password != "" && len(password) < minSeedPasswordLength:
		return nil, errors.New("SEED_PASSWORD must be at least 12 characters")
	case len(password) > maxSeedPasswordLength:
		// Checked here because a forced seed deletes everything before it
		// hashes the passwords.
		return nil, errors.New("SEED_PASSWORD must be at most 72 bytes")
	case password == "" && isLocalHost(dbHost):
		local := localDemoPasswords
		return &local, nil
	case password == "":
		password = rand.Text()
	}
	return &DemoPasswords{Admin: password, Volunteer: password}, nil
}

// isLocalHost reports whether host is this machine, or a bare name such as
// the "postgres_dev" of docker-compose.yml.
func isLocalHost(host string) bool {
	if addr, err := netip.ParseAddr(host); err == nil {
		return addr.IsLoopback()
	}
	return host == "" || strings.HasPrefix(host, "/") || !strings.Contains(host, ".")
}
