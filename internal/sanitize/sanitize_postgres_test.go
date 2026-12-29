package sanitize

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
)

const testPassword = "a-password-for-the-tests"

func run(t *testing.T, db *gorm.DB) Files {
	t.Helper()
	files, err := Run(context.Background(), db, Options{TestPassword: testPassword})
	require.NoError(t, err)
	return files
}

func exec(t *testing.T, db *gorm.DB, sql string, args ...any) {
	t.Helper()
	require.NoError(t, db.Exec(sql, args...).Error, sql)
}

func text(t *testing.T, db *gorm.DB, sql string, args ...any) string {
	t.Helper()
	var s string
	require.NoError(t, db.Raw(sql, args...).Row().Scan(&s), sql)
	return s
}

// seedPrivate adds a volunteer, Dana O'Neil, with something in every feature.
// Everything somebody typed freely contains SECRET.
func seedPrivate(t *testing.T, db *gorm.DB) {
	t.Helper()
	const metadata = `{"session_goal":"SECRET goal","medical_notes":"SECRET pills","session_rating":4,"session_date":"2026-12-01"}`
	for _, sql := range []string{
		`INSERT INTO groups (id, name, description, groupme_bot_id, groupme_enabled) VALUES (900, 'cats-upstairs', 'SECRET group', 'SECRETbot', true)`,
		`INSERT INTO users (id, username, first_name, last_name, email, password, phone_number, reset_token, reset_token_lookup, setup_token, is_admin, public_id)
			VALUES (900, 'doneil', 'Dana', 'O''Neil', 'dana@shelter.org', 'SECREThash', '(316) 555-7788', 'SECRETreset', 'SECRETlookup', 'SECRETsetup', false, gen_random_uuid())`,
		`INSERT INTO user_groups (user_id, group_id, is_group_admin) VALUES (900, 900, true)`,
		`INSERT INTO api_tokens (user_id, name, token_hash, token_prefix, expires_at) VALUES (900, 'SECRET token', 'SECREThash', 'SECRETpre', now())`,
		`INSERT INTO mcp_grants (id, user_id, redirect_uri, code_challenge) VALUES (900, 900, 'https://SECRET', 'SECRET')`,
		`INSERT INTO mcp_tokens (grant_id, kind, token_hash, expires_at) VALUES (900, 'access', 'SECRET', now())`,
		`INSERT INTO animals (id, group_id, name, breed, description, trainer_notes, image_url, protocol_document_url, protocol_document_name, protocol_document_type,
				protocol_document_size, protocol_document_provider, protocol_document_blob_identifier, protocol_document_blob_extension)
			VALUES (900, 900, 'Biscuit', 'Beagle', 'SECRET description', 'SECRET trainer notes', '/api/images/11111111-1111-4111-8111-111111111111',
				'/api/documents/22222222-2222-4222-8222-222222222222', 'SECRET plan.pdf', 'application/pdf', 99, 'azure', '22222222-2222-4222-8222-222222222222.pdf', '.pdf')`,
		`INSERT INTO animal_comments (id, animal_id, user_id, content, metadata) VALUES (900, 900, 900, 'SECRET note from Dana O''Neil, dana@shelter.org', '` + metadata + `')`,
		`INSERT INTO comment_histories (id, comment_id, content, metadata, edited_by) VALUES (900, 900, 'SECRET before', '` + metadata + `', 900)`,
		`INSERT INTO updates (id, group_id, user_id, title, content) VALUES (900, 900, 900, 'SECRET title', 'SECRET update')`,
		`INSERT INTO announcements (id, user_id, title, content) VALUES (900, 900, 'SECRET title', 'SECRET announcement')`,
		`INSERT INTO animal_bq_incidents (id, animal_id, incident_details, start_date) VALUES (900, 900, 'SECRET bite', now())`,
		`INSERT INTO protocols (id, group_id, title, content) VALUES (900, 900, 'Leash basics', 'SECRET protocol')`,
		`INSERT INTO animal_images (id, animal_id, user_id, image_url, caption, storage_provider, blob_identifier, blob_extension, upload_key)
			VALUES (900, 900, 900, '/api/images/11111111-1111-4111-8111-111111111111', 'SECRET caption', 'azure', '11111111-1111-4111-8111-111111111111.jpg', '.jpg', 'SECRETkey')`,
		`INSERT INTO animal_videos (id, animal_id, user_id, video_url, thumbnail_url, caption, blob_identifier, thumbnail_blob_id)
			VALUES (900, 900, 900, '/api/videos/33333333-3333-4333-8333-333333333333', '/api/images/44444444-4444-4444-8444-444444444444', 'SECRET caption',
				'33333333-3333-4333-8333-333333333333.mp4', '44444444-4444-4444-8444-444444444444.jpg')`,
		`INSERT INTO group_documents (id, group_id, title, description, file_url, file_name, file_type, file_size, file_provider, file_data)
			VALUES (900, 900, 'Contact list', 'SECRET list', '/api/documents/55555555-5555-4555-8555-555555555555', 'SECRET phones.docx',
				'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 6, 'postgres', 'SECRET'::bytea)`,
		`INSERT INTO site_settings (key, value) VALUES ('old_webhook', 'https://SECRET')`,
	} {
		exec(t, db, sql)
	}
}

// textColumns returns every text and JSON column, as table and column.
func textColumns(t *testing.T, db *gorm.DB) (columns [][2]string) {
	t.Helper()
	rows, err := db.Raw(`SELECT table_name, column_name FROM information_schema.columns
		WHERE table_schema = 'public' AND data_type IN ('text', 'character varying', 'jsonb')`).Rows()
	require.NoError(t, err)
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var c [2]string
		require.NoError(t, rows.Scan(&c[0], &c[1]))
		columns = append(columns, c)
	}
	require.NoError(t, rows.Err())
	return columns
}

func requireNowhere(t *testing.T, db *gorm.DB, words ...string) {
	t.Helper()
	for _, c := range textColumns(t, db) {
		for _, word := range words {
			var n int64
			require.NoError(t, db.Raw(fmt.Sprintf(`SELECT count(*) FROM %q WHERE strpos(lower(%q::text), lower(?)) > 0`, c[0], c[1]), word).Scan(&n).Error)
			require.Zero(t, n, "%s is still in %s.%s", word, c[0], c[1])
		}
	}
}

func TestRunLeavesNothingPrivate(t *testing.T) {
	db := newTestDB(t)
	seedPrivate(t, db)
	run(t, db)

	requireNowhere(t, db, "SECRET", "O'Neil", "shelter.org", "555-7788")
	for _, table := range EmptiedTables {
		require.Equal(t, "0", text(t, db, "SELECT count(*)::text FROM "+table), table)
	}
	require.Equal(t, "false", text(t, db, "SELECT groupme_enabled::text FROM groups WHERE id = 900"))
	require.Equal(t, "true", text(t, db, "SELECT (groupme_bot_id IS NULL)::text FROM groups WHERE id = 900"))
	require.Equal(t, "0", text(t, db, "SELECT count(*)::text FROM group_documents WHERE position('SECRET'::bytea IN file_data) > 0"))
	require.Equal(t, "PK", text(t, db, "SELECT encode(substring(file_data FROM 1 FOR 2), 'escape') FROM group_documents WHERE id = 900"))
	require.Equal(t, "true", text(t, db, "SELECT (file_size = octet_length(file_data))::text FROM group_documents WHERE id = 900"))
	require.Equal(t, "document.docx", text(t, db, "SELECT file_name FROM group_documents WHERE id = 900"))
	require.Equal(t, "document.pdf", text(t, db, "SELECT protocol_document_name FROM animals WHERE id = 900"))
	require.Equal(t, "volunteer900@example.com", text(t, db, "SELECT email FROM users WHERE id = 900"))
}

func TestRunKeepsLinksAndCounts(t *testing.T) {
	db := newTestDB(t)
	seedPrivate(t, db)
	counts := func() map[string]string {
		n := map[string]string{}
		for table := range Rules {
			if table != "users" && table != "user_groups" && table != "site_settings" {
				n[table] = text(t, db, fmt.Sprintf("SELECT count(*)::text FROM %q", table))
			}
		}
		return n
	}
	before, users := counts(), text(t, db, "SELECT count(*)::text FROM users")
	run(t, db)

	require.Equal(t, before, counts())
	require.Equal(t, users, text(t, db, "SELECT (count(*) - 3)::text FROM users"))
	require.Equal(t, "900 900", text(t, db, "SELECT animal_id || ' ' || user_id FROM animal_comments WHERE id = 900"))
	require.Equal(t, "true", text(t, db, "SELECT is_group_admin::text FROM user_groups WHERE user_id = 900 AND group_id = 900"))
	require.Equal(t, "Biscuit /api/images/11111111-1111-4111-8111-111111111111", text(t, db, "SELECT name || ' ' || image_url FROM animals WHERE id = 900"))
	require.Equal(t, "4 2026-12-01", text(t, db, "SELECT concat(metadata->>'session_rating', ' ', metadata->>'session_date') FROM animal_comments WHERE id = 900"))
	require.NotEmpty(t, text(t, db, "SELECT value FROM site_settings WHERE key = 'site_name'"))
}

func TestRunSanitizesDeletedRows(t *testing.T) {
	db := newTestDB(t)
	seedPrivate(t, db)
	for _, table := range []string{"users", "animal_comments", "updates"} {
		exec(t, db, "UPDATE "+table+" SET deleted_at = now() WHERE id = 900")
	}
	run(t, db)
	requireNowhere(t, db, "SECRET", "O'Neil", "shelter.org")
}

func TestRunReplacesARealNameInAKeptField(t *testing.T) {
	db := newTestDB(t)
	seedPrivate(t, db)
	exec(t, db, "INSERT INTO protocols (id, group_id, title, content) VALUES (901, 900, 'Ask Dana O''Neil first', 'x')")
	run(t, db)
	requireNowhere(t, db, "O'Neil")
	require.NotEmpty(t, text(t, db, "SELECT title FROM protocols WHERE id = 901"))
	require.Equal(t, "Leash basics", text(t, db, "SELECT title FROM protocols WHERE id = 900"))
}

// Somebody's real username can be the one that an account before theirs gets.
func TestRunReplacesUsernamesThatLookMadeUp(t *testing.T) {
	db := newTestDB(t)
	seedPrivate(t, db)
	exec(t, db, `INSERT INTO users (id, username, email, password) VALUES
		(990, 'someone', 'a990@shelter.org', 'x'), (991, 'volunteer990', 'volunteer990@example.com', 'x'), (992, 'volunteer992', 'a992@shelter.org', 'x')`)
	run(t, db)
	for _, id := range []int{990, 991, 992} {
		require.Equal(t, fmt.Sprintf("volunteer%[1]d volunteer%[1]d@example.com", id), text(t, db, "SELECT username || ' ' || email FROM users WHERE id = ?", id))
	}
}

func TestRunRollsBackWhenTheFinalCheckFails(t *testing.T) {
	db := newTestDB(t)
	seedPrivate(t, db)
	exec(t, db, "UPDATE updates SET content = 'Thanks, Dana O''Neil' WHERE id = 900")
	Rules["updates"]["content"] = Keep
	t.Cleanup(func() { Rules["updates"]["content"] = FakeText })

	_, err := Run(context.Background(), db, Options{TestPassword: testPassword})
	require.ErrorContains(t, err, "updates.content id=900")
	require.NotContains(t, err.Error(), "Neil")
	require.Equal(t, "dana@shelter.org", text(t, db, "SELECT email FROM users WHERE id = 900"))
}

func TestRunStopsOnUnknownSessionDetails(t *testing.T) {
	db := newTestDB(t)
	seedPrivate(t, db)
	exec(t, db, `UPDATE animal_comments SET metadata = '{"phone":"SECRET"}' WHERE id = 900`)
	_, err := Run(context.Background(), db, Options{TestPassword: testPassword})
	require.ErrorContains(t, err, "phone")
	require.NotContains(t, err.Error(), "SECRET")
}

func TestTestLoginsWork(t *testing.T) {
	db := newTestDB(t)
	seedPrivate(t, db)
	run(t, db)

	for username, want := range map[string]string{
		"test-volunteer":  "7e570000-0000-4000-8000-000000000001 false false",
		"test-groupadmin": "7e570000-0000-4000-8000-000000000002 false true",
		"test-siteadmin":  "7e570000-0000-4000-8000-000000000003 true false",
	} {
		require.Equal(t, want, text(t, db, `SELECT concat_ws(' ', public_id, is_admin::text, ug.is_group_admin::text) FROM users
			JOIN user_groups ug ON ug.user_id = users.id JOIN groups g ON g.id = ug.group_id AND g.name = 'modsquad' WHERE username = ?`, username))
		require.Equal(t, "false", text(t, db, `SELECT ug.is_group_admin::text FROM users JOIN user_groups ug ON ug.user_id = users.id
			WHERE username = ? AND ug.group_id = 900`, username))
		hash := text(t, db, "SELECT password FROM users WHERE username = ?", username)
		require.NoError(t, bcrypt.CompareHashAndPassword([]byte(hash), []byte(testPassword)))
	}
	hash := text(t, db, "SELECT password FROM users WHERE id = 900")
	require.Error(t, bcrypt.CompareHashAndPassword([]byte(hash), []byte(testPassword)))
}

func TestRunRefusesAShortTestPassword(t *testing.T) {
	_, err := Run(context.Background(), nil, Options{TestPassword: "short"})
	require.ErrorContains(t, err, "20")
	_, err = Run(context.Background(), nil, Options{TestPassword: strings.Repeat("x", 73)})
	require.ErrorContains(t, err, "72")
}

func TestRunListsFiles(t *testing.T) {
	db := newTestDB(t)
	seedPrivate(t, db)
	// The file of a deleted photo is gone.
	exec(t, db, `INSERT INTO animal_images (user_id, image_url, storage_provider, blob_identifier, blob_extension, deleted_at)
		VALUES (900, '/api/images/x', 'azure', 'deleted', '.jpg', now())`)
	files := run(t, db)
	require.ElementsMatch(t, []string{
		"images/animals/11111111-1111-4111-8111-111111111111.jpg",
		"images/animals/33333333-3333-4333-8333-333333333333.mp4",
		"images/animals/44444444-4444-4444-8444-444444444444.jpg",
	}, files.Media)
	require.Equal(t, []Document{{Path: "documents/protocols/22222222-2222-4222-8222-222222222222.pdf", Sample: "pdf"}}, files.Documents)
}

// The rehearsal is worth nothing if the copy already has the new version's tables.
func TestRunDoesNotChangeTheTables(t *testing.T) {
	db := newTestDB(t)
	exec(t, db, "ALTER TABLE animal_images DROP COLUMN upload_key")
	schema := func() string {
		return text(t, db, `SELECT string_agg(concat_ws(' ', table_name, column_name, data_type, is_nullable, column_default), E'\n' ORDER BY table_name, column_name)
			FROM information_schema.columns WHERE table_schema = 'public'`)
	}
	before := schema()
	run(t, db)
	require.Equal(t, before, schema())
}
