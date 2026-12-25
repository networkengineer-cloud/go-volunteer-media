package database

import (
	"strings"
	"testing"

	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
)

func TestNewDemoPasswords(t *testing.T) {
	const remote = "psql-example.postgres.database.azure.com"
	t.Setenv("SEED_PASSWORD", "")
	for _, host := range []string{"", "localhost", "127.0.0.1", "::1", "postgres_dev", "/var/run/postgresql"} {
		if got, err := newDemoPasswords(host); err != nil || *got != localDemoPasswords {
			t.Errorf("%q: got other passwords than the local ones (%v)", host, err)
		}
	}

	seen := map[string]bool{localDemoPasswords.Admin: true, localDemoPasswords.Volunteer: true}
	for _, host := range []string{remote, remote, "10.0.0.5", "2001:db8::1"} {
		got, err := newDemoPasswords(host)
		if err != nil {
			t.Fatal(err)
		}
		if seen[got.Admin] || got.Volunteer != got.Admin || len(got.Admin) < 20 {
			t.Errorf("%q: %+v is not a new random password", host, got)
		}
		seen[got.Admin] = true
	}

	t.Setenv("SEED_PASSWORD", "a chosen password")
	for _, host := range []string{"localhost", remote} {
		if got, err := newDemoPasswords(host); err != nil || got.Admin != "a chosen password" || got.Volunteer != got.Admin {
			t.Errorf("%q: got %+v (%v), want SEED_PASSWORD", host, got, err)
		}
	}
	t.Setenv("SEED_PASSWORD", "short")
	if _, err := newDemoPasswords(remote); err == nil {
		t.Error("a short SEED_PASSWORD was accepted")
	}
}

// A forced seed must find out that it can't use SEED_PASSWORD while the data is
// still there.
func TestSeedData_UnusablePasswordDeletesNothing(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	require.NoError(t, err)
	require.NoError(t, db.AutoMigrate(&models.User{}))
	require.NoError(t, db.Create(&models.User{Username: "existing", Email: "e@example.com", Password: "x"}).Error)

	for _, password := range []string{"short", strings.Repeat("a", 73), strings.Repeat("é", 37)} {
		t.Setenv("SEED_PASSWORD", password)
		_, err := SeedData(db, true)
		assert.ErrorContains(t, err, "SEED_PASSWORD")
		var users int64
		require.NoError(t, db.Model(&models.User{}).Count(&users).Error)
		assert.EqualValues(t, 1, users)
	}
	t.Setenv("SEED_PASSWORD", strings.Repeat("a", 72))
	_, err = newDemoPasswords("localhost")
	assert.NoError(t, err)
}
