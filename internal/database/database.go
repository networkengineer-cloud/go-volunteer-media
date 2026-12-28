package database

import (
	"errors"
	"fmt"
	"os"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/logging"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/shelterclock"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/telemetry"
	"github.com/uptrace/opentelemetry-go-extra/otelgorm"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
	"gorm.io/gorm/logger"
)

// vectorEmbeddingDimension is the width of the vector column
// createCustomIndexes creates on animals/animal_comments/updates.embedding.
// Must match embedding.Dimension (internal/embedding/embedder.go) — the two
// can't share a single Go constant because internal/embedding's own
// Postgres-gated test file imports internal/database, so internal/database
// importing internal/embedding would create an import cycle. Centralized
// here (instead of repeating the literal in three separate ALTER TABLE
// strings) so a future embedding-model change with a different dimension
// only needs updating in two places instead of four.
const vectorEmbeddingDimension = 1024

// gorm.io/driver/postgres (via pgx) decodes `timestamptz` columns into
// time.Time using time.Local, not UTC - so without this, any date/time
// value read back from Postgres comes back shifted to whatever the
// OS/container's local timezone is, silently breaking any .Format()/
// .Weekday() call on it (e.g. ShiftCoverageRequest.Date's date-keyed
// lookups in GetGroupScheduleOverview, notification content, weekday-based
// conflict checks) whenever that local timezone isn't already UTC. This
// codebase's date/time handling is UTC-anchored throughout by design (see
// e.g. ShiftSlot's day-of-week convention) - this makes that actually true
// for every timestamptz read, not just freshly-parsed values.
//
// An init() (rather than a line in cmd/api/main.go) so every path that
// touches Postgres gets it - the production binary, cmd/seed, and the
// *_postgres_test.go files (which open their own *gorm.DB directly,
// bypassing Initialize() below) all import this package, so this runs
// exactly once before any of them read a single row. SQLite (used by every
// other test) doesn't exhibit this driver behavior, which is why this went
// undetected until a real Postgres run.
//
// pgx does offer a narrower, connection-scoped fix (registering a
// TimestamptzCodec with ScanLocation: time.UTC on the type map), which
// would avoid this process-global mutation - deliberately not used here
// because it requires building an explicit pgx connector instead of
// `postgres.Open(dsn)`, and the *_postgres_test.go files each call
// gorm.Open(postgres.Open(dsn), ...) directly, so they'd need that same
// connector wiring duplicated rather than getting the fix for free via
// this package's init(). See TestLocalTimeIsUTC in database_test.go for
// the (non-Postgres, always-run) regression guard for this line.
func init() {
	time.Local = time.UTC
}

// open connects to the configured database. settings are Postgres settings for
// every connection of the pool, as "name=value" pairs. Running SET instead would
// change only the one connection it happened to run on.
func open(settings string) (*gorm.DB, error) {
	dbHost := os.Getenv("DB_HOST")
	dbPort := os.Getenv("DB_PORT")
	dbUser := os.Getenv("DB_USER")
	dbPassword := os.Getenv("DB_PASSWORD")
	dbName := os.Getenv("DB_NAME")
	dbSSLMode := os.Getenv("DB_SSLMODE")

	// Default values for development
	if dbHost == "" {
		dbHost = "localhost"
	}
	if dbPort == "" {
		dbPort = "5432"
	}
	if dbUser == "" {
		dbUser = "postgres"
	}
	if dbPassword == "" {
		dbPassword = "postgres"
	}
	if dbName == "" {
		dbName = "volunteer_media_dev"
	}
	if dbSSLMode == "" {
		dbSSLMode = "disable"
	}

	// Validate SSL mode to prevent injection
	validSSLModes := map[string]bool{
		"disable":     true,
		"require":     true,
		"verify-ca":   true,
		"verify-full": true,
	}
	if !validSSLModes[dbSSLMode] {
		return nil, fmt.Errorf("invalid SSL mode: %s (must be one of: disable, require, verify-ca, verify-full)", dbSSLMode)
	}

	// Add connection timeout to prevent hanging if database is unreachable
	dsn := fmt.Sprintf("host=%s port=%s user=%s password=%s dbname=%s sslmode=%s connect_timeout=10 %s",
		dbHost, dbPort, dbUser, dbPassword, dbName, dbSSLMode, settings)

	// Configure GORM logger level via env var to control verbosity
	// Accepted values: silent, error, warn, info
	var logLevel logger.LogLevel
	switch strings.ToLower(os.Getenv("DB_LOG_LEVEL")) {
	case "silent":
		logLevel = logger.Silent
	case "error":
		logLevel = logger.Error
	case "warn", "warning":
		logLevel = logger.Warn
	case "info":
		logLevel = logger.Info
	default:
		// Default to warn level to reduce noise without hiding important errors
		logLevel = logger.Warn
	}

	db, err := gorm.Open(postgres.Open(dsn), &gorm.Config{
		Logger: logger.Default.LogMode(logLevel),
	})
	if err != nil {
		return nil, fmt.Errorf("failed to connect to database: %w", err)
	}
	return db, nil
}

// migrationLockTimeout is how long an upgrade waits for a lock on a table before
// startup fails. Queries on the table queue behind the wait.
const migrationLockTimeout = "30s"

// Migrate runs RunMigrations on connections of its own. The time limit on
// queries doesn't apply to them, because building an index or filling a column
// can take longer than any query should.
func Migrate() error {
	db, err := open("statement_timeout=0 lock_timeout=" + migrationLockTimeout)
	if err != nil {
		return err
	}
	sqlDB, err := db.DB()
	if err != nil {
		return fmt.Errorf("failed to get database instance: %w", err)
	}
	defer func() { _ = sqlDB.Close() }()
	return RunMigrations(db)
}

// Initialize creates and returns a database connection
func Initialize() (*gorm.DB, error) {
	// Ends a query that runs too long, so that it can't tie up the database
	statementTimeoutSeconds := getEnvAsInt("DB_STATEMENT_TIMEOUT_SECONDS", 30)
	db, err := open(fmt.Sprintf("statement_timeout=%ds", statementTimeoutSeconds))
	if err != nil {
		return nil, err
	}

	// Tracing is an observability nicety, not a startup requirement — a
	// failure here must not take down the whole app, matching telemetry.Init's
	// own "never block startup" contract. Skipped entirely when telemetry
	// isn't actually exporting, so the plugin doesn't add a span-start/
	// context-wrap on every query for nothing.
	if telemetry.Enabled() {
		if err := configureTracing(db); err != nil {
			logging.WithField("error", err.Error()).Warn("Failed to configure database tracing, continuing without DB spans")
		}
	}

	// Get underlying SQL database for connection pool configuration
	sqlDB, err := db.DB()
	if err != nil {
		return nil, fmt.Errorf("failed to get database instance: %w", err)
	}

	// Configure connection pool for security and performance
	// Settings can be overridden via environment variables for production tuning

	// SetMaxIdleConns sets the maximum number of connections in the idle connection pool
	maxIdleConns := getEnvAsInt("DB_MAX_IDLE_CONNS", 10)
	sqlDB.SetMaxIdleConns(maxIdleConns)

	// SetMaxOpenConns sets the maximum number of open connections to the database
	// This prevents resource exhaustion attacks
	maxOpenConns := getEnvAsInt("DB_MAX_OPEN_CONNS", 100)
	sqlDB.SetMaxOpenConns(maxOpenConns)

	// SetConnMaxLifetime sets the maximum amount of time a connection may be reused
	// This helps with database connection rotation and security
	connMaxLifetimeMinutes := getEnvAsInt("DB_CONN_MAX_LIFETIME_MINUTES", 60)
	sqlDB.SetConnMaxLifetime(time.Duration(connMaxLifetimeMinutes) * time.Minute)

	// SetConnMaxIdleTime sets the maximum amount of time a connection may be idle
	connMaxIdleTimeMinutes := getEnvAsInt("DB_CONN_MAX_IDLE_TIME_MINUTES", 10)
	sqlDB.SetConnMaxIdleTime(time.Duration(connMaxIdleTimeMinutes) * time.Minute)

	logging.WithFields(map[string]interface{}{
		"max_idle_conns":            maxIdleConns,
		"max_open_conns":            maxOpenConns,
		"conn_max_lifetime_min":     connMaxLifetimeMinutes,
		"conn_max_idle_time_min":    connMaxIdleTimeMinutes,
		"statement_timeout_seconds": statementTimeoutSeconds,
	}).Info("Database connection established with pool configuration")

	return db, nil
}

// configureTracing registers the OTel GORM plugin so each query gets a child
// span under the request's trace. Query parameter values are intentionally
// excluded (WithoutQueryVariables) — this app stores volunteer/animal PII
// and query arguments must never leave the process as span attributes.
func configureTracing(db *gorm.DB) error {
	return db.Use(otelgorm.NewPlugin(otelgorm.WithoutQueryVariables()))
}

// getEnvAsInt retrieves an environment variable as an integer with a default value
func getEnvAsInt(key string, defaultValue int) int {
	if valueStr := os.Getenv(key); valueStr != "" {
		if value, err := strconv.Atoi(valueStr); err == nil && value > 0 {
			return value
		}
	}
	return defaultValue
}

// RunMigrations runs all database migrations
func RunMigrations(db *gorm.DB) error {
	logging.Info("Running database migrations...")

	// CRITICAL: Drop legacy single-column unique indexes BEFORE AutoMigrate
	// These old indexes conflict with the new composite indexes (group_id, name)
	// GORM AutoMigrate won't remove old indexes when index names change
	if err := dropLegacyIndexes(db); err != nil {
		logging.WithField("error", err.Error()).Warn("Failed to drop legacy indexes (may not exist)")
	}

	if err := excludePublicIDFromAutoMigrate(db); err != nil {
		return err
	}

	if err := addColumnsToBusyTables(db); err != nil {
		return err
	}

	err := db.AutoMigrate(
		&models.User{},
		&models.Group{},
		&models.UserGroup{},
		// Script must come before Animal so that the animal_scripts many2many
		// join table can be created with a valid FK to the scripts table.
		&models.Script{},
		&models.Animal{},
		&models.Update{},
		&models.Announcement{},
		&models.CommentTag{},
		&models.AnimalComment{},
		&models.CommentHistory{},
		&models.SiteSetting{},
		&models.Protocol{},
		&models.AnimalTag{},
		&models.UserSkillTag{},
		&models.AnimalImage{},
		&models.AnimalVideo{},
		&models.AnimalNameHistory{},
		&models.AnimalBQIncident{},
		&models.GroupDocument{},
		&models.APIToken{},
		&models.ShiftSlot{},
		&models.ShiftCoverageRequest{},
		&models.PendingScheduleChange{},
		&models.RateLimitCounter{},
		&models.LoginAttempt{},
		&models.MCPGrant{},
		&models.MCPToken{},
	)
	if err != nil {
		return fmt.Errorf("failed to run migrations: %w", err)
	}

	logging.Info("Migrations completed successfully")

	// Add users.public_id, give every user one and enforce it. Startup must not
	// continue with users that lack one.
	if err := migrateUserPublicIDs(db); err != nil {
		return err
	}

	// CRITICAL: Fix NULL group_ids and add NOT NULL constraint AFTER AutoMigrate
	// AutoMigrate never adds NOT NULL to an existing column, so a database from
	// before the constraint is fixed here. Does nothing once it is in place.
	if err := fixAndEnforceGroupIDConstraints(db); err != nil {
		logging.WithField("error", err.Error()).Warn("Failed to fix group_id constraints (may be first run)")
	}

	// Create custom indexes that GORM doesn't support via tags
	if err := createCustomIndexes(db); err != nil {
		logging.WithField("error", err.Error()).Warn("Failed to create custom indexes (may already exist)")
	}

	// Create default groups if they don't exist
	if err := createDefaultGroups(db); err != nil {
		return err
	}

	// Create default animal tags if they don't exist
	if err := createDefaultAnimalTags(db); err != nil {
		return err
	}

	// Create default comment tags if they don't exist
	if err := createDefaultCommentTags(db); err != nil {
		return err
	}

	// Create default site settings if they don't exist
	if err := createDefaultSiteSettings(db); err != nil {
		return err
	}

	// Backfill EstimatedBirthDate for existing animals that only have an integer Age
	if err := backfillEstimatedBirthDates(db); err != nil {
		logging.WithField("error", err.Error()).Warn("Failed to backfill estimated birth dates")
	}

	// Backfill is_edited for comments that were edited before the is_edited column was added
	if err := backfillIsEdited(db); err != nil {
		logging.WithField("error", err.Error()).Warn("Failed to backfill is_edited flag")
	}

	// Backfill notified_at for coverage requests that predate the digest sweep
	if err := backfillCoverageRequestNotifiedAt(db); err != nil {
		logging.WithField("error", err.Error()).Warn("Failed to backfill coverage request notified_at")
	}

	// Drop return_count column from animals table
	if err := dropReturnCount(db); err != nil {
		return fmt.Errorf("failed to drop return_count column: %w", err)
	}

	return nil
}

// upgradeLockTimeout is how long one attempt at an upgrade waits for its lock on
// a table. Other queries on the table queue behind the wait, so it is short, and
// the pause between attempts lets them through. Together the attempts outlast a
// transaction of about a minute and a half.
const (
	upgradeLockTimeout  = time.Second
	upgradeLockPause    = 2 * time.Second
	upgradeLockAttempts = 30
)

// retryUpgrade runs upgrade in a transaction that gives up on a lock after
// upgradeLockTimeout, and tries again until it gets it. Before each attempt it
// asks done whether there is anything left to do: ALTER TABLE takes an exclusive
// lock even when it changes nothing. what names the column in errors and logs.
func retryUpgrade(db *gorm.DB, what string, done func(*gorm.DB) (bool, error), upgrade func(*gorm.DB) error) error {
	for attempt := 1; ; attempt++ {
		ok, err := done(db)
		if err == nil && !ok {
			err = db.Transaction(func(tx *gorm.DB) error {
				if err := tx.Exec(fmt.Sprintf("SET LOCAL lock_timeout = '%dms'", upgradeLockTimeout.Milliseconds())).Error; err != nil {
					return fmt.Errorf("set lock timeout: %w", err)
				}
				return upgrade(tx)
			})
		}
		if err == nil {
			return nil
		}
		if !isLockTimeout(err) || attempt == upgradeLockAttempts {
			return fmt.Errorf("failed to migrate %s: %w", what, err)
		}
		logging.WithFields(map[string]interface{}{"attempt": attempt, "column": what}).Warn("The table is in use, retrying the migration")
		time.Sleep(upgradeLockPause)
	}
}

// newColumns are columns added to tables that are in use while a new version
// starts. Each must be exactly what AutoMigrate makes of its model field.
var newColumns = []struct {
	table, column string
	steps         []string
}{
	{"users", "token_version", []string{
		"ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version bigint NOT NULL DEFAULT 0",
	}},
	{"announcements", "group_id", []string{
		"ALTER TABLE announcements ADD COLUMN IF NOT EXISTS group_id bigint",
		"CREATE INDEX IF NOT EXISTS idx_announcements_group_id ON announcements(group_id)",
	}},
	{"animal_comments", "image_urls", []string{
		"ALTER TABLE animal_comments ADD COLUMN IF NOT EXISTS image_urls jsonb",
	}},
	{"comment_histories", "image_urls", []string{
		"ALTER TABLE comment_histories ADD COLUMN IF NOT EXISTS image_urls jsonb",
	}},
	{"animal_images", "upload_key", []string{
		"ALTER TABLE animal_images ADD COLUMN IF NOT EXISTS upload_key text",
		"CREATE UNIQUE INDEX IF NOT EXISTS idx_animal_images_upload_key ON animal_images(user_id, upload_key) WHERE deleted_at IS NULL",
	}},
}

// addColumnsToBusyTables adds newColumns to an existing Postgres database.
// AutoMigrate would too, but its ALTER TABLE waits for the lock without a limit
// of its own, and behind a long transaction such as a backup that blocks every
// query on the table. It runs before AutoMigrate, which then has nothing to add,
// and leaves tables that don't exist yet to it.
func addColumnsToBusyTables(db *gorm.DB) error {
	if db.Name() != "postgres" {
		return nil
	}
	for _, add := range newColumns {
		done := func(db *gorm.DB) (bool, error) {
			var ok bool
			err := db.Raw(`
				SELECT to_regclass(@table) IS NULL OR EXISTS (
					SELECT FROM pg_attribute
					WHERE attrelid = to_regclass(@table) AND attname = @column AND NOT attisdropped
				)`, map[string]interface{}{"table": add.table, "column": add.column}).Scan(&ok).Error
			return ok, err
		}
		err := retryUpgrade(db, add.table+"."+add.column, done, func(tx *gorm.DB) error {
			for _, step := range add.steps {
				if err := tx.Exec(step).Error; err != nil {
					return err
				}
			}
			return nil
		})
		if err != nil {
			return err
		}
	}
	return nil
}

// publicIDBackfillBatch is how many users one UPDATE of the backfill covers.
// The table is locked meanwhile, so a round trip per user would be slow.
const publicIDBackfillBatch = 1000

// excludePublicIDFromAutoMigrate leaves users.public_id on Postgres to
// migrateUserPublicIDs. AutoMigrate would drop the column's NOT NULL and
// default on every start, because the model tag can't declare them: SQLite,
// used in tests, has no gen_random_uuid(). On SQLite AutoMigrate still adds
// the column.
func excludePublicIDFromAutoMigrate(db *gorm.DB) error {
	if db.Name() != "postgres" {
		return nil
	}
	// The parsed schema is cached on db, so AutoMigrate sees this change.
	stmt := &gorm.Statement{DB: db}
	if err := stmt.Parse(&models.User{}); err != nil {
		return fmt.Errorf("failed to parse the user model: %w", err)
	}
	field := stmt.Schema.LookUpField("PublicID")
	if field == nil {
		return errors.New("the user model has no PublicID field")
	}
	field.IgnoreMigration = true
	return nil
}

// migrateUserPublicIDs makes sure users.public_id exists, is filled for every
// user (soft-deleted ones included, so they have one if restored) and is
// enforced. It runs after AutoMigrate has created the table.
//
// On Postgres it only reads the catalog once that is done: ALTER TABLE takes an
// exclusive lock even when it changes nothing, and behind a long transaction
// that would block every query on users at each start.
func migrateUserPublicIDs(db *gorm.DB) error {
	if db.Name() != "postgres" {
		if err := db.Transaction(backfillUserPublicIDs); err != nil {
			return fmt.Errorf("failed to migrate users.public_id: %w", err)
		}
		return nil
	}

	return retryUpgrade(db, "users.public_id", userPublicIDsEnforced, upgradeUserPublicIDs)
}

// userPublicIDsEnforced reports whether users.public_id has its NOT NULL,
// default and unique index. NOT NULL also means that every user has a value.
func userPublicIDsEnforced(db *gorm.DB) (bool, error) {
	var enforced bool
	err := db.Raw(`
		SELECT EXISTS (
			SELECT FROM pg_attribute a
			JOIN pg_index i ON i.indrelid = a.attrelid
			WHERE a.attrelid = to_regclass('users') AND a.attname = 'public_id'
				AND a.attnotnull AND a.atthasdef
				AND i.indexrelid = to_regclass('idx_users_public_id')
				AND i.indisunique AND i.indisvalid
		)
	`).Scan(&enforced).Error
	if err != nil {
		return false, fmt.Errorf("check column: %w", err)
	}
	return enforced, nil
}

// upgradeUserPublicIDs must run in a transaction (see retryUpgrade). Its first ALTER locks users
// until commit, so other app versions see either no column or a finished one,
// and replicas starting together take turns. Each step can be repeated.
func upgradeUserPublicIDs(tx *gorm.DB) error {
	for _, step := range []string{
		"ALTER TABLE users ADD COLUMN IF NOT EXISTS public_id uuid",
		// The previous app version keeps running during a deploy and inserts
		// users without a public_id; the default covers those.
		"ALTER TABLE users ALTER COLUMN public_id SET DEFAULT gen_random_uuid()",
	} {
		if err := tx.Exec(step).Error; err != nil {
			return fmt.Errorf("add column: %w", err)
		}
	}
	if err := backfillUserPublicIDs(tx); err != nil {
		return err
	}
	if err := tx.Exec("ALTER TABLE users ALTER COLUMN public_id SET NOT NULL").Error; err != nil {
		return fmt.Errorf("set not null: %w", err)
	}
	return nil
}

// backfillUserPublicIDs fills missing public_ids and adds the unique index.
func backfillUserPublicIDs(tx *gorm.DB) error {
	var userIDs []uint
	if err := tx.Raw("SELECT id FROM users WHERE public_id IS NULL").Scan(&userIDs).Error; err != nil {
		return fmt.Errorf("find users to backfill: %w", err)
	}
	// Postgres takes untyped parameters in VALUES as text; SQLite has no uuid type.
	row := "(?, ?)"
	if tx.Name() == "postgres" {
		row = "(?::bigint, ?::uuid)"
	}
	for batch := range slices.Chunk(userIDs, publicIDBackfillBatch) {
		values := make([]any, 0, 2*len(batch))
		for _, userID := range batch {
			publicID, err := uuid.NewRandom()
			if err != nil {
				return fmt.Errorf("generate id: %w", err)
			}
			values = append(values, userID, publicID)
		}
		// Raw SQL: the model field is create-only, and this must not touch
		// updated_at. column1 and column2 are what both databases call the
		// columns of VALUES.
		rows := strings.Repeat(row+", ", len(batch)-1) + row
		if err := tx.Exec("UPDATE users SET public_id = v.column2 FROM (VALUES "+rows+") AS v "+
			"WHERE users.id = v.column1 AND users.public_id IS NULL", values...).Error; err != nil {
			return fmt.Errorf("backfill users: %w", err)
		}
	}
	if len(userIDs) > 0 {
		logging.WithField("count", len(userIDs)).Info("Backfilled public_id for existing users")
	}
	if err := tx.Exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_public_id ON users(public_id)").Error; err != nil {
		return fmt.Errorf("create unique index: %w", err)
	}
	return nil
}

// isLockTimeout reports whether Postgres gave up waiting because of
// lock_timeout (SQLSTATE 55P03, lock_not_available).
func isLockTimeout(err error) bool {
	var pgErr interface{ SQLState() string }
	return errors.As(err, &pgErr) && pgErr.SQLState() == "55P03"
}

// fixAndEnforceGroupIDConstraints fixes NULL group_ids in tag tables and adds NOT NULL constraint
// This runs AFTER AutoMigrate to ensure the tables exist first
func fixAndEnforceGroupIDConstraints(db *gorm.DB) error {
	// Get or create a default group
	var groupID uint
	if err := db.Raw("SELECT id FROM groups ORDER BY id LIMIT 1").Scan(&groupID).Error; err != nil {
		logging.WithField("error", err.Error()).Warn("Failed to query for first group")
		return nil
	}

	// If no groups exist, create the default one
	if groupID == 0 {
		logging.Info("No groups exist, creating default group to assign to tag records")
		if err := db.Exec(`
			INSERT INTO groups (name, description, has_protocols, created_at, updated_at)
			VALUES ('modsquad', 'Behavior modification volunteers group', true, NOW(), NOW())
			ON CONFLICT (name) DO NOTHING
		`).Error; err != nil {
			logging.WithField("error", err.Error()).Warn("Failed to create default group")
			return nil
		}

		// Get the group ID again
		if err := db.Raw("SELECT id FROM groups WHERE name = 'modsquad' LIMIT 1").Scan(&groupID).Error; err != nil || groupID == 0 {
			logging.Warn("Still no group available after creation attempt")
			return nil
		}
	}

	// Fix animal_tags: set NULL values to the group ID, then add NOT NULL constraint
	if err := fixAndEnforceTableConstraint(db, "animal_tags", groupID); err != nil {
		logging.WithField("error", err.Error()).Warn("Failed to fix and enforce animal_tags constraint")
	}

	// Fix comment_tags: set NULL values to the group ID, then add NOT NULL constraint
	if err := fixAndEnforceTableConstraint(db, "comment_tags", groupID); err != nil {
		logging.WithField("error", err.Error()).Warn("Failed to fix and enforce comment_tags constraint")
	}

	return nil
}

// fixAndEnforceTableConstraint fixes NULL group_ids in a specific table and adds NOT NULL constraint
func fixAndEnforceTableConstraint(db *gorm.DB, tableName string, groupID uint) error {
	// Check if table and column exist
	var columnExists bool
	query := fmt.Sprintf(`
		SELECT EXISTS (
			SELECT FROM information_schema.columns
			WHERE table_name = '%s' AND column_name = 'group_id'
		)
	`, tableName)
	if err := db.Raw(query).Scan(&columnExists).Error; err != nil || !columnExists {
		return nil // Column doesn't exist yet
	}

	// Count NULL values
	var nullCount int64
	countQuery := fmt.Sprintf("SELECT COUNT(*) FROM %s WHERE group_id IS NULL", tableName)
	if err := db.Raw(countQuery).Scan(&nullCount).Error; err != nil {
		return nil
	}

	// Fix NULL values
	if nullCount > 0 {
		logging.WithFields(map[string]interface{}{
			"table": tableName,
			"count": nullCount,
		}).Info("Fixing NULL group_ids in table...")

		updateQuery := fmt.Sprintf("UPDATE %s SET group_id = ? WHERE group_id IS NULL", tableName)
		if result := db.Exec(updateQuery, groupID); result.Error != nil {
			return result.Error
		}
		logging.WithFields(map[string]interface{}{
			"table":        tableName,
			"rows_updated": nullCount,
			"group_id":     groupID,
		}).Info("Fixed NULL group_ids in table")
	}

	// Check if NOT NULL constraint already exists
	var constraintExists bool
	constraintQuery := fmt.Sprintf(`
		SELECT EXISTS (
			SELECT FROM information_schema.columns
			WHERE table_name = '%s' AND column_name = 'group_id' AND is_nullable = 'NO'
		)
	`, tableName)

	if err := db.Raw(constraintQuery).Scan(&constraintExists).Error; err == nil && constraintExists {
		logging.WithField("table", tableName).Debug("NOT NULL constraint already exists")
		return nil
	}

	// Add NOT NULL constraint using ALTER TABLE
	alterQuery := fmt.Sprintf("ALTER TABLE %s ALTER COLUMN group_id SET NOT NULL", tableName)
	if result := db.Exec(alterQuery); result.Error != nil {
		// Ignore errors if constraint already exists
		logging.WithFields(map[string]interface{}{
			"table": tableName,
			"error": result.Error.Error(),
		}).Debug("Error adding NOT NULL constraint (may already exist)")
		return nil
	}

	logging.WithField("table", tableName).Info("Added NOT NULL constraint to group_id")
	return nil
}

// dropLegacyIndexes drops old single-column unique indexes that conflict with new composite indexes
// These legacy indexes were created before the (group_id, name) composite unique constraint was added
// GORM AutoMigrate doesn't remove old indexes when index names change, so we must do it manually
func dropLegacyIndexes(db *gorm.DB) error {
	// These are hardcoded index names from our own schema history - not user input
	legacyIndexNames := []string{
		// Old index on animal_tags.name (should be replaced by idx_animal_tag_group_name)
		"idx_animal_tags_name",
		// Old index on comment_tags.name (should be replaced by idx_comment_tag_group_name)
		"idx_comment_tags_name",
		// Old non-partial unique index on user_skill_tags (replaced by idx_user_skill_tag_group_name_active)
		"idx_user_skill_tag_group_name",
	}

	for _, indexName := range legacyIndexNames {
		// Use PostgreSQL's quote_ident function for safe identifier quoting
		// This prevents SQL injection even though we control the index names
		dropQuery := "DROP INDEX IF EXISTS " + quoteIdentifier(indexName)
		if err := db.Exec(dropQuery).Error; err != nil {
			logging.WithFields(map[string]interface{}{
				"index": indexName,
				"error": err.Error(),
			}).Warn("Failed to drop legacy index (may not exist)")
		} else {
			logging.WithField("index", indexName).Debug("Attempted to drop legacy index (if existed)")
		}
	}

	return nil
}

// quoteIdentifier safely quotes a PostgreSQL identifier (table name, column name, index name)
// to prevent SQL injection. This follows PostgreSQL's identifier quoting rules.
func quoteIdentifier(name string) string {
	// PostgreSQL identifiers are quoted by doubling internal quotes and wrapping in quotes
	// Since our index names are hardcoded and don't contain quotes, this is straightforward
	return `"` + name + `"`
}

// addMissingColumns runs addSQL only if the table lacks one of the columns.
// ADD COLUMN IF NOT EXISTS takes an ACCESS EXCLUSIVE lock even when the column
// is there, and migrations run on every start, so without this check a restart
// could block all queries on the table behind a long transaction. addSQL still
// needs IF NOT EXISTS: another replica may add the columns after the check.
func addMissingColumns(db *gorm.DB, table, addSQL string, columns ...string) error {
	for _, column := range columns {
		if !db.Migrator().HasColumn(table, column) {
			return db.Exec(addSQL).Error
		}
	}
	return nil
}

// createCustomIndexes creates custom indexes that GORM doesn't support via struct tags
// This includes functional indexes and partial indexes for performance optimization
func createCustomIndexes(db *gorm.DB) error {
	// Functional index for case-insensitive username lookups
	// This enables efficient LOWER(username) queries for login and duplicate checks
	usernameIndexQuery := `
		CREATE INDEX IF NOT EXISTS idx_users_username_lower 
		ON users(LOWER(username))
	`
	if err := db.Exec(usernameIndexQuery).Error; err != nil {
		logging.WithField("error", err.Error()).Warn("Failed to create functional index on users.username")
	} else {
		logging.Info("Created functional index idx_users_username_lower")
	}

	// Functional index for case-insensitive animal name searches
	// This enables efficient LOWER(name) queries without table scans
	functionalIndexQuery := `
		CREATE INDEX IF NOT EXISTS idx_animals_name_lower 
		ON animals(LOWER(name))
	`
	if err := db.Exec(functionalIndexQuery).Error; err != nil {
		logging.WithField("error", err.Error()).Warn("Failed to create functional index on animals.name")
	} else {
		logging.Info("Created functional index idx_animals_name_lower")
	}

	// Partial index for profile pictures
	// This optimizes queries looking for profile pictures by only indexing rows where is_profile_picture = true
	partialIndexQuery := `
		CREATE INDEX IF NOT EXISTS idx_animal_images_profile_partial
		ON animal_images(animal_id, is_profile_picture)
		WHERE is_profile_picture = true
	`
	if err := db.Exec(partialIndexQuery).Error; err != nil {
		logging.WithField("error", err.Error()).Warn("Failed to create partial index on animal_images")
	} else {
		logging.Info("Created partial index idx_animal_images_profile_partial")
	}

	// Unique constraint on skill tag assignments to prevent duplicate assignments
	skillTagAssignmentIndexQuery := `
		CREATE UNIQUE INDEX IF NOT EXISTS idx_skill_tag_assignments_unique
		ON user_skill_tag_assignments (user_id, user_skill_tag_id)
	`
	if err := db.Exec(skillTagAssignmentIndexQuery).Error; err != nil {
		logging.WithField("error", err.Error()).Warn("Failed to create unique index on user_skill_tag_assignments")
	} else {
		logging.Info("Created unique index idx_skill_tag_assignments_unique")
	}

	// Partial unique index on user_skill_tags so soft-deleted tags don't block re-creation
	// with the same name in the same group.
	skillTagNameIndexQuery := `
		CREATE UNIQUE INDEX IF NOT EXISTS idx_user_skill_tag_group_name_active
		ON user_skill_tags (group_id, LOWER(name))
		WHERE deleted_at IS NULL
	`
	if err := db.Exec(skillTagNameIndexQuery).Error; err != nil {
		logging.WithField("error", err.Error()).Warn("Failed to create partial unique index on user_skill_tags")
	} else {
		logging.Info("Created partial unique index idx_user_skill_tag_group_name_active")
	}

	// pg_trgm powers trigram similarity matching. Only the extension and the
	// GIN index below are set up so far — it currently accelerates the
	// existing LOWER(name) LIKE '%...%' substring search in GetAnimals/
	// GetAllAnimals (a plain B-tree index can't serve a leading-wildcard
	// LIKE), but nothing yet queries via the actual %/similarity() fuzzy
	// operators, so true typo-tolerant matching ("Rax" surfacing "Rex")
	// isn't implemented yet — the infrastructure is just in place for it.
	trgmExtensionQuery := `CREATE EXTENSION IF NOT EXISTS pg_trgm`
	if err := db.Exec(trgmExtensionQuery).Error; err != nil {
		logging.WithField("error", err.Error()).Warn("Failed to create pg_trgm extension")
	} else {
		logging.Info("Ensured pg_trgm extension exists")
	}

	// Generated tsvector column for full-text keyword/phrase search over animals.
	// STORED + GENERATED ALWAYS means Postgres keeps it in sync on every
	// insert/update automatically — no application-level reindexing needed.
	//
	// CAUTION: unlike a plain ADD COLUMN, adding a STORED generated column is
	// NOT a metadata-only change — Postgres must compute and materialize the
	// value for every existing row, which rewrites the whole table under an
	// ACCESS EXCLUSIVE lock (blocking all reads and writes to it, including
	// from other already-running instances on a rolling deploy) for as long
	// as the rewrite takes. On a fresh/empty database this is instant; on any
	// deployment with a non-trivial amount of existing animal/comment data,
	// run this migration during a maintenance window rather than assuming it
	// applies silently in the background. The same caution applies to the
	// animal_comments.search_vector column below.
	animalSearchVectorQuery := `
		ALTER TABLE animals ADD COLUMN IF NOT EXISTS search_vector tsvector
		GENERATED ALWAYS AS (
			to_tsvector('english',
				coalesce(name, '') || ' ' ||
				coalesce(species, '') || ' ' ||
				coalesce(breed, '') || ' ' ||
				coalesce(description, '') || ' ' ||
				coalesce(trainer_notes, '')
			)
		) STORED
	`
	if err := addMissingColumns(db, "animals", animalSearchVectorQuery, "search_vector"); err != nil {
		logging.WithField("error", err.Error()).Warn("Failed to add search_vector column to animals")
	} else {
		logging.Info("Ensured animals.search_vector column exists")
	}

	animalSearchVectorIndexQuery := `
		CREATE INDEX IF NOT EXISTS idx_animals_search_vector ON animals USING GIN (search_vector)
	`
	if err := db.Exec(animalSearchVectorIndexQuery).Error; err != nil {
		logging.WithField("error", err.Error()).Warn("Failed to create GIN index on animals.search_vector")
	} else {
		logging.Info("Created GIN index idx_animals_search_vector")
	}

	// Trigram index on animal name for typo-tolerant/partial matching,
	// separate from the phrase-search vector above.
	animalNameTrgmIndexQuery := `
		CREATE INDEX IF NOT EXISTS idx_animals_name_trgm ON animals USING GIN (name gin_trgm_ops)
	`
	if err := db.Exec(animalNameTrgmIndexQuery).Error; err != nil {
		logging.WithField("error", err.Error()).Warn("Failed to create trigram index on animals.name")
	} else {
		logging.Info("Created trigram index idx_animals_name_trgm")
	}

	// Generated tsvector column for full-text keyword/phrase search over
	// comments. Same table-rewrite/ACCESS EXCLUSIVE lock caution as
	// animals.search_vector above applies here too.
	commentSearchVectorQuery := `
		ALTER TABLE animal_comments ADD COLUMN IF NOT EXISTS search_vector tsvector
		GENERATED ALWAYS AS (to_tsvector('english', coalesce(content, ''))) STORED
	`
	if err := addMissingColumns(db, "animal_comments", commentSearchVectorQuery, "search_vector"); err != nil {
		logging.WithField("error", err.Error()).Warn("Failed to add search_vector column to animal_comments")
	} else {
		logging.Info("Ensured animal_comments.search_vector column exists")
	}

	commentSearchVectorIndexQuery := `
		CREATE INDEX IF NOT EXISTS idx_animal_comments_search_vector ON animal_comments USING GIN (search_vector)
	`
	if err := db.Exec(commentSearchVectorIndexQuery).Error; err != nil {
		logging.WithField("error", err.Error()).Warn("Failed to create GIN index on animal_comments.search_vector")
	} else {
		logging.Info("Created GIN index idx_animal_comments_search_vector")
	}

	// pgvector powers the embedding columns/HNSW indexes below.
	vectorExtensionQuery := `CREATE EXTENSION IF NOT EXISTS vector`
	if err := db.Exec(vectorExtensionQuery).Error; err != nil {
		logging.WithField("error", err.Error()).Warn("Failed to create vector extension")
	} else {
		logging.Info("Ensured vector extension exists")
	}

	// Embedding columns for semantic (hybrid) search. Unlike search_vector
	// above, these can't be GENERATED columns — computing an embedding
	// requires an external API call, which Postgres generated columns can't
	// make. They're plain nullable columns populated by the application (see
	// internal/embedding's write-path goroutine and reconciliation sweep).
	// Deliberately not added to models.Animal/models.AnimalComment — see the
	// comment on the search_vector columns above for why (AutoMigrate runs
	// before this function, before the vector extension exists).
	//
	// Unlike the STORED generated tsvector columns above, adding a plain
	// nullable vector column is metadata-only — no table rewrite, so the
	// ACCESS EXCLUSIVE lock is brief and needs no maintenance window.
	animalEmbeddingColumnsQuery := fmt.Sprintf(`
		ALTER TABLE animals ADD COLUMN IF NOT EXISTS embedding vector(%d);
		ALTER TABLE animals ADD COLUMN IF NOT EXISTS embedding_updated_at timestamptz
	`, vectorEmbeddingDimension)
	if err := addMissingColumns(db, "animals", animalEmbeddingColumnsQuery, "embedding", "embedding_updated_at"); err != nil {
		logging.WithField("error", err.Error()).Warn("Failed to add embedding columns to animals (is the pgvector extension available?)")
	} else {
		logging.Info("Ensured animals.embedding/embedding_updated_at columns exist")
	}

	animalEmbeddingIndexQuery := `
		CREATE INDEX IF NOT EXISTS idx_animals_embedding ON animals USING hnsw (embedding vector_cosine_ops)
	`
	if err := db.Exec(animalEmbeddingIndexQuery).Error; err != nil {
		logging.WithField("error", err.Error()).Warn("Failed to create HNSW index on animals.embedding")
	} else {
		logging.Info("Created HNSW index idx_animals_embedding")
	}

	commentEmbeddingColumnsQuery := fmt.Sprintf(`
		ALTER TABLE animal_comments ADD COLUMN IF NOT EXISTS embedding vector(%d);
		ALTER TABLE animal_comments ADD COLUMN IF NOT EXISTS embedding_updated_at timestamptz
	`, vectorEmbeddingDimension)
	if err := addMissingColumns(db, "animal_comments", commentEmbeddingColumnsQuery, "embedding", "embedding_updated_at"); err != nil {
		logging.WithField("error", err.Error()).Warn("Failed to add embedding columns to animal_comments (is the pgvector extension available?)")
	} else {
		logging.Info("Ensured animal_comments.embedding/embedding_updated_at columns exist")
	}

	commentEmbeddingIndexQuery := `
		CREATE INDEX IF NOT EXISTS idx_animal_comments_embedding ON animal_comments USING hnsw (embedding vector_cosine_ops)
	`
	if err := db.Exec(commentEmbeddingIndexQuery).Error; err != nil {
		logging.WithField("error", err.Error()).Warn("Failed to create HNSW index on animal_comments.embedding")
	} else {
		logging.Info("Created HNSW index idx_animal_comments_embedding")
	}

	// updates never got a search_vector column in the original keyword-search
	// feature (it predates that feature), so this adds both keyword and
	// semantic search capability together, unlike animals/animal_comments
	// above which only needed the embedding half added.
	// Same table-rewrite/ACCESS EXCLUSIVE lock caution as animals.search_vector above applies here too.
	updateSearchVectorQuery := `
		ALTER TABLE updates ADD COLUMN IF NOT EXISTS search_vector tsvector
		GENERATED ALWAYS AS (
			to_tsvector('english', coalesce(title, '') || ' ' || coalesce(content, ''))
		) STORED
	`
	if err := addMissingColumns(db, "updates", updateSearchVectorQuery, "search_vector"); err != nil {
		logging.WithField("error", err.Error()).Warn("Failed to add search_vector column to updates")
	} else {
		logging.Info("Ensured updates.search_vector column exists")
	}

	updateSearchVectorIndexQuery := `
		CREATE INDEX IF NOT EXISTS idx_updates_search_vector ON updates USING GIN (search_vector)
	`
	if err := db.Exec(updateSearchVectorIndexQuery).Error; err != nil {
		logging.WithField("error", err.Error()).Warn("Failed to create GIN index on updates.search_vector")
	} else {
		logging.Info("Created GIN index idx_updates_search_vector")
	}

	updateEmbeddingColumnsQuery := fmt.Sprintf(`
		ALTER TABLE updates ADD COLUMN IF NOT EXISTS embedding vector(%d);
		ALTER TABLE updates ADD COLUMN IF NOT EXISTS embedding_updated_at timestamptz
	`, vectorEmbeddingDimension)
	if err := addMissingColumns(db, "updates", updateEmbeddingColumnsQuery, "embedding", "embedding_updated_at"); err != nil {
		logging.WithField("error", err.Error()).Warn("Failed to add embedding columns to updates (is the pgvector extension available?)")
	} else {
		logging.Info("Ensured updates.embedding/embedding_updated_at columns exist")
	}

	updateEmbeddingIndexQuery := `
		CREATE INDEX IF NOT EXISTS idx_updates_embedding ON updates USING hnsw (embedding vector_cosine_ops)
	`
	if err := db.Exec(updateEmbeddingIndexQuery).Error; err != nil {
		logging.WithField("error", err.Error()).Warn("Failed to create HNSW index on updates.embedding")
	} else {
		logging.Info("Created HNSW index idx_updates_embedding")
	}

	// Covers the activity feed's comment query (WHERE animal_id IN (...)
	// ORDER BY created_at DESC): the existing idx_comment_animal_created
	// index is (created_at, animal_id) - created_at leading, wrong order for
	// an animal_id IN-list filter, which is why Postgres wasn't using it for
	// that query. deleted_at is included so the soft-delete scope GORM
	// always appends (deleted_at IS NULL) can be satisfied from the same
	// index alongside the animal_id filter and created_at ordering.
	activityFeedCommentIndexQuery := `
		CREATE INDEX IF NOT EXISTS idx_animal_comments_animal_deleted_created
		ON animal_comments (animal_id, deleted_at, created_at DESC)
	`
	if err := db.Exec(activityFeedCommentIndexQuery).Error; err != nil {
		logging.WithField("error", err.Error()).Warn("Failed to create index idx_animal_comments_animal_deleted_created")
	} else {
		logging.Info("Created index idx_animal_comments_animal_deleted_created")
	}

	// Partial unique index backstopping the app-level check-then-create logic
	// in CreateCoverageRequest against a race under READ COMMITTED (Postgres
	// in production): a transaction alone doesn't make that check-then-insert
	// atomic, so two concurrent creates for the same (group, user, date,
	// hour) can both pass the app-level check and both insert. This index
	// rejects the second insert at the DB level as a last line of defense.
	// Scoped to non-cancelled rows so a cancelled request never blocks a
	// fresh one for the same slot.
	coverageRequestActiveUniqueIndexQuery := `
		CREATE UNIQUE INDEX IF NOT EXISTS idx_coverage_request_active_unique
		ON shift_coverage_requests (group_id, requested_by_user_id, date, hour)
		WHERE status <> 'cancelled'
	`
	if err := db.Exec(coverageRequestActiveUniqueIndexQuery).Error; err != nil {
		logging.WithField("error", err.Error()).Warn("Failed to create partial unique index on shift_coverage_requests")
	} else {
		logging.Info("Created partial unique index idx_coverage_request_active_unique")
	}

	// Partial unique index backstopping the app-level check-then-write logic
	// in ClaimCoverageRequest against a race between two concurrent claims by
	// the SAME user for two DIFFERENT open requests at the same (date, hour):
	// that check is a plain count-then-write across different rows (not a
	// conditional update gated on a single row's state, unlike the per-
	// request claim itself), so under READ COMMITTED (Postgres in
	// production) both claims can pass the check and both succeed. This
	// index rejects the second claim at the DB level as a last line of
	// defense. Scoped to claimed rows only, so an open or cancelled request
	// never counts against it.
	coverageRequestClaimedUniqueIndexQuery := `
		CREATE UNIQUE INDEX IF NOT EXISTS idx_coverage_request_claimed_unique
		ON shift_coverage_requests (claimed_by_user_id, date, hour)
		WHERE status = 'claimed'
	`
	if err := db.Exec(coverageRequestClaimedUniqueIndexQuery).Error; err != nil {
		logging.WithField("error", err.Error()).Warn("Failed to create partial unique index idx_coverage_request_claimed_unique")
	} else {
		logging.Info("Created partial unique index idx_coverage_request_claimed_unique")
	}

	logging.Info("Custom indexes creation completed")
	return nil
}

// embeddedResourceTables lists every table createCustomIndexes adds an
// embedding column and HNSW index to. VectorSchemaReady checks against this
// same list — rather than a second hardcoded literal — so adding or
// removing an embedded resource type only requires updating one place.
var embeddedResourceTables = []string{"animals", "animal_comments", "updates"}

// vectorEmbeddingIndexName returns the HNSW index name createCustomIndexes
// creates for table's embedding column, following the "idx_<table>_embedding"
// convention used throughout createCustomIndexes' embedding-index queries.
func vectorEmbeddingIndexName(table string) string {
	return "idx_" + table + "_embedding"
}

// quotedTableLiteralList renders tables as a comma-separated list of
// single-quoted SQL literals for an IN (...) clause. Safe via fmt.Sprintf
// only because every caller passes this package's own hardcoded table-name
// constants — never user input.
func quotedTableLiteralList(tables []string) string {
	quoted := make([]string, len(tables))
	for i, t := range tables {
		quoted[i] = "'" + t + "'"
	}
	return strings.Join(quoted, ", ")
}

// embeddedResourceColumns lists every column, alongside "embedding" itself,
// that the write path (PersistEmbedding) and reconciliation sweep depend on.
// embedding_updated_at holds the optimistic-concurrency/staleness timestamp
// both of those read and write — if it's missing while embedding exists
// (e.g. the two ALTER TABLE statements in createCustomIndexes' combined Exec
// call ever stop being atomic), semantic search would look "ready" here but
// fail the moment anything tries to persist or touch an embedding.
var embeddedResourceColumns = []string{"embedding", "embedding_updated_at"}

// VectorSchemaReady reports whether the pgvector extension, embedding
// columns, and HNSW indexes createCustomIndexes attempts to create actually
// exist. That creation is deliberately best-effort (warn-only, since some
// managed Postgres providers reject CREATE EXTENSION or CREATE INDEX ...
// USING hnsw), so nothing else in migration signals failure — callers use
// this to decide whether it's safe to enable semantic search, instead of
// discovering the gap as a query-time SQL error against a column that was
// never created, or as a silent unindexed full-table scan on every semantic
// query if only the index (and not the column) failed to create.
//
// Both checks are qualified to table_schema/schemaname = 'public': without
// it, a same-named table or index in another schema on the search_path (a
// shadow/template schema some migration tooling uses, for example) would
// inflate the counts and could make an incomplete public-schema setup look
// ready, or vice versa.
func VectorSchemaReady(db *gorm.DB) bool {
	wantColumns := len(embeddedResourceTables) * len(embeddedResourceColumns)
	wantIndexes := len(embeddedResourceTables)

	var columnCount int64
	columnQuery := fmt.Sprintf(`
		SELECT COUNT(*) FROM information_schema.columns
		WHERE table_schema = 'public'
		  AND table_name IN (%s)
		  AND column_name IN (%s)
	`, quotedTableLiteralList(embeddedResourceTables), quotedTableLiteralList(embeddedResourceColumns))
	if err := db.Raw(columnQuery).Scan(&columnCount).Error; err != nil {
		logging.WithField("error", err.Error()).Warn("Failed to check vector schema readiness (columns)")
		return false
	}
	if int(columnCount) != wantColumns {
		logMissingVectorSchema(db)
		return false
	}

	indexNames := make([]string, wantIndexes)
	for i, t := range embeddedResourceTables {
		indexNames[i] = vectorEmbeddingIndexName(t)
	}
	var indexCount int64
	indexQuery := fmt.Sprintf(`
		SELECT COUNT(*) FROM pg_indexes
		WHERE schemaname = 'public'
		  AND indexname IN (%s)
	`, quotedTableLiteralList(indexNames))
	if err := db.Raw(indexQuery).Scan(&indexCount).Error; err != nil {
		logging.WithField("error", err.Error()).Warn("Failed to check vector schema readiness (indexes)")
		return false
	}
	if int(indexCount) != wantIndexes {
		logMissingVectorSchema(db)
		return false
	}
	return true
}

// logMissingVectorSchema is called only once VectorSchemaReady has already
// determined the schema isn't fully ready. It re-checks each table/index
// individually so the startup log names exactly what's missing, instead of
// leaving the operator with only an aggregate count mismatch and no way to
// tell which of the three resource types' migration failed.
func logMissingVectorSchema(db *gorm.DB) {
	for _, table := range embeddedResourceTables {
		for _, column := range embeddedResourceColumns {
			var columnExists bool
			if err := db.Raw(`
				SELECT EXISTS (
					SELECT 1 FROM information_schema.columns
					WHERE table_schema = 'public' AND table_name = ? AND column_name = ?
				)
			`, table, column).Scan(&columnExists).Error; err == nil && !columnExists {
				logging.WithFields(map[string]interface{}{"table": table, "column": column}).Warn("Vector schema not ready: column missing")
			}
		}

		indexName := vectorEmbeddingIndexName(table)
		var indexExists bool
		if err := db.Raw(`
			SELECT EXISTS (
				SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = ?
			)
		`, indexName).Scan(&indexExists).Error; err == nil && !indexExists {
			logging.WithField("index", indexName).Warn("Vector schema not ready: HNSW index missing")
		}
	}
}

// createDefaultGroups gives a new, empty database its first group. Once there has
// been a group, even a deleted one, the groups are the site admins': they can
// rename or change this one too, and a restart must not undo that.
func createDefaultGroups(db *gorm.DB) error {
	var existing int64
	if err := db.Unscoped().Model(&models.Group{}).Count(&existing).Error; err != nil {
		return fmt.Errorf("failed to count groups: %w", err)
	}
	if existing > 0 {
		return nil
	}

	defaultGroups := []models.Group{
		{Name: "modsquad", Description: "Behavior modification volunteers group", HasProtocols: true},
	}

	for _, group := range defaultGroups {
		// Another replica can create it at the same moment.
		if err := db.Clauses(clause.OnConflict{
			Columns:   []clause.Column{{Name: "name"}},
			DoNothing: true,
		}).Create(&group).Error; err != nil {
			return fmt.Errorf("failed to ensure default group %s: %w", group.Name, err)
		}

		logging.WithFields(map[string]interface{}{
			"group_name":    group.Name,
			"has_protocols": group.HasProtocols,
		}).Debug("Ensured default group exists")
	}

	return nil
}

// createDefaultCommentTags creates the default comment tags for each group if they don't exist
func createDefaultCommentTags(db *gorm.DB) error {
	// Get all groups
	var groups []models.Group
	if err := db.Find(&groups).Error; err != nil {
		return fmt.Errorf("failed to fetch groups: %w", err)
	}

	defaultTagTemplates := []struct {
		Name     string
		Color    string
		IsSystem bool
	}{
		{Name: "behavior", Color: "#3b82f6", IsSystem: true},
		{Name: "medical", Color: "#ef4444", IsSystem: true},
	}

	for _, group := range groups {
		for _, template := range defaultTagTemplates {
			// Skip if any record exists for this group+name, including soft-deleted ones.
			// This ensures admin deletions are respected across server restarts.
			var count int64
			if err := db.Unscoped().Model(&models.CommentTag{}).
				Where("group_id = ? AND name = ?", group.ID, template.Name).
				Count(&count).Error; err != nil {
				return fmt.Errorf("failed to check existing comment tag %s for group %s: %w", template.Name, group.Name, err)
			}
			if count > 0 {
				continue
			}

			tag := models.CommentTag{
				GroupID:  group.ID,
				Name:     template.Name,
				Color:    template.Color,
				IsSystem: template.IsSystem,
			}
			// ON CONFLICT DO NOTHING handles the rare concurrent-migration race condition.
			if err := db.Clauses(clause.OnConflict{DoNothing: true}).Create(&tag).Error; err != nil {
				return fmt.Errorf("failed to ensure default comment tag %s for group %s: %w", template.Name, group.Name, err)
			}

			logging.WithFields(map[string]interface{}{
				"tag_name":   template.Name,
				"group_name": group.Name,
			}).Debug("Created default comment tag for group")
		}
	}

	return nil
}

// createDefaultAnimalTags creates the default animal tags for each group if they don't exist
func createDefaultAnimalTags(db *gorm.DB) error {
	// Get all groups
	var groups []models.Group
	if err := db.Find(&groups).Error; err != nil {
		return fmt.Errorf("failed to fetch groups: %w", err)
	}

	defaultTagTemplates := []struct {
		Name     string
		Category string
		Color    string
	}{
		// Behavior tags
		{Name: "resource guarding", Category: "behavior", Color: "#ef4444"},
		{Name: "shy", Category: "behavior", Color: "#a855f7"},
		{Name: "reactive", Category: "behavior", Color: "#f97316"},
		{Name: "friendly", Category: "behavior", Color: "#22c55e"},
		// Walker status tags (only these 3)
		{Name: "iso", Category: "walker_status", Color: "#ef4444"},
		{Name: "experienced only", Category: "walker_status", Color: "#8b5cf6"},
		{Name: "dual walker", Category: "walker_status", Color: "#06b6d4"},
	}

	for _, group := range groups {
		for _, template := range defaultTagTemplates {
			// Skip if any record exists for this group+name, including soft-deleted ones.
			// This ensures admin deletions are respected across server restarts.
			var count int64
			if err := db.Unscoped().Model(&models.AnimalTag{}).
				Where("group_id = ? AND name = ?", group.ID, template.Name).
				Count(&count).Error; err != nil {
				return fmt.Errorf("failed to check existing animal tag %s for group %s: %w", template.Name, group.Name, err)
			}
			if count > 0 {
				continue
			}

			tag := models.AnimalTag{
				GroupID:  group.ID,
				Name:     template.Name,
				Category: template.Category,
				Color:    template.Color,
			}
			// ON CONFLICT DO NOTHING handles the rare concurrent-migration race condition.
			if err := db.Clauses(clause.OnConflict{DoNothing: true}).Create(&tag).Error; err != nil {
				return fmt.Errorf("failed to ensure default animal tag %s for group %s: %w", template.Name, group.Name, err)
			}

			logging.WithFields(map[string]interface{}{
				"tag_name":   template.Name,
				"group_name": group.Name,
			}).Debug("Created default animal tag for group")
		}
	}

	return nil
}

// createDefaultSiteSettings creates the default site settings if they don't exist
func createDefaultSiteSettings(db *gorm.DB) error {
	defaultSettings := []models.SiteSetting{
		{
			Key:   "site_name",
			Value: models.DefaultSiteName,
		},
		{
			Key:   "site_short_name",
			Value: models.DefaultSiteShortName,
		},
		{
			Key:   "site_description",
			Value: models.DefaultSiteDescription,
		},
		{
			Key:   "hero_image_url",
			Value: "", // Empty by default - admin should upload an image
		},
		{
			// Seeded from SHELTER_TIMEZONE, else America/Chicago - the zone
			// the weekly reminder and effective dates used before this
			// setting existed. Admins change it in Site Settings.
			Key:   shelterclock.SettingKey,
			Value: shelterclock.DefaultZoneName(),
		},
	}

	for _, setting := range defaultSettings {
		var existing models.SiteSetting
		result := db.Where("key = ?", setting.Key).Limit(1).Find(&existing)
		if result.RowsAffected == 0 {
			if err := db.Create(&setting).Error; err != nil {
				return fmt.Errorf("failed to create default setting %s: %w", setting.Key, err)
			}
			logging.WithField("setting_key", setting.Key).Info("Created default site setting")
		}
	}

	return nil
}

// backfillIsEdited sets is_edited = true for comments whose updated_at differs from created_at,
// covering edits made before the is_edited column was introduced.
func backfillIsEdited(db *gorm.DB) error {
	result := db.Exec(`
		UPDATE animal_comments
		SET is_edited = true
		WHERE is_edited = false
		  AND created_at != updated_at
		  AND deleted_at IS NULL
	`)
	if result.Error != nil {
		return fmt.Errorf("failed to backfill is_edited: %w", result.Error)
	}
	if result.RowsAffected > 0 {
		logging.WithField("count", result.RowsAffected).Info("Backfilled is_edited flag for previously edited comments")
	}
	return nil
}

// coverageDigestBackfillMarker records that the one-time notified_at
// backfill below has already run, so it never runs a second time.
const coverageDigestBackfillMarker = models.InternalSettingPrefix + "coverage_digest_notified_at_backfilled"

// legacyCoverageDigestBackfillMarker is what the marker was called before it
// moved under InternalSettingPrefix. Honored so a database that already ran
// the backfill under the old key does not run it a second time - which would
// stamp whatever is pending at that moment and silently discard those
// announcements.
//
// Seeing this key also migrates the marker forward to the prefixed one, so
// dropping this constant later is safe: by then every database that had the
// legacy key carries the new one too. Do not drop it without confirming
// that - removing the check while a database still holds only the legacy key
// re-opens the backfill on that database.
const legacyCoverageDigestBackfillMarker = "coverage_digest_notified_at_backfilled"

// claimCoverageDigestBackfill atomically reserves the right to run the
// one-time backfill, returning true only for the caller that won it.
//
// A plain "does the marker exist? no? insert it" would let two replicas
// booting simultaneously both pass the check and both run the backfill, with
// the loser failing on the unique key. Insert-on-conflict-do-nothing makes
// the marker row itself the mutex: exactly one insert affects a row.
func claimCoverageDigestBackfill(db *gorm.DB) (bool, error) {
	var legacy int64
	if err := db.Model(&models.SiteSetting{}).
		Where("key = ?", legacyCoverageDigestBackfillMarker).Count(&legacy).Error; err != nil {
		return false, fmt.Errorf("failed to check legacy coverage digest backfill marker: %w", err)
	}
	if legacy > 0 {
		// Migrate the marker forward rather than just skipping. Leaving the
		// database on the legacy key alone would mean that dropping the
		// legacy constant - which the comment on it invites - silently
		// removes the gate on every database that took this path, re-running
		// the backfill and discarding whatever was pending. Writing the new
		// key here is what makes that cleanup safe.
		if err := db.Clauses(clause.OnConflict{DoNothing: true}).
			Create(&models.SiteSetting{Key: coverageDigestBackfillMarker, Value: "true"}).Error; err != nil {
			return false, fmt.Errorf("failed to migrate coverage digest backfill marker: %w", err)
		}
		return false, nil
	}

	result := db.Clauses(clause.OnConflict{DoNothing: true}).
		Create(&models.SiteSetting{Key: coverageDigestBackfillMarker, Value: "true"})
	if result.Error != nil {
		return false, fmt.Errorf("failed to claim coverage digest backfill: %w", result.Error)
	}
	return result.RowsAffected > 0, nil
}

// backfillCoverageRequestNotifiedAt stamps notified_at on coverage requests
// that predate the column, so the first coverage digest sweep after the
// deploy doesn't treat an already-announced backlog as unannounced and
// re-broadcast all of it.
//
// This MUST run exactly once in the lifetime of a database, which is why it
// is gated on a marker rather than on "notified_at IS NULL". That condition
// looks like "legacy row" but is actually the digest sweep's work queue:
// RunMigrations runs on every process start - every pod boot, every
// autoscale event, every `make seed` - so an ungated backfill would stamp
// every in-flight pending announcement as already sent, silently discarding
// it with nothing logged.
//
// The marker is claimed BEFORE the UPDATE, deliberately. Written afterwards,
// a failed marker write would leave the backfill ungated and the next boot
// would wipe whatever was pending by then. Claiming first inverts the
// failure into the harmless direction: the worst case becomes a legacy
// backlog that never gets stamped and is announced once.
func backfillCoverageRequestNotifiedAt(db *gorm.DB) error {
	claimed, err := claimCoverageDigestBackfill(db)
	if err != nil {
		return err
	}
	if !claimed {
		return nil // already run, or another replica is running it now
	}

	result := db.Exec(`
		UPDATE shift_coverage_requests
		SET notified_at = ?
		WHERE notified_at IS NULL
	`, time.Now())
	if result.Error != nil {
		return fmt.Errorf("failed to backfill coverage request notified_at: %w", result.Error)
	}
	if result.RowsAffected > 0 {
		logging.WithField("count", result.RowsAffected).Info("Backfilled notified_at for pre-existing coverage requests")
	}
	return nil
}

// backfillEstimatedBirthDates sets EstimatedBirthDate for animals that have an Age > 0
// but no EstimatedBirthDate. Uses today's date minus Age years, preserving current day-of-month.
// This is idempotent — only updates animals where estimated_birth_date IS NULL.
func backfillEstimatedBirthDates(db *gorm.DB) error {
	now := time.Now()
	result := db.Exec(`
		UPDATE animals
		SET estimated_birth_date = ?::timestamptz - (age * INTERVAL '1 year')
		WHERE estimated_birth_date IS NULL
		  AND age > 0
		  AND deleted_at IS NULL
	`, now)

	if result.Error != nil {
		return fmt.Errorf("failed to backfill estimated birth dates: %w", result.Error)
	}

	if result.RowsAffected > 0 {
		logging.WithField("count", result.RowsAffected).Info("Backfilled estimated birth dates for existing animals")
	}

	return nil
}

// dropReturnCount removes the return_count column from animals.
// Safe to call multiple times — no-ops if the column is already gone.
func dropReturnCount(db *gorm.DB) error {
	if db.Migrator().HasColumn(&models.Animal{}, "return_count") {
		return db.Migrator().DropColumn(&models.Animal{}, "return_count")
	}
	return nil
}
