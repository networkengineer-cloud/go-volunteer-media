package sanitize

import (
	"crypto/rand"
	"fmt"
	"net"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/networkengineer-cloud/go-volunteer-media/internal/database"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

// newTestDB returns a migrated database of its own, dropped after the test:
// these tests rewrite everything in it.
func newTestDB(t *testing.T) *gorm.DB {
	t.Helper()
	host, port := env("DB_HOST", "localhost"), env("DB_PORT", "5432")
	conn, err := net.DialTimeout("tcp", net.JoinHostPort(host, port), 2*time.Second)
	if err != nil {
		t.Skipf("skipping: no Postgres reachable at %s:%s", host, port)
	}
	_ = conn.Close()

	open := func(name string) (*gorm.DB, error) {
		dsn := fmt.Sprintf("host=%s port=%s user=%s password=%s dbname=%s sslmode=%s connect_timeout=5",
			host, port, env("DB_USER", "postgres"), env("DB_PASSWORD", "postgres"), name, env("DB_SSLMODE", "disable"))
		return gorm.Open(postgres.Open(dsn), &gorm.Config{Logger: logger.Discard})
	}
	admin, err := open(env("DB_NAME", "volunteer_media_test"))
	if err != nil {
		t.Skipf("skipping: could not connect to postgres (%v)", err)
	}
	name := "sanitize_test_" + strings.ToLower(rand.Text())
	require.NoError(t, admin.Exec("CREATE DATABASE "+name).Error)
	db, err := open(name)
	require.NoError(t, err)
	t.Cleanup(func() {
		closeDB(db)
		require.NoError(t, admin.Exec("DROP DATABASE "+name+" WITH (FORCE)").Error)
		closeDB(admin)
	})
	require.NoError(t, database.RunMigrations(db))
	return db
}

func closeDB(db *gorm.DB) {
	if sqlDB, err := db.DB(); err == nil {
		_ = sqlDB.Close()
	}
}

func env(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}
