package sanitize

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"hash/fnv"
	"path"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
)

// SamplePDF and SampleDOCX take the place of uploaded documents.
var (
	//go:embed samples/sample.pdf
	SamplePDF []byte
	//go:embed samples/sample.docx
	SampleDOCX []byte
)

type Options struct {
	TestPassword string // Of the test logins, 20 to 72 bytes
}

// Document is an uploaded document in blob storage, and the sample
// ("pdf" or "docx") that takes its place.
type Document struct {
	Path   string `json:"path"`
	Sample string `json:"sample"`
}

// Files are the blobs the sanitized copy refers to.
type Files struct {
	Media     []string   `json:"media"` // Photos and videos, which stay as they are
	Documents []Document `json:"documents"`
}

// keptSettings are the site settings that stay; any other could be a secret.
var keptSettings = []string{"site_name", "site_short_name", "site_description", "hero_image_url", "shelter_timezone"}

// testLogins are the same in every copy, so that their feature flags only need
// to be set once.
var testLogins = []struct {
	username, lastName, publicID string
	siteAdmin, groupAdmin        bool
}{
	{username: "test-volunteer", lastName: "Volunteer", publicID: "7e570000-0000-4000-8000-000000000001"},
	{username: "test-groupadmin", lastName: "Groupadmin", publicID: "7e570000-0000-4000-8000-000000000002", groupAdmin: true},
	{username: "test-siteadmin", lastName: "Siteadmin", publicID: "7e570000-0000-4000-8000-000000000003", siteAdmin: true},
}

// Run sanitizes the database, or leaves it as it was and returns an error.
// Errors name tables, columns and row ids, but never what is in them. It
// doesn't run migrations: the copy keeps production's tables.
func Run(ctx context.Context, db *gorm.DB, opts Options) (Files, error) {
	if n := len(opts.TestPassword); n < 20 || n > 72 {
		return Files{}, errors.New("the password of the test logins must have 20 to 72 bytes")
	}
	var files Files
	err := db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := CheckColumns(tx); err != nil {
			return err
		}
		s := sanitizer{tx: tx, real: newPersonal()}
		for _, step := range []func() error{s.readColumns, s.readPeople, s.empty, s.applyRules} {
			if err := step(); err != nil {
				return err
			}
		}
		if err := s.addTestLogins(opts.TestPassword); err != nil {
			return err
		}
		if err := s.finalCheck(); err != nil {
			return err
		}
		var err error
		files, err = s.files()
		return err
	})
	if err != nil {
		return Files{}, err
	}
	return files, nil
}

type column struct {
	TableName, ColumnName, DataType string
	Nullable                        bool
}

type sanitizer struct {
	tx     *gorm.DB
	real   *personal
	tables map[string][]column
}

func (s *sanitizer) readColumns() error {
	var all []column
	if err := s.tx.Raw(`SELECT table_name, column_name, data_type, is_nullable = 'YES' AS nullable
		FROM information_schema.columns WHERE table_schema = 'public' ORDER BY table_name, ordinal_position`).Scan(&all).Error; err != nil {
		return fmt.Errorf("failed to list columns: %w", err)
	}
	s.tables = map[string][]column{}
	for _, c := range all {
		s.tables[c.TableName] = append(s.tables[c.TableName], c)
	}
	return nil
}

func (s *sanitizer) readPeople() error {
	var users []struct{ FirstName, LastName, Username, Email, PhoneNumber string }
	if err := s.tx.Raw(`SELECT coalesce(first_name, '') AS first_name, coalesce(last_name, '') AS last_name, username, email,
		coalesce(phone_number, '') AS phone_number FROM users`).Scan(&users).Error; err != nil {
		return fmt.Errorf("failed to read users: %w", err)
	}
	for _, u := range users {
		s.real.add(u.FirstName, u.LastName, u.Username, u.Email, u.PhoneNumber)
	}
	return nil
}

func (s *sanitizer) empty() error {
	for _, table := range EmptiedTables {
		if _, ok := s.tables[table]; !ok {
			continue
		}
		if err := s.tx.Exec("DELETE FROM " + quote(table)).Error; err != nil {
			return fmt.Errorf("failed to empty %s: %w", table, err)
		}
	}
	if err := s.tx.Exec("DELETE FROM site_settings WHERE key NOT IN ?", keptSettings).Error; err != nil {
		return fmt.Errorf("failed to delete site settings: %w", err)
	}
	return nil
}

func (s *sanitizer) applyRules() error {
	for table, rules := range Rules {
		if err := s.applyToTable(table, rules); err != nil {
			return err
		}
	}
	return nil
}

// applyToTable changes whole columns first, and then row by row what depends on
// the row.
func (s *sanitizer) applyToTable(table string, rules map[string]Action) error {
	var whole, perRow []string
	for _, c := range s.tables[table] {
		name := quote(c.ColumnName)
		switch rules[c.ColumnName] {
		case Clear:
			whole = append(whole, name+" = "+emptyValue(c))
		case Off:
			whole = append(whole, name+" = false")
		case NewUUID:
			whole = append(whole, name+" = gen_random_uuid()")
		case NoPassword:
			whole = append(whole, name+" = '!'") // Not a bcrypt hash, so no password matches
		case KeepText, FakeText, FakeMetadata, Username, FirstName, LastName, Email, Phone, SampleName:
			perRow = append(perRow, c.ColumnName)
		}
	}
	if len(whole) > 0 {
		if err := s.tx.Exec("UPDATE " + quote(table) + " SET " + strings.Join(whole, ", ")).Error; err != nil {
			return fmt.Errorf("failed to clear columns of %s: %w", table, err)
		}
	}
	// Before the file names, which say what type of document it was.
	if err := s.replaceDocuments(table); err != nil {
		return err
	}
	if len(perRow) == 0 {
		return nil
	}

	selected := make([]string, len(perRow))
	for i, name := range perRow {
		selected[i] = quote(name) + "::text AS " + quote(name)
	}
	var rows []map[string]any
	if err := s.tx.Raw("SELECT id, " + strings.Join(selected, ", ") + " FROM " + quote(table)).Scan(&rows).Error; err != nil {
		return fmt.Errorf("failed to read %s: %w", table, err)
	}
	// These are unique, and somebody can already have the one that another row gets.
	for _, name := range perRow {
		if rules[name] != Username && rules[name] != Email {
			continue
		}
		if err := s.tx.Exec(fmt.Sprintf("UPDATE %[1]s SET %[2]s = gen_random_uuid()::text WHERE %[2]s <> ''", quote(table), quote(name))).Error; err != nil {
			return fmt.Errorf("failed to clear %s.%s: %w", table, name, err)
		}
	}
	for _, row := range rows {
		id, ok := row["id"].(int64)
		if !ok {
			return fmt.Errorf("%s has an id that isn't a number", table)
		}
		changes := map[string]any{}
		for _, name := range perRow {
			old, _ := row[name].(string)
			if old == "" {
				continue // NULL and empty stay what they are
			}
			value, err := s.newValue(rules[name], table, name, id, old)
			if err != nil {
				return fmt.Errorf("%s.%s id=%d: %w", table, name, id, err)
			}
			if value != old || rules[name] == Username || rules[name] == Email {
				changes[name] = value
			}
		}
		if len(changes) == 0 {
			continue
		}
		if err := s.tx.Table(table).Where("id = ?", id).UpdateColumns(changes).Error; err != nil {
			return fmt.Errorf("failed to change %s id=%d: %w", table, id, err)
		}
	}
	return nil
}

func (s *sanitizer) newValue(action Action, table, name string, id int64, old string) (string, error) {
	seed := seedFor(table, name, id)
	switch action {
	case KeepText:
		if !s.real.in(old) {
			return old, nil
		}
		return fakeText(seed, utf8.RuneCountInString(old)), nil
	case FakeText:
		return fakeText(seed, utf8.RuneCountInString(old)), nil
	case FakeMetadata:
		return fakeMetadata(seed, old)
	case Username:
		return fmt.Sprintf("volunteer%d", id), nil
	case Email:
		return fmt.Sprintf("volunteer%d@example.com", id), nil
	case FirstName:
		first, _ := fakePerson(id, s.real)
		return first, nil
	case LastName:
		_, last := fakePerson(id, s.real)
		return last, nil
	case Phone:
		return fmt.Sprintf("555-01%02d", id%100), nil
	case SampleName:
		return "document" + extension(old), nil
	default:
		return "", fmt.Errorf("no way to apply rule %d", action)
	}
}

func fakeMetadata(seed int64, old string) (string, error) {
	var details map[string]any
	if err := json.Unmarshal([]byte(old), &details); err != nil {
		return "", errors.New("session details that can't be read") // The error would quote them
	}
	if details == nil {
		return old, nil
	}
	for key, value := range details {
		switch key {
		case "session_goal", "session_outcome", "behavior_notes", "medical_notes", "other_notes":
			written, _ := value.(string)
			details[key] = fakeText(seed+int64(len(key)), utf8.RuneCountInString(written))
		case "session_rating", "session_date", "session_start_time", "session_end_time":
		default:
			return "", fmt.Errorf("decide in fakeMetadata what happens to %q", key)
		}
	}
	changed, err := json.Marshal(details)
	return string(changed), err
}

// documentTable is where a table keeps an uploaded document.
type documentTable struct{ name, data, size, mimeType, provider, identifier, extension string }

var documentTables = map[string]documentTable{
	"animals": {"protocol_document_name", "protocol_document_data", "protocol_document_size", "protocol_document_type",
		"protocol_document_provider", "protocol_document_blob_identifier", "protocol_document_blob_extension"},
	"scripts":         {"file_name", "file_data", "file_size", "file_type", "file_provider", "file_blob_identifier", "file_blob_extension"},
	"group_documents": {"file_name", "file_data", "file_size", "file_type", "file_provider", "file_blob_identifier", "file_blob_extension"},
}

// isDOCX is SQL for whether a row's document gets the Word sample. Everything
// else gets the PDF.
func (d documentTable) isDOCX() string {
	return fmt.Sprintf(`(lower(coalesce(%s, '')) LIKE '%%.docx' OR lower(coalesce(%s, '')) = '.docx'
		OR coalesce(%s, '') LIKE '%%wordprocessingml%%')`, d.name, d.extension, d.mimeType)
}

func (s *sanitizer) replaceDocuments(table string) error {
	d, ok := documentTables[table]
	if !ok {
		return nil
	}
	for _, sample := range []struct {
		condition string
		data      []byte
	}{{d.isDOCX(), SampleDOCX}, {"NOT " + d.isDOCX(), SamplePDF}} {
		sql := fmt.Sprintf(`UPDATE %[1]s SET %[2]s = CASE WHEN octet_length(%[2]s) > 0 THEN ?::bytea ELSE %[2]s END,
			%[3]s = CASE WHEN %[3]s > 0 THEN ? ELSE %[3]s END WHERE %[4]s`, quote(table), d.data, d.size, sample.condition)
		if err := s.tx.Exec(sql, sample.data, len(sample.data)).Error; err != nil {
			return fmt.Errorf("failed to replace the documents of %s: %w", table, err)
		}
	}
	return nil
}

func (s *sanitizer) addTestLogins(password string) error {
	hash, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
	if err != nil {
		return fmt.Errorf("failed to hash the password of the test logins: %w", err)
	}
	for _, login := range testLogins {
		if err := s.tx.Exec(`INSERT INTO users (created_at, updated_at, username, first_name, last_name, email, password, is_admin, public_id)
			VALUES (now(), now(), ?, 'Testlogin', ?, ?, ?, ?, ?)`, login.username, login.lastName, login.username+"@example.com",
			string(hash), login.siteAdmin, login.publicID).Error; err != nil {
			return fmt.Errorf("failed to add %s: %w", login.username, err)
		}
		if err := s.tx.Exec(`INSERT INTO user_groups (user_id, group_id, created_at, is_group_admin)
			SELECT u.id, g.id, now(), ? AND g.name = 'modsquad' FROM users u, groups g WHERE u.username = ? AND g.deleted_at IS NULL`,
			login.groupAdmin, login.username).Error; err != nil {
			return fmt.Errorf("failed to add the groups of %s: %w", login.username, err)
		}
	}
	return nil
}

// finalCheck looks for real people in everything that is left. The rules should
// have dealt with all of them, so whatever it finds is a mistake in the rules.
func (s *sanitizer) finalCheck() error {
	var found []string
	for table, columns := range s.tables {
		for _, c := range columns {
			if !slices.Contains([]string{"text", "character varying", "jsonb"}, c.DataType) || slices.Contains(EmptiedTables, table) {
				continue
			}
			var rows []struct {
				ID    int64
				Value string
			}
			if err := s.tx.Raw(fmt.Sprintf("SELECT id, %[1]s::text AS value FROM %[2]s WHERE %[1]s IS NOT NULL",
				quote(c.ColumnName), quote(table))).Scan(&rows).Error; err != nil {
				return fmt.Errorf("failed to check %s.%s: %w", table, c.ColumnName, err)
			}
			for _, row := range rows {
				if s.real.in(row.Value) {
					found = append(found, fmt.Sprintf("%s.%s id=%d", table, c.ColumnName, row.ID))
				}
			}
		}
	}
	if len(found) == 0 {
		return nil
	}
	slices.Sort(found)
	return fmt.Errorf("nothing was saved, because real names or contact details are left in %d places: %s",
		len(found), strings.Join(found[:min(len(found), 20)], ", "))
}

// files lists the blobs of rows that aren't deleted: deleting a photo or a
// document deletes its blob. An identifier includes the extension.
func (s *sanitizer) files() (Files, error) {
	files := Files{Media: []string{}, Documents: []Document{}}
	var media []string
	if err := s.tx.Raw(`
		SELECT blob_identifier FROM animal_images
			WHERE storage_provider = 'azure' AND blob_identifier <> '' AND deleted_at IS NULL
		UNION SELECT blob_identifier FROM animal_videos WHERE blob_identifier <> '' AND deleted_at IS NULL
		UNION SELECT thumbnail_blob_id FROM animal_videos WHERE thumbnail_blob_id <> '' AND deleted_at IS NULL
		ORDER BY 1`).Scan(&media).Error; err != nil {
		return files, fmt.Errorf("failed to list photos and videos: %w", err)
	}
	for _, name := range media {
		files.Media = append(files.Media, path.Join("images", "animals", name))
	}
	for table, d := range documentTables {
		var documents []struct {
			Name string
			Docx bool
		}
		if err := s.tx.Raw(fmt.Sprintf(`SELECT %[1]s AS name, %[2]s AS docx FROM %[3]s
			WHERE %[4]s = 'azure' AND %[1]s <> '' AND deleted_at IS NULL ORDER BY 1`,
			d.identifier, d.isDOCX(), quote(table), d.provider)).Scan(&documents).Error; err != nil {
			return files, fmt.Errorf("failed to list the documents of %s: %w", table, err)
		}
		for _, document := range documents {
			sample := "pdf"
			if document.Docx {
				sample = "docx"
			}
			files.Documents = append(files.Documents, Document{Path: path.Join("documents", "protocols", document.Name), Sample: sample})
		}
	}
	return files, nil
}

func quote(name string) string { return `"` + strings.ReplaceAll(name, `"`, `""`) + `"` }

func emptyValue(c column) string {
	switch {
	case c.Nullable:
		return "NULL"
	case c.DataType == "text", c.DataType == "character varying":
		return "''"
	case c.DataType == "boolean":
		return "false"
	default:
		return "0"
	}
}

var plainExtension = regexp.MustCompile(`^\.[a-z0-9]{1,5}$`)

// extension returns the file type of name, unless it is something else after a dot.
func extension(name string) string {
	if ext := strings.ToLower(path.Ext(name)); plainExtension.MatchString(ext) {
		return ext
	}
	return ""
}

func seedFor(table, column string, id int64) int64 {
	h := fnv.New64a()
	_, _ = fmt.Fprintf(h, "%s.%s.%d", table, column, id)
	return int64(h.Sum64()) // #nosec G115 -- any number is as good
}
