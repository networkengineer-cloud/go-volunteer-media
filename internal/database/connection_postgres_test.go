package database

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// The time limit must hold on every connection of the pool, not only on the one
// that happened to be open first.
func TestInitialize_PostgresLimitsEveryConnection(t *testing.T) {
	openOwnTestDatabase(t)
	t.Setenv("DB_STATEMENT_TIMEOUT_SECONDS", "7")
	limited, err := Initialize()
	require.NoError(t, err)
	unlimited, err := open("statement_timeout=0 lock_timeout=" + migrationLockTimeout)
	require.NoError(t, err)

	sqlDB, err := limited.DB()
	require.NoError(t, err)
	defer func() { _ = sqlDB.Close() }()
	for range 3 {
		conn, err := sqlDB.Conn(t.Context())
		require.NoError(t, err)
		defer func() { _ = conn.Close() }()
		var limit string
		require.NoError(t, conn.QueryRowContext(t.Context(), "SHOW statement_timeout").Scan(&limit))
		assert.Equal(t, "7s", limit)
	}

	migrations, err := unlimited.DB()
	require.NoError(t, err)
	defer func() { _ = migrations.Close() }()
	var statement, lock string
	require.NoError(t, migrations.QueryRow("SELECT current_setting('statement_timeout'), current_setting('lock_timeout')").Scan(&statement, &lock))
	assert.Equal(t, "0", statement)
	assert.Equal(t, migrationLockTimeout, lock)
}
