package mcpserver

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"

	"github.com/networkengineer-cloud/go-volunteer-media/internal/database"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
)

type everyone struct{}

func (everyone) IsOn(string) bool                           { return true }
func (everyone) EnabledFor(string, *uuid.UUID, string) bool { return true }

// openPostgres connects with the DB_* env vars, like the other
// _postgres_test.go files, and skips when nothing is listening. It works in a
// database of its own, because other packages' tests run at the same time and
// some look up tables and indexes by name, in every schema.
func openPostgres(t *testing.T) *gorm.DB {
	t.Helper()
	env := func(k, def string) string {
		if v := os.Getenv(k); v != "" {
			return v
		}
		return def
	}
	host, port := env("DB_HOST", "localhost"), env("DB_PORT", "5432")
	conn, err := net.DialTimeout("tcp", net.JoinHostPort(host, port), 2*time.Second)
	if err != nil {
		t.Skipf("skipping: no Postgres reachable at %s:%s", host, port)
	}
	_ = conn.Close()

	open := func(name string) *gorm.DB {
		dsn := fmt.Sprintf("host=%s port=%s user=%s password=%s dbname=%s sslmode=%s connect_timeout=5",
			host, port, env("DB_USER", "postgres"), env("DB_PASSWORD", "postgres"), name, env("DB_SSLMODE", "disable"))
		db, err := gorm.Open(postgres.Open(dsn), &gorm.Config{Logger: logger.Discard})
		if err != nil {
			t.Skipf("skipping: could not connect to postgres (%v)", err)
		}
		t.Cleanup(func() {
			sqlDB, _ := db.DB()
			_ = sqlDB.Close()
		})
		return db
	}
	admin := open(env("DB_NAME", "volunteer_media_test"))
	name := "mcp_test_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	must(t, admin.Exec("CREATE DATABASE "+name).Error)
	t.Cleanup(func() { must(t, admin.Exec("DROP DATABASE "+name+" WITH (FORCE)").Error) })
	return open(name)
}

// Two uses of one code or refresh token at the same moment, possibly on
// different replicas: exactly one gets tokens.
func TestRedeem_Postgres_OnlyOneOfManyAtOnceSucceeds(t *testing.T) {
	db := openPostgres(t)
	must(t, db.AutoMigrate(&models.Group{}, &models.User{}, &models.MCPGrant{}, &models.MCPToken{}))
	user := &models.User{Username: "u", Email: "u@example.org", Password: "x"}
	must(t, db.Create(user).Error)
	s, err := New(db, everyone{}, nil, "https://portal.example.org")
	must(t, err)
	ctx := context.Background()

	// race redeems the token many times at once and returns the winner's.
	race := func(kind, token string) *issuedTokens {
		t.Helper()
		const callers = 20
		var winners atomic.Int64
		var won atomic.Pointer[issuedTokens]
		var wg sync.WaitGroup
		start := make(chan struct{})
		for range callers {
			wg.Go(func() {
				<-start
				issued, err := s.redeem(ctx, kind, token, nil)
				if err == nil {
					winners.Add(1)
					won.Store(issued)
				} else if !errors.Is(err, errInvalidGrant) {
					t.Errorf("redeem: %v", err)
				}
			})
		}
		close(start)
		wg.Wait()
		if winners.Load() != 1 {
			t.Fatalf("%d of %d succeeded with one %s, want 1", winners.Load(), callers, kind)
		}
		return won.Load()
	}

	code, err := s.createGrant(ctx, user.ID, claudeCallback, challengeOf(testVerifier))
	must(t, err)
	issued := race(models.MCPTokenCode, code)
	issued = race(models.MCPTokenRefresh, issued.refresh)

	// The losers must not have broken the winner's connection.
	if _, err := s.verifyAccessToken(ctx, issued.access, nil); err != nil {
		t.Errorf("the winner's access token: %v", err)
	}
	var tokens int64
	db.Model(&models.MCPToken{}).Count(&tokens)
	if tokens != 5 {
		t.Errorf("%d tokens exist, want the code and two pairs", tokens)
	}
}

// The tools' queries, on the database production uses.
func TestTools_Postgres(t *testing.T) {
	db := openPostgres(t)
	must(t, database.RunMigrations(db))
	runToolChecks(t, db)
}
