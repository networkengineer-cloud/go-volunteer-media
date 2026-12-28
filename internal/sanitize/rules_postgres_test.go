package sanitize

import (
	"testing"

	"github.com/stretchr/testify/require"
)

// Fails when someone adds a column without deciding what happens to it in a
// sanitized copy: add it to Rules.
func TestRulesCoverEveryColumn(t *testing.T) {
	require.NoError(t, CheckColumns(newTestDB(t)))
}

func TestCheckColumnsStopsOnUnknownColumnsAndTables(t *testing.T) {
	db := newTestDB(t)
	require.NoError(t, db.Exec("ALTER TABLE users ADD COLUMN home_address text").Error)
	require.NoError(t, db.Exec("CREATE TABLE volunteer_notes (body text)").Error)
	err := CheckColumns(db)
	require.ErrorContains(t, err, "users.home_address")
	require.ErrorContains(t, err, "volunteer_notes.body")
}

// Prod can be behind main, so a column that isn't there yet is fine.
func TestCheckColumnsAllowsMissingColumns(t *testing.T) {
	db := newTestDB(t)
	require.NoError(t, db.Exec("ALTER TABLE animal_images DROP COLUMN upload_key").Error)
	require.NoError(t, CheckColumns(db))
}

// Text that is kept has to be KeepText, or nobody looks for real names in it.
func TestNoTextColumnIsPlainKeep(t *testing.T) {
	db := newTestDB(t)
	var columns []struct{ TableName, ColumnName string }
	require.NoError(t, db.Raw(`SELECT table_name, column_name FROM information_schema.columns
		WHERE table_schema = 'public' AND data_type IN ('text', 'character varying')`).Scan(&columns).Error)
	require.NotEmpty(t, columns)
	for _, c := range columns {
		if action, ok := Rules[c.TableName][c.ColumnName]; ok {
			require.NotEqual(t, Keep, action, "%s.%s", c.TableName, c.ColumnName)
		}
	}
}
