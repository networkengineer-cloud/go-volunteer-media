package models

import (
	"database/sql/driver"
	"encoding/json"
	"fmt"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

// Default site settings values - used by database migrations and as fallbacks
const (
	DefaultSiteName        = "MyHAWS"
	DefaultSiteShortName   = "MyHAWS"
	DefaultSiteDescription = "MyHAWS Volunteer Portal - Internal volunteer management system"
)

// User represents a user in the system.
//
// As JSON it is only an Author, whatever the tags below say: most responses
// that contain a User only name who wrote or uploaded something, and the rest
// must not reach other volunteers by accident. A response that is meant to
// carry more (an account, a members list) copies the fields it needs into a
// type of its own, applying HideEmail and HidePhoneNumber where they matter.
type User struct {
	ID uint `gorm:"primaryKey" json:"id"`
	// PublicID is the random identifier to use for a user outside the app,
	// where the sequential ID would leak. Set once on create and never updated.
	// On Postgres the database package's migrateUserPublicIDs manages the
	// column with its NOT NULL, default and unique index, not AutoMigrate, so
	// changing the type here doesn't change the column. A pointer, so a query
	// that doesn't select it yields nil rather than an all-zero UUID.
	PublicID              *uuid.UUID     `gorm:"type:uuid;<-:create" json:"public_id,omitempty"`
	CreatedAt             time.Time      `json:"created_at"`
	UpdatedAt             time.Time      `json:"updated_at"`
	DeletedAt             gorm.DeletedAt `gorm:"index" json:"-"`
	Username              string         `gorm:"uniqueIndex;not null" json:"username"`
	FirstName             string         `gorm:"default:''" json:"first_name"`
	LastName              string         `gorm:"default:''" json:"last_name"`
	Email                 string         `gorm:"uniqueIndex;not null" json:"email"`
	Password              string         `gorm:"not null" json:"-"`
	IsAdmin               bool           `gorm:"default:false" json:"is_admin"`
	PhoneNumber           string         `gorm:"default:''" json:"phone_number"`
	HideEmail             bool           `gorm:"default:false" json:"hide_email"`        // User can hide email from non-admins
	HidePhoneNumber       bool           `gorm:"default:false" json:"hide_phone_number"` // User can hide phone from non-admins
	DefaultGroupID        *uint          `gorm:"index" json:"default_group_id"`
	Groups                []Group        `gorm:"many2many:user_groups;" json:"groups,omitempty"`
	SkillTags             []UserSkillTag `gorm:"many2many:user_skill_tag_assignments;" json:"skill_tags,omitempty"`
	FailedLoginAttempts   int            `gorm:"default:0" json:"-"` // The column is no longer kept up to date: fillLoginLockouts sets the field from LoginAttempt
	LockedUntil           *time.Time     `json:"-"`                  // As FailedLoginAttempts
	LastLogin             *time.Time     `json:"-"`
	ResetToken            string         `json:"-"`
	ResetTokenExpiry      *time.Time     `json:"-"`
	ResetTokenLookup      string         `gorm:"index;default:''" json:"-"` // Plaintext prefix for indexed token lookup
	SetupToken            string         `json:"-"`                         // Separate field for initial password setup (invite flow)
	SetupTokenExpiry      *time.Time     `json:"-"`
	SetupTokenLookup      string         `gorm:"index;default:''" json:"-"` // Plaintext prefix for indexed token lookup
	RequiresPasswordSetup bool           `gorm:"default:false" json:"-"`    // Flag to prevent login before password setup
	// TokenVersion is copied into every JWT issued to the user, and a JWT with
	// another version is refused. Raising it, as every password change does,
	// signs the user out everywhere.
	TokenVersion              uint `gorm:"not null;default:0" json:"-"`
	EmailNotificationsEnabled bool `gorm:"default:false" json:"email_notifications_enabled"`
	ShowLengthOfStay          bool `gorm:"default:false" json:"show_length_of_stay"`
}

// Author is a user as shown on something they wrote, uploaded, requested or
// claimed: enough to name them and link to their profile. Any member of the
// group can see it, so it holds no contact details, roles or settings.
type Author struct {
	ID        uint       `json:"id"`
	PublicID  *uuid.UUID `json:"public_id,omitempty"`
	Username  string     `json:"username"`
	FirstName string     `json:"first_name"`
	LastName  string     `json:"last_name"`
}

// AsAuthor returns the user as an Author, or nil if there is no user.
func (u *User) AsAuthor() *Author {
	if u == nil {
		return nil
	}
	return &Author{ID: u.ID, PublicID: u.PublicID, Username: u.Username, FirstName: u.FirstName, LastName: u.LastName}
}

// MarshalJSON writes the user as an Author. See User.
func (u User) MarshalJSON() ([]byte, error) {
	return json.Marshal(u.AsAuthor())
}

// BeforeCreate gives every new user a PublicID unless one is already set.
func (u *User) BeforeCreate(_ *gorm.DB) error {
	if u.PublicID != nil && *u.PublicID != uuid.Nil {
		return nil
	}
	id, err := uuid.NewRandom()
	if err != nil {
		return fmt.Errorf("failed to generate user public id: %w", err)
	}
	u.PublicID = &id
	return nil
}

// APIToken represents a personal access token that authenticates API
// requests as its owning User. Presence of DeletedAt (soft-delete) means the
// token has been revoked.
type APIToken struct {
	ID          uint           `gorm:"primaryKey" json:"id"`
	CreatedAt   time.Time      `json:"created_at"`
	UpdatedAt   time.Time      `json:"updated_at"`
	DeletedAt   gorm.DeletedAt `gorm:"index" json:"-"`
	UserID      uint           `gorm:"index;not null" json:"user_id"`
	Name        string         `gorm:"not null" json:"name"`
	TokenHash   string         `gorm:"uniqueIndex;not null" json:"-"`
	TokenPrefix string         `gorm:"not null" json:"token_prefix"`
	ExpiresAt   time.Time      `gorm:"not null" json:"expires_at"`
	LastUsedAt  *time.Time     `json:"last_used_at"`
}

// Group represents a volunteer group (dogs, cats, modsquad, etc.)
type Group struct {
	ID                uint           `gorm:"primaryKey" json:"id"`
	CreatedAt         time.Time      `json:"created_at"`
	UpdatedAt         time.Time      `json:"updated_at"`
	DeletedAt         gorm.DeletedAt `gorm:"index" json:"-"`
	Name              string         `gorm:"uniqueIndex;not null" json:"name"`
	Description       string         `json:"description"`
	ImageURL          string         `json:"image_url"`
	HeroImageURL      string         `json:"hero_image_url"`
	HasProtocols      bool           `gorm:"column:has_protocols;default:false" json:"has_protocols"`           // Enable protocols feature for this group
	SchedulingEnabled bool           `gorm:"column:scheduling_enabled;default:false" json:"scheduling_enabled"` // Enable volunteer shift scheduling feature for this group
	// WeeklyCoverageReminderEnabled opts the group into the Sunday email of
	// the coming week's open coverage requests (handlers/schedule_weekly_reminder.go).
	// Only takes effect while SchedulingEnabled is also on and the
	// WEEKLY_COVERAGE_REMINDER_ENABLED / SCHEDULE_EMAIL_NOTIFICATIONS_ENABLED env flags are set.
	WeeklyCoverageReminderEnabled bool            `gorm:"column:weekly_coverage_reminder_enabled;default:false" json:"weekly_coverage_reminder_enabled"`
	GroupMeBotID                  string          `gorm:"column:groupme_bot_id" json:"-"`                              // GroupMe Bot ID — omitted from API responses; exposed via adminGroupResponse only
	GroupMeEnabled                bool            `gorm:"column:groupme_enabled;default:false" json:"groupme_enabled"` // Enable GroupMe integration for this group
	Users                         []User          `gorm:"many2many:user_groups;" json:"users,omitempty"`
	Animals                       []Animal        `gorm:"foreignKey:GroupID" json:"animals,omitempty"`
	Updates                       []Update        `gorm:"foreignKey:GroupID" json:"updates,omitempty"`
	Protocols                     []Protocol      `gorm:"foreignKey:GroupID" json:"protocols,omitempty"`
	Scripts                       []Script        `gorm:"foreignKey:GroupID" json:"scripts,omitempty"`
	Documents                     []GroupDocument `gorm:"foreignKey:GroupID" json:"documents,omitempty"`
}

// Animal represents an animal in a group
type Animal struct {
	ID                             uint                `gorm:"primaryKey" json:"id"`
	CreatedAt                      time.Time           `json:"created_at"`
	UpdatedAt                      time.Time           `json:"updated_at"`
	DeletedAt                      gorm.DeletedAt      `gorm:"index" json:"-"`
	GroupID                        uint                `gorm:"not null;index:idx_animal_group_status" json:"group_id"`
	Name                           string              `gorm:"not null" json:"name"`
	Species                        string              `json:"species"`
	Breed                          string              `json:"breed"`
	Age                            int                 `json:"age"`
	EstimatedBirthDate             *time.Time          `json:"estimated_birth_date"` // Estimated date of birth for real-time age calculation
	Description                    string              `json:"description"`
	TrainerNotes                   string              `json:"trainer_notes"` // Optional notes for trainer meetings
	ImageURL                       string              `json:"image_url"`
	Status                         string              `gorm:"default:'available';index:idx_animal_group_status" json:"status"` // available, foster, bite_quarantine, under_vet_care, under_behavior_mod, archived
	ArrivalDate                    *time.Time          `json:"arrival_date"`                                                    // When animal first became available
	FosterStartDate                *time.Time          `json:"foster_start_date"`                                               // When animal went to foster
	QuarantineStartDate            *time.Time          `json:"quarantine_start_date"`                                           // When bite quarantine started
	QuarantineEndDate              *time.Time          `json:"quarantine_end_date"`                                             // Computed default (start + 10 days, weekend-adjusted), or manually overridden by staff
	QuarantineApprovalStatus       string              `gorm:"default:'requested'" json:"quarantine_approval_status"`           // Bite quarantine permission: "requested" (default), "granted", or "" (legacy — displayed as Not Requested)
	QuarantineApprovalDate         *time.Time          `json:"quarantine_approval_date"`                                        // When approval status last changed (nil when not requested)
	QuarantineIncidentDetails      string              `json:"quarantine_incident_details"`                                     // Bite incident context; set on entering BQ, cleared on leaving. Shown atop the detail page.
	ArchivedDate                   *time.Time          `json:"archived_date"`                                                   // When animal was archived
	LastStatusChange               *time.Time          `json:"last_status_change"`                                              // Timestamp of last status change
	IsReturned                     bool                `gorm:"default:false" json:"is_returned"`                                // Manually set by admins to indicate this animal was previously adopted and returned
	ProtocolDocumentURL            string              `json:"protocol_document_url"`                                           // URL to protocol document (PDF/DOCX)
	ProtocolDocumentName           string              `json:"protocol_document_name"`                                          // Original filename of protocol document
	ProtocolDocumentData           []byte              `gorm:"type:bytea" json:"-"`                                             // Binary data of protocol document (null when using Azure)
	ProtocolDocumentType           string              `json:"protocol_document_type"`                                          // MIME type of protocol document
	ProtocolDocumentSize           int                 `json:"protocol_document_size"`                                          // Size in bytes
	ProtocolDocumentUserID         *uint               `json:"protocol_document_user_id"`                                       // User who uploaded the protocol document
	ProtocolDocumentProvider       string              `gorm:"default:'postgres'" json:"-"`                                     // Storage backend: "postgres" or "azure"
	ProtocolDocumentBlobIdentifier string              `json:"-"`                                                               // Azure blob identifier (UUID with extension)
	ProtocolDocumentBlobExtension  string              `json:"-"`                                                               // File extension (e.g., ".pdf", ".docx") for blob storage
	Tags                           []AnimalTag         `gorm:"many2many:animal_animal_tags;" json:"tags,omitempty"`             // Tags associated with this animal
	NameHistory                    []AnimalNameHistory `gorm:"foreignKey:AnimalID" json:"name_history,omitempty"`               // History of name changes for this animal
	BQIncidents                    []AnimalBQIncident  `gorm:"foreignKey:AnimalID" json:"bq_incidents,omitempty"`               // Bite-quarantine incidents for this animal
	Images                         []AnimalImage       `gorm:"foreignKey:AnimalID" json:"images,omitempty"`                     // Images uploaded for this animal
	Scripts                        []Script            `gorm:"many2many:animal_scripts;" json:"scripts,omitempty"`              // Scripts linked to this animal's protocol
}

// AgeDisplay computes the animal's age in years and months from EstimatedBirthDate.
// Falls back to (Age, 0) when EstimatedBirthDate is nil.
func (a *Animal) AgeDisplay() (years int, months int) {
	return a.ageAt(time.Now())
}

// ageAt is AgeDisplay as of now, which tests set to a fixed date.
func (a *Animal) ageAt(now time.Time) (years int, months int) {
	if a.EstimatedBirthDate == nil {
		return a.Age, 0
	}
	bd := *a.EstimatedBirthDate
	years = now.Year() - bd.Year()
	months = int(now.Month()) - int(bd.Month())
	if now.Day() < bd.Day() {
		months--
	}
	if months < 0 {
		years--
		months += 12
	}
	if years < 0 {
		years = 0
		months = 0
	}
	return years, months
}

// AgeYearsFromBirthDate computes whole years from EstimatedBirthDate for backward compatibility.
func (a *Animal) AgeYearsFromBirthDate() int {
	y, _ := a.AgeDisplay()
	return y
}

// calendarDaysSince returns the number of calendar days between t and now,
// comparing dates rather than raw hours to avoid DST skew.
// Returns 0 for future timestamps.
func calendarDaysSince(t time.Time) int {
	now := time.Now().UTC()
	t = t.UTC()
	y1, m1, d1 := t.Date()
	y2, m2, d2 := now.Date()
	start := time.Date(y1, m1, d1, 0, 0, 0, 0, time.UTC)
	end := time.Date(y2, m2, d2, 0, 0, 0, 0, time.UTC)
	days := int(end.Sub(start).Hours() / 24)
	if days < 0 {
		return 0
	}
	return days
}

// LengthOfStay returns the number of days since the animal's arrival date
func (a *Animal) LengthOfStay() int {
	if a.ArrivalDate == nil {
		return 0
	}
	return calendarDaysSince(*a.ArrivalDate)
}

// CurrentStatusDuration returns the number of days since the last status change
func (a *Animal) CurrentStatusDuration() int {
	if a.LastStatusChange == nil {
		return 0
	}
	return calendarDaysSince(*a.LastStatusChange)
}

// ComputeQuarantineEndDate calculates the default 10-day bite quarantine end date from a
// start date. The quarantine cannot end on Saturday or Sunday, so it adjusts forward to
// Monday. Returns nil when start is nil. This produces the *default* QuarantineEndDate
// value — staff can override the stored field afterward.
func ComputeQuarantineEndDate(start *time.Time) *time.Time {
	if start == nil {
		return nil
	}

	// Calculate 10 days from start date
	endDate := start.AddDate(0, 0, 10)

	// Check if end date falls on weekend and adjust to next Monday
	for endDate.Weekday() == time.Saturday || endDate.Weekday() == time.Sunday {
		endDate = endDate.AddDate(0, 0, 1)
	}

	return &endDate
}

// Update represents a post/update in a group
type Update struct {
	ID          uint           `gorm:"primaryKey" json:"id"`
	CreatedAt   time.Time      `gorm:"index:idx_update_group_created" json:"created_at"`
	UpdatedAt   time.Time      `json:"updated_at"`
	DeletedAt   gorm.DeletedAt `gorm:"index" json:"-"`
	GroupID     uint           `gorm:"not null;index:idx_update_group_created" json:"group_id"`
	UserID      uint           `gorm:"not null;index" json:"user_id"`
	Title       string         `gorm:"not null" json:"title"`
	Content     string         `gorm:"not null" json:"content"`
	ImageURL    string         `json:"image_url"`
	SendEmail   bool           `gorm:"default:false" json:"send_email"` // Whether it was also emailed when it was posted
	SendGroupMe bool           `gorm:"default:false" json:"send_groupme"`
	User        User           `gorm:"foreignKey:UserID" json:"user,omitempty"`
}

// Announcement represents a site-wide announcement/update
type Announcement struct {
	ID          uint           `gorm:"primaryKey" json:"id"`
	CreatedAt   time.Time      `gorm:"index:idx_announcement_created" json:"created_at"`
	UpdatedAt   time.Time      `json:"updated_at"`
	DeletedAt   gorm.DeletedAt `gorm:"index" json:"-"`
	UserID      uint           `gorm:"not null;index" json:"user_id"`
	GroupID     *uint          `gorm:"index" json:"group_id,omitempty"` // Only that group may see it; nil means the whole site
	Title       string         `gorm:"not null" json:"title"`
	Content     string         `gorm:"not null" json:"content"`
	SendEmail   bool           `gorm:"default:false" json:"send_email"`
	SendGroupMe bool           `gorm:"default:false" json:"send_groupme"`
	User        User           `gorm:"foreignKey:UserID" json:"user,omitempty"`
}

// AnimalComment represents a comment on an animal (social media style)
type AnimalComment struct {
	ID        uint             `gorm:"primaryKey" json:"id"`
	CreatedAt time.Time        `gorm:"index:idx_comment_animal_created" json:"created_at"`
	UpdatedAt time.Time        `json:"updated_at"`
	DeletedAt gorm.DeletedAt   `gorm:"index" json:"-"`
	AnimalID  uint             `gorm:"not null;index:idx_comment_animal_created" json:"animal_id"`
	UserID    uint             `gorm:"not null;index" json:"user_id"`
	Content   string           `gorm:"not null" json:"content"`
	ImageURL  string           `json:"image_url"` // Always the first image, for clients that show one
	ImageURLs ImageList        `gorm:"type:jsonb" json:"image_urls,omitempty"`
	IsEdited  bool             `gorm:"default:false" json:"is_edited"`
	Metadata  *SessionMetadata `gorm:"type:jsonb" json:"metadata,omitempty"`
	Tags      []CommentTag     `gorm:"many2many:animal_comment_tags;" json:"tags,omitempty"`
	User      User             `gorm:"foreignKey:UserID" json:"user,omitempty"`
}

// NonDeletedAnimalCommentsQuery scopes a query to AnimalComment rows whose
// parent animal is not soft-deleted. GORM's soft-delete scope only
// auto-applies to the query's primary model (animal_comments) — the joined
// animals table needs this explicit check, or comments on a deleted animal
// leak through. Shared by internal/handlers/search.go and
// internal/embedding/sweep.go (which can't import each other) so the two
// call sites can't drift out of sync with each other.
func NonDeletedAnimalCommentsQuery(db *gorm.DB) *gorm.DB {
	return db.Model(&AnimalComment{}).
		Joins("JOIN animals ON animals.id = animal_comments.animal_id").
		Where("animals.deleted_at IS NULL")
}

// NonDeletedGroupAnimalsQuery scopes a query to Animal rows whose parent
// group is not soft-deleted. GORM's soft-delete scope only auto-applies to
// the query's primary model (animals) — DeleteGroup soft-deletes only the
// Group row with no cascade to its animals, so without this join an
// animal under a deleted group is never itself soft-deleted and stays
// perpetually visible (e.g. to the reconciliation sweep, which would
// otherwise re-embed it forever).
func NonDeletedGroupAnimalsQuery(db *gorm.DB) *gorm.DB {
	return db.Model(&Animal{}).
		Joins("JOIN groups ON groups.id = animals.group_id").
		Where("groups.deleted_at IS NULL")
}

// NonDeletedGroupUpdatesQuery mirrors NonDeletedGroupAnimalsQuery for updates.
func NonDeletedGroupUpdatesQuery(db *gorm.DB) *gorm.DB {
	return db.Model(&Update{}).
		Joins("JOIN groups ON groups.id = updates.group_id").
		Where("groups.deleted_at IS NULL")
}

// CommentHistory stores the history of comment edits
// Each entry is a snapshot of a previous version of the comment
type CommentHistory struct {
	ID        uint             `gorm:"primaryKey" json:"id"`
	CreatedAt time.Time        `gorm:"index:idx_comment_history_comment" json:"created_at"`
	CommentID uint             `gorm:"not null;index:idx_comment_history_comment" json:"comment_id"`
	Content   string           `gorm:"not null" json:"content"`
	ImageURL  string           `json:"image_url"`
	ImageURLs ImageList        `gorm:"type:jsonb" json:"image_urls,omitempty"`
	Metadata  *SessionMetadata `gorm:"type:jsonb" json:"metadata,omitempty"`
	EditedBy  uint             `gorm:"not null" json:"edited_by"` // User who authored this historical version
	User      User             `gorm:"foreignKey:EditedBy" json:"user,omitempty"`
}

// ImageList is every image of a note that has more than one, in order. It is
// NULL otherwise: the image_url column already says it all.
type ImageList []string

// Scan implements sql.Scanner. Postgres gives bytes, SQLite a string.
func (l *ImageList) Scan(value interface{}) error {
	*l = nil
	switch v := value.(type) {
	case nil:
		return nil
	case []byte:
		return json.Unmarshal(v, l)
	case string:
		return json.Unmarshal([]byte(v), l)
	default:
		return fmt.Errorf("cannot read an image list from %T", value)
	}
}

// Value implements driver.Valuer. It returns text rather than bytes, so that
// SQLite can search it.
func (l ImageList) Value() (driver.Value, error) {
	if len(l) == 0 {
		return nil, nil
	}
	b, err := json.Marshal([]string(l))
	return string(b), err
}

// SessionMetadata stores structured session report data
type SessionMetadata struct {
	SessionGoal      string `json:"session_goal,omitempty"`
	SessionOutcome   string `json:"session_outcome,omitempty"`
	BehaviorNotes    string `json:"behavior_notes,omitempty"`
	MedicalNotes     string `json:"medical_notes,omitempty"`
	SessionRating    int    `json:"session_rating,omitempty"` // 1-5 (Poor, Fair, Okay, Good, Great)
	OtherNotes       string `json:"other_notes,omitempty"`
	SessionDate      string `json:"session_date,omitempty"`       // "YYYY-MM-DD" format
	SessionStartTime string `json:"session_start_time,omitempty"` // "HH:MM" 24-hour format
	SessionEndTime   string `json:"session_end_time,omitempty"`   // "HH:MM" 24-hour format
}

// Scan implements sql.Scanner interface to convert database value to SessionMetadata
func (sm *SessionMetadata) Scan(value interface{}) error {
	if value == nil {
		return nil
	}
	bytes, ok := value.([]byte)
	if !ok {
		return nil
	}
	return json.Unmarshal(bytes, &sm)
}

// Value implements driver.Valuer interface to convert SessionMetadata to database value
func (sm *SessionMetadata) Value() (driver.Value, error) {
	if sm == nil {
		return nil, nil
	}
	return json.Marshal(sm)
}

// CommentTag represents a tag that can be applied to comments
// Tags are group-specific - each group has its own set of tags
type CommentTag struct {
	ID        uint           `gorm:"primaryKey" json:"id"`
	CreatedAt time.Time      `json:"created_at"`
	UpdatedAt time.Time      `json:"updated_at"`
	DeletedAt gorm.DeletedAt `gorm:"index" json:"-"`
	GroupID   uint           `gorm:"not null;index;uniqueIndex:idx_comment_tag_group_name" json:"group_id"` // Group this tag belongs to - without "not null" here, AutoMigrate drops the constraint on every start
	Name      string         `gorm:"not null;uniqueIndex:idx_comment_tag_group_name" json:"name"`
	Color     string         `gorm:"default:'#6b7280'" json:"color"` // Hex color for UI display
	IsSystem  bool           `gorm:"default:false" json:"is_system"` // True for behavior/medical tags
}

// InternalSettingPrefix marks a SiteSetting row as internal bookkeeping -
// migration markers and the like - rather than configuration anyone outside
// the server should see. GetSiteSettings is a public, unauthenticated
// endpoint that returns the whole table, so anything carrying this prefix is
// filtered out there. Use it for any row written by the server for its own
// purposes rather than set by an admin.
const InternalSettingPrefix = "internal."

// SiteSetting represents configurable site settings
type SiteSetting struct {
	ID        uint      `gorm:"primaryKey" json:"id"`
	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
	Key       string    `gorm:"uniqueIndex;not null" json:"key"`
	Value     string    `gorm:"type:text" json:"value"`
}

// Protocol represents a protocol/procedure for a group
type Protocol struct {
	ID         uint           `gorm:"primaryKey" json:"id"`
	CreatedAt  time.Time      `json:"created_at"`
	UpdatedAt  time.Time      `json:"updated_at"`
	DeletedAt  gorm.DeletedAt `gorm:"index" json:"-"`
	GroupID    uint           `gorm:"not null;index:idx_protocols_group_order" json:"group_id"`
	Title      string         `gorm:"not null" json:"title"`
	Content    string         `gorm:"type:text;not null" json:"content"`
	ImageURL   string         `json:"image_url"`
	OrderIndex int            `gorm:"default:0;index:idx_protocols_group_order" json:"order_index"` // For custom ordering
}

// Script represents a reusable script/procedure file uploaded to a group.
// Scripts are group-gated (requires HasProtocols) and can be linked to multiple animals.
type Script struct {
	ID                   uint           `gorm:"primaryKey" json:"id"`
	CreatedAt            time.Time      `json:"created_at"`
	UpdatedAt            time.Time      `json:"updated_at"`
	DeletedAt            gorm.DeletedAt `gorm:"index" json:"-"`
	GroupID              uint           `gorm:"not null;index:idx_scripts_group_order" json:"group_id"`
	Title                string         `gorm:"not null" json:"title"`
	Description          string         `gorm:"type:text" json:"description"`
	OrderIndex           int            `gorm:"default:0;index:idx_scripts_group_order" json:"order_index"`
	FileURL              string         `json:"file_url"`
	FileName             string         `json:"file_name"`
	FileType             string         `json:"file_type"`
	FileSize             int64          `json:"file_size"`
	FileProvider         string         `gorm:"default:'postgres'" json:"-"` // Storage backend: "postgres" or "azure"
	FileBlobIdentifier   string         `json:"-"`                           // Azure blob identifier (UUID with extension)
	FileBlobExtension    string         `json:"-"`                           // File extension for blob storage
	FileData             []byte         `gorm:"type:bytea" json:"-"`         // Binary data stored in DB (null when using Azure)
	FileUploadedByUserID *uint          `json:"file_uploaded_by_user_id"`
	Animals              []Animal       `gorm:"many2many:animal_scripts;" json:"animals,omitempty"`
}

// GroupDocument represents a document uploaded to a group for members to review/download.
// Unlike Scripts, GroupDocuments are available to all groups regardless of has_protocols.
type GroupDocument struct {
	ID                   uint           `gorm:"primaryKey" json:"id"`
	CreatedAt            time.Time      `json:"created_at"`
	UpdatedAt            time.Time      `json:"updated_at"`
	DeletedAt            gorm.DeletedAt `gorm:"index" json:"-"`
	GroupID              uint           `gorm:"not null;index:idx_group_documents_group_order" json:"group_id"`
	Title                string         `gorm:"not null" json:"title"`
	Description          string         `gorm:"type:text" json:"description"`
	OrderIndex           int            `gorm:"default:0;index:idx_group_documents_group_order" json:"order_index"`
	FileURL              string         `json:"file_url"`
	FileName             string         `json:"file_name"`
	FileType             string         `json:"file_type"`
	FileSize             int64          `json:"file_size"`
	FileProvider         string         `gorm:"default:'postgres'" json:"-"`
	FileBlobIdentifier   string         `json:"-"`
	FileBlobExtension    string         `json:"-"`
	FileData             []byte         `gorm:"type:bytea" json:"-"`
	FileUploadedByUserID *uint          `json:"file_uploaded_by_user_id"`
}

// AnimalTag represents a tag that can be applied to animals
// Tags are group-specific - each group has its own set of tags
type AnimalTag struct {
	ID        uint           `gorm:"primaryKey" json:"id"`
	CreatedAt time.Time      `json:"created_at"`
	UpdatedAt time.Time      `json:"updated_at"`
	DeletedAt gorm.DeletedAt `gorm:"index" json:"-"`
	GroupID   uint           `gorm:"not null;index;uniqueIndex:idx_animal_tag_group_name" json:"group_id"` // Group this tag belongs to - without "not null" here, AutoMigrate drops the constraint on every start
	Name      string         `gorm:"not null;uniqueIndex:idx_animal_tag_group_name" json:"name"`
	Category  string         `gorm:"not null" json:"category"`       // "behavior" or "walker_status"
	Color     string         `gorm:"default:'#6b7280'" json:"color"` // Hex color for UI display
}

// UserSkillTag represents a skill-level tag that can be assigned to group members
// Tags are group-specific - each group defines its own skill levels
type UserSkillTag struct {
	ID        uint           `gorm:"primaryKey" json:"id"`
	CreatedAt time.Time      `json:"created_at"`
	UpdatedAt time.Time      `json:"updated_at"`
	DeletedAt gorm.DeletedAt `gorm:"index" json:"-"`
	GroupID   uint           `gorm:"index" json:"group_id"` // Group this tag belongs to; uniqueness enforced by partial index idx_user_skill_tag_group_name_active
	Name      string         `gorm:"not null" json:"name"`
	Color     string         `gorm:"default:'#6b7280'" json:"color"` // Hex color for UI display
}

// AnimalImage represents an image uploaded for an animal
type AnimalImage struct {
	ID               uint           `gorm:"primaryKey" json:"id"`
	CreatedAt        time.Time      `json:"created_at"`
	UpdatedAt        time.Time      `json:"updated_at"`
	DeletedAt        gorm.DeletedAt `gorm:"index" json:"-"`
	AnimalID         *uint          `gorm:"index:idx_animal_image_animal;index:idx_animal_images_profile" json:"animal_id"` // Nullable for unlinked images
	UserID           uint           `gorm:"not null;index;uniqueIndex:idx_animal_images_upload_key,where:deleted_at IS NULL" json:"user_id"`
	UploadKey        *string        `gorm:"uniqueIndex:idx_animal_images_upload_key,where:deleted_at IS NULL" json:"-"` // The app's own name for an upload, so that trying it again doesn't add it twice
	ImageURL         string         `gorm:"not null" json:"image_url"`
	ImageData        []byte         `gorm:"type:bytea" json:"-"`           // Binary image data stored in DB (null when using Azure)
	MimeType         string         `gorm:"default:'image/jpeg'" json:"-"` // MIME type of the image
	Caption          string         `json:"caption"`
	IsProfilePicture bool           `gorm:"default:false;index:idx_animal_images_profile" json:"is_profile_picture"`
	Width            int            `json:"width"`
	Height           int            `json:"height"`
	FileSize         int64          `json:"file_size"`                   // in bytes
	StorageProvider  string         `gorm:"default:'postgres'" json:"-"` // Storage backend: "postgres" or "azure"
	BlobIdentifier   string         `json:"-"`                           // Azure blob identifier (UUID with extension)
	BlobExtension    string         `json:"-"`                           // File extension (e.g., ".jpg", ".png") for blob storage
	User             User           `gorm:"foreignKey:UserID" json:"user,omitempty"`
	Animal           Animal         `gorm:"foreignKey:AnimalID" json:"animal,omitempty"`
}

// AnimalVideo represents a video uploaded for an animal
type AnimalVideo struct {
	ID              uint           `gorm:"primaryKey" json:"id"`
	CreatedAt       time.Time      `json:"created_at"`
	UpdatedAt       time.Time      `json:"updated_at"`
	DeletedAt       gorm.DeletedAt `gorm:"index" json:"-"`
	AnimalID        uint           `gorm:"not null;index:idx_animal_video_animal" json:"animal_id"`
	UserID          uint           `gorm:"not null;index" json:"user_id"`
	VideoURL        string         `gorm:"not null" json:"video_url"`
	ThumbnailURL    string         `gorm:"not null;index" json:"thumbnail_url"`
	MimeType        string         `gorm:"default:'video/mp4'" json:"mime_type"`
	Caption         string         `json:"caption"`
	DurationSeconds int            `json:"duration_seconds"`
	FileSize        int64          `json:"file_size"`
	BlobIdentifier  string         `json:"-"` // UUID+ext of video blob in Azure
	ThumbnailBlobID string         `json:"-"` // UUID+ext of thumbnail blob in Azure
	User            User           `gorm:"foreignKey:UserID" json:"user,omitempty"`
}

// AnimalNameHistory tracks name changes for an animal
type AnimalNameHistory struct {
	ID        uint      `gorm:"primaryKey" json:"id"`
	CreatedAt time.Time `gorm:"index:idx_name_history_animal" json:"created_at"`
	AnimalID  uint      `gorm:"not null;index:idx_name_history_animal" json:"animal_id"`
	OldName   string    `gorm:"not null" json:"old_name"`
	NewName   string    `gorm:"not null" json:"new_name"`
	ChangedBy uint      `gorm:"not null" json:"changed_by"` // User ID who made the change
}

// AnimalBQIncident records one bite-quarantine episode for an animal.
// EndDate is nil while the episode is active; it is stamped when the animal leaves BQ.
// Old rows can be open or have a wrong end date: read them through handlers.BQHistory.
type AnimalBQIncident struct {
	ID              uint       `gorm:"primaryKey" json:"id"`
	CreatedAt       time.Time  `json:"created_at"`
	AnimalID        uint       `gorm:"not null;index" json:"animal_id"`
	IncidentDetails string     `json:"incident_details"`
	StartDate       time.Time  `gorm:"not null" json:"start_date"`
	EndDate         *time.Time `json:"end_date"`
}

// UserGroup represents the many-to-many relationship between users and groups
// with additional fields for group-level permissions
type UserGroup struct {
	UserID       uint      `gorm:"primaryKey;index:idx_user_groups_user_admin" json:"user_id"`
	GroupID      uint      `gorm:"primaryKey;index:idx_user_groups_group_id" json:"group_id"`
	CreatedAt    time.Time `json:"created_at"`
	IsGroupAdmin bool      `gorm:"default:false;index:idx_user_groups_user_admin" json:"is_group_admin"` // User has admin privileges for this specific group
	User         User      `gorm:"foreignKey:UserID" json:"user,omitempty"`
	Group        Group     `gorm:"foreignKey:GroupID" json:"group,omitempty"`
}

// ShiftSlot represents a single recurring block of a volunteer's weekly
// shift schedule within a specific group. Rows are sparse — a row only
// exists for an hour the volunteer is signed up for. day_of_week is
// 0=Sunday..6=Saturday; hour is the slot's start hour (valid range depends
// on day_of_week — see maxHourFor in internal/handlers/schedule_hours.go).
// Cadence is "weekly" (every week), "biweekly_a", or "biweekly_b" — the
// latter two alternate on opposite weeks, resolved via weekParity in
// internal/handlers/schedule_hours.go.
type ShiftSlot struct {
	ID        uint      `gorm:"primaryKey" json:"id"`
	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
	UserID    uint      `gorm:"not null;uniqueIndex:idx_shift_slot_unique;index:idx_shift_slot_user" json:"user_id"`
	GroupID   uint      `gorm:"not null;uniqueIndex:idx_shift_slot_unique;index:idx_shift_slot_group" json:"group_id"`
	DayOfWeek int       `gorm:"not null;uniqueIndex:idx_shift_slot_unique" json:"day_of_week"`
	Hour      int       `gorm:"not null;uniqueIndex:idx_shift_slot_unique" json:"hour"`
	Cadence   string    `gorm:"not null;default:weekly" json:"cadence"`
	User      User      `gorm:"foreignKey:UserID" json:"-"`
	Group     Group     `gorm:"foreignKey:GroupID" json:"-"`
}

// PendingScheduleSlot is one slot inside a PendingScheduleChange.
// Same shape and rules as a ShiftSlot's day/hour/cadence.
type PendingScheduleSlot struct {
	DayOfWeek int    `json:"day_of_week"`
	Hour      int    `json:"hour"`
	Cadence   string `json:"cadence"`
}

// PendingScheduleChange is a schedule edit a volunteer (or a group admin on
// their behalf) saved with a future effective date, stored as a diff: Added
// slots are set (new, or a new cadence for an existing day/hour) and Removed
// day/hours are cleared. On EffectiveDate (date-only, UTC midnight) the diff
// is applied to the user's ShiftSlot rows for the group and the row is
// deleted. Until then the schedule overview and coverage-request checks
// layer every change due by a date, oldest first, on top of the current
// slots. Diffs rather than whole-schedule snapshots so that changes for
// different dates, and immediate edits made in between, don't undo each
// other; and rather than per-slot date columns so ShiftSlot's unique index
// stays as is. One pending change per (user, group, date): saving again for
// the same date merges into it.
type PendingScheduleChange struct {
	ID              uint                  `gorm:"primaryKey" json:"id"`
	CreatedAt       time.Time             `json:"created_at"`
	UpdatedAt       time.Time             `json:"updated_at"`
	UserID          uint                  `gorm:"not null;uniqueIndex:idx_pending_schedule_unique" json:"user_id"`
	GroupID         uint                  `gorm:"not null;uniqueIndex:idx_pending_schedule_unique;index:idx_pending_schedule_group" json:"group_id"`
	EffectiveDate   time.Time             `gorm:"not null;uniqueIndex:idx_pending_schedule_unique;index:idx_pending_schedule_date" json:"effective_date"`
	Added           []PendingScheduleSlot `gorm:"serializer:json;type:text;not null" json:"added"`
	Removed         []PendingScheduleSlot `gorm:"serializer:json;type:text;not null" json:"removed"`
	CreatedByUserID uint                  `gorm:"not null" json:"created_by_user_id"`
	User            User                  `gorm:"foreignKey:UserID" json:"-"`
	Group           Group                 `gorm:"foreignKey:GroupID" json:"-"`
}

// CoverageRequestStatus is the lifecycle state of a ShiftCoverageRequest.
type CoverageRequestStatus string

const (
	CoverageRequestOpen      CoverageRequestStatus = "open"
	CoverageRequestClaimed   CoverageRequestStatus = "claimed"
	CoverageRequestCancelled CoverageRequestStatus = "cancelled"
)

// ShiftCoverageRequest is a one-off exception against a specific calendar
// occurrence of a volunteer's recurring ShiftSlot. It never modifies
// ShiftSlot itself - the recurring pattern stays the source of truth for
// every date except the one named here. Date is date-only (time component
// truncated to UTC midnight). Priority is "normal" (default, must-fill) or
// "optional" (nice-to-have, e.g. a shift that already has enough coverage) -
// set by the requester at creation, overridable by a group admin afterward.
type ShiftCoverageRequest struct {
	ID                uint                  `gorm:"primaryKey" json:"id"`
	CreatedAt         time.Time             `json:"created_at"`
	UpdatedAt         time.Time             `json:"updated_at"`
	GroupID           uint                  `gorm:"not null;index:idx_coverage_request_group_date" json:"group_id"`
	RequestedByUserID uint                  `gorm:"not null;index" json:"requested_by_user_id"`
	Date              time.Time             `gorm:"not null;index:idx_coverage_request_group_date" json:"date"`
	Hour              int                   `gorm:"not null" json:"hour"`
	Status            CoverageRequestStatus `gorm:"not null;default:open;index" json:"status"`
	Priority          string                `gorm:"not null;default:normal" json:"priority"`
	ClaimedByUserID   *uint                 `json:"claimed_by_user_id"`
	ClaimedAt         *time.Time            `json:"claimed_at"`
	// NotifiedAt is stamped once the group has been told about this request
	// via the coverage digest sweep (internal/handlers/schedule_coverage_digest.go).
	// NULL means "created but not yet announced" - the sweep's work queue.
	// Deliberately not exposed in JSON: it's delivery bookkeeping, not
	// something any client needs.
	NotifiedAt      *time.Time `gorm:"index" json:"-"`
	RequestedByUser User       `gorm:"foreignKey:RequestedByUserID" json:"-"`
	ClaimedByUser   *User      `gorm:"foreignKey:ClaimedByUserID" json:"-"`
	Group           Group      `gorm:"foreignKey:GroupID" json:"-"`
}
