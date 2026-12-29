// Package sanitize turns a restored copy of the production database into one
// that is safe to test with: the same rows and links, but no real people, no
// secrets and nothing anyone wrote.
package sanitize

import (
	"fmt"
	"slices"
	"strings"

	"gorm.io/gorm"
)

// Action is what happens to a column.
type Action int

const (
	Keep         Action = iota + 1 // Not text, and says nothing about a person
	KeepText                       // Kept, except a value that names a real person
	FakeText                       // Made-up text of about the same length
	FakeMetadata                   // A session report's details: FakeText for each text in it
	Username
	FirstName
	LastName
	Email
	Phone
	NoPassword // Nobody can sign in with it
	NewUUID
	Clear      // NULL, or empty or zero where NULL isn't allowed
	Off        // false
	SampleName // An uploaded document's file name, contents and size
	SampleData
	SampleSize
	Generated // Postgres computes it
)

// EmptiedTables lose all their rows: they hold sign-ins and nothing else.
// Tables come before the ones they refer to.
var EmptiedTables = []string{"mcp_tokens", "mcp_grants", "api_tokens", "login_attempts", "rate_limit_counters"}

// Rules has every column of every other table. A column that is missing here
// stops the sanitizer, so that new ones can't leak by being forgotten.
var Rules = map[string]map[string]Action{
	"users": columns(map[Action]string{
		Keep: "id created_at updated_at deleted_at is_admin hide_email hide_phone_number default_group_id " +
			"requires_password_setup token_version email_notifications_enabled show_length_of_stay",
		Username: "username", FirstName: "first_name", LastName: "last_name", Email: "email", Phone: "phone_number",
		NoPassword: "password", NewUUID: "public_id",
		Clear: "reset_token reset_token_lookup reset_token_expiry setup_token setup_token_lookup setup_token_expiry " +
			"failed_login_attempts locked_until last_login",
	}),
	"groups": columns(map[Action]string{
		Keep:     "id created_at updated_at deleted_at has_protocols scheduling_enabled weekly_coverage_reminder_enabled",
		KeepText: "name image_url hero_image_url",
		FakeText: "description",
		Clear:    "groupme_bot_id",
		Off:      "groupme_enabled",
	}),
	"user_groups": columns(map[Action]string{Keep: "user_id group_id created_at is_group_admin"}),
	"animals": columns(map[Action]string{
		Keep: "id created_at updated_at deleted_at group_id age estimated_birth_date arrival_date foster_start_date " +
			"quarantine_start_date quarantine_end_date quarantine_approval_date archived_date last_status_change " +
			"is_returned protocol_document_user_id",
		KeepText: "name species breed image_url status quarantine_approval_status protocol_document_url " +
			"protocol_document_type protocol_document_provider protocol_document_blob_identifier protocol_document_blob_extension",
		FakeText:   "description trainer_notes quarantine_incident_details",
		SampleName: "protocol_document_name",
		SampleData: "protocol_document_data",
		SampleSize: "protocol_document_size",
		Clear:      "embedding embedding_updated_at",
		Generated:  "search_vector",
	}),
	"animal_comments": columns(map[Action]string{
		Keep:         "id created_at updated_at deleted_at animal_id user_id image_urls is_edited",
		KeepText:     "image_url",
		FakeText:     "content",
		FakeMetadata: "metadata",
		Clear:        "embedding embedding_updated_at",
		Generated:    "search_vector",
	}),
	"comment_histories": columns(map[Action]string{
		Keep:         "id created_at comment_id image_urls edited_by",
		KeepText:     "image_url",
		FakeText:     "content",
		FakeMetadata: "metadata",
	}),
	"updates": columns(map[Action]string{
		Keep:      "id created_at updated_at deleted_at group_id user_id send_email send_group_me",
		KeepText:  "image_url",
		FakeText:  "title content",
		Clear:     "embedding embedding_updated_at",
		Generated: "search_vector",
	}),
	"announcements": columns(map[Action]string{
		Keep:     "id created_at updated_at deleted_at user_id group_id send_email send_group_me",
		FakeText: "title content",
	}),
	"animal_images": columns(map[Action]string{
		Keep: "id created_at updated_at deleted_at animal_id user_id image_data is_profile_picture width height file_size",
		KeepText: "image_url mime_type storage_provider blob_identifier " +
			"blob_extension",
		FakeText: "caption",
		Clear:    "upload_key",
	}),
	"animal_videos": columns(map[Action]string{
		Keep:     "id created_at updated_at deleted_at animal_id user_id duration_seconds file_size",
		KeepText: "video_url thumbnail_url mime_type blob_identifier thumbnail_blob_id",
		FakeText: "caption",
	}),
	"animal_name_histories": columns(map[Action]string{
		Keep:     "id created_at animal_id changed_by",
		KeepText: "old_name new_name",
	}),
	"animal_bq_incidents": columns(map[Action]string{
		Keep:     "id created_at animal_id start_date end_date",
		FakeText: "incident_details",
	}),
	"protocols": columns(map[Action]string{
		Keep:     "id created_at updated_at deleted_at group_id order_index",
		KeepText: "title image_url",
		FakeText: "content",
	}),
	"scripts":         documentColumns,
	"group_documents": documentColumns,
	"animal_tags": columns(map[Action]string{
		Keep:     "id created_at updated_at deleted_at group_id",
		KeepText: "name category color",
	}),
	"comment_tags": columns(map[Action]string{
		Keep:     "id created_at updated_at deleted_at group_id is_system",
		KeepText: "name color",
	}),
	"user_skill_tags": columns(map[Action]string{
		Keep:     "id created_at updated_at deleted_at group_id",
		KeepText: "name color",
	}),
	"animal_animal_tags":         columns(map[Action]string{Keep: "animal_id animal_tag_id"}),
	"animal_comment_tags":        columns(map[Action]string{Keep: "animal_comment_id comment_tag_id"}),
	"animal_scripts":             columns(map[Action]string{Keep: "animal_id script_id"}),
	"user_skill_tag_assignments": columns(map[Action]string{Keep: "user_id user_skill_tag_id"}),
	"shift_slots": columns(map[Action]string{
		Keep:     "id created_at updated_at user_id group_id day_of_week hour",
		KeepText: "cadence",
	}),
	"shift_coverage_requests": columns(map[Action]string{
		Keep: "id created_at updated_at group_id requested_by_user_id date hour claimed_by_user_id claimed_at " +
			"notified_at",
		KeepText: "status priority",
	}),
	"pending_schedule_changes": columns(map[Action]string{
		Keep:     "id created_at updated_at user_id group_id effective_date created_by_user_id",
		KeepText: "added removed",
	}),
	"site_settings": columns(map[Action]string{
		Keep:     "id created_at updated_at",
		KeepText: "key value",
	}),
}

// documentColumns are those of scripts and group documents, which are alike.
var documentColumns = columns(map[Action]string{
	Keep:       "id created_at updated_at deleted_at group_id order_index file_uploaded_by_user_id",
	KeepText:   "title file_url file_type file_provider file_blob_identifier file_blob_extension",
	FakeText:   "description",
	SampleName: "file_name",
	SampleData: "file_data",
	SampleSize: "file_size",
})

// columns turns lists of names, separated by spaces, into one action a column.
func columns(byAction map[Action]string) map[string]Action {
	rules := map[string]Action{}
	for action, names := range byAction {
		for name := range strings.FieldsSeq(names) {
			if _, twice := rules[name]; twice {
				panic("sanitize: two rules for column " + name)
			}
			rules[name] = action
		}
	}
	return rules
}

// CheckColumns returns an error that names every column without a rule. A rule
// for a column that doesn't exist is fine: production can be behind the code.
func CheckColumns(db *gorm.DB) error {
	var found []struct{ TableName, ColumnName string }
	if err := db.Raw(`SELECT table_name, column_name FROM information_schema.columns
		WHERE table_schema = 'public' ORDER BY table_name, column_name`).Scan(&found).Error; err != nil {
		return fmt.Errorf("failed to list columns: %w", err)
	}
	var unknown []string
	for _, c := range found {
		if slices.Contains(EmptiedTables, c.TableName) {
			continue
		}
		if _, ok := Rules[c.TableName][c.ColumnName]; !ok {
			unknown = append(unknown, c.TableName+"."+c.ColumnName)
		}
	}
	if len(unknown) > 0 {
		return fmt.Errorf("decide in internal/sanitize/rules.go what happens to: %s", strings.Join(unknown, ", "))
	}
	return nil
}
