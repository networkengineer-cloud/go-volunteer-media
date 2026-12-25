package database

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// The upgrade to a version with newColumns, while something like a backup has
// read the tables. It must wait without failing and without holding up other
// queries for long, and AutoMigrate must have nothing left to alter.
func TestRunMigrations_PostgresAddsColumnsDuringLongRead(t *testing.T) {
	for _, add := range newColumns {
		t.Run(add.table+"."+add.column, func(t *testing.T) {
			db := openScratchPostgres(t)
			require.NoError(t, RunMigrations(db))
			type definition struct{ DataType, IsNullable, ColumnDefault, Indexes string }
			defined := func() (d definition) {
				require.NoError(t, db.Raw(`
					SELECT data_type, is_nullable, coalesce(column_default, '') AS column_default,
						(SELECT coalesce(string_agg(indexdef, '; ' ORDER BY indexdef), '') FROM pg_indexes
						 WHERE tablename = @table AND indexdef LIKE '%(' || @column || ')') AS indexes
					FROM information_schema.columns WHERE table_name = @table AND column_name = @column`,
					map[string]any{"table": add.table, "column": add.column}).Scan(&d).Error)
				return d
			}
			// This database is new, so AutoMigrate made the column.
			byAutoMigrate := defined()
			require.NotEmpty(t, byAutoMigrate.DataType)
			require.NoError(t, db.Exec("ALTER TABLE "+add.table+" DROP COLUMN "+add.column).Error)
			alterations := recordAlterations(t, db)

			backup := db.Begin()
			require.NoError(t, backup.Error)
			defer backup.Rollback()
			var count int64
			require.NoError(t, backup.Table(add.table).Count(&count).Error)

			upgrading := openDatabaseTestPostgres(t)
			done := make(chan error, 1)
			go func() { done <- RunMigrations(upgrading) }()

			// Longer than one attempt, so that the upgrade has to retry.
			var slowest time.Duration
			for end := time.Now().Add(2*upgradeLockTimeout + upgradeLockPause); time.Now().Before(end); time.Sleep(20 * time.Millisecond) {
				start := time.Now()
				ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
				err := db.WithContext(ctx).Table(add.table).Count(&count).Error
				cancel()
				require.NoError(t, err, "a read was held up by the upgrade")
				slowest = max(slowest, time.Since(start))
			}
			assert.Less(t, slowest, upgradeLockTimeout+2*time.Second, "other reads must not queue for long")
			assert.Greater(t, slowest, upgradeLockTimeout/4, "the upgrade never waited for the lock, so this tested nothing")
			select {
			case err := <-done:
				t.Fatalf("the upgrade ended while the lock was held: %v", err)
			default:
			}

			require.NoError(t, backup.Rollback().Error)
			require.NoError(t, <-done)
			assert.Equal(t, byAutoMigrate, defined())
			var statements []string
			for _, a := range alterations() {
				statements = append(statements, a.Statement)
			}
			assert.Equal(t, add.steps[:1], statements, "only the step with a lock timeout may alter a table")
		})
	}
}
