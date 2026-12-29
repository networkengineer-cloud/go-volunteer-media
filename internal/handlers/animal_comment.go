package handlers

import (
	"errors"
	"fmt"
	"log"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/authz"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/embedding"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/middleware"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/telemetry"
	"go.opentelemetry.io/otel/metric"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// sessionTimePattern matches HH:MM in 24-hour format (00:00–23:59).
// sessionDatePattern matches YYYY-MM-DD.
// Compiled once at package init to avoid repeated allocation on every request.
var sessionTimePattern = regexp.MustCompile(`^([01]\d|2[0-3]):[0-5]\d$`)
var sessionDatePattern = regexp.MustCompile(`^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$`)

type AnimalCommentRequest struct {
	Content  string `json:"content"` // Required unless the note has an image
	ImageURL string `json:"image_url"`
	// Every image in order. When sent, ImageURL is ignored; older clients
	// leave it out and only know the first image.
	ImageURLs *[]string               `json:"image_urls"`
	TagIDs    []uint                  `json:"tag_ids"`  // Array of tag IDs to attach
	Metadata  *models.SessionMetadata `json:"metadata"` // Optional structured session data
}

// maxNoteImages is how many images one note can hold.
const maxNoteImages = 10

// noteImages is the images a note has now.
func noteImages(note models.AnimalComment) []string {
	if len(note.ImageURLs) > 0 {
		return note.ImageURLs
	}
	if note.ImageURL != "" {
		return []string{note.ImageURL}
	}
	return nil
}

// setNoteImages applies the request's images to note, which is empty for a new
// one. A request it refuses leaves note unchanged, and it returns what to tell the
// caller.
func setNoteImages(note *models.AnimalComment, req AnimalCommentRequest) string {
	current := noteImages(*note)

	var wanted []string
	switch {
	case req.ImageURLs != nil:
		wanted = *req.ImageURLs
	case req.ImageURL == note.ImageURL:
		wanted = current
	default:
		// An older client replaced or removed the first image. It never saw
		// the others, so they stay.
		if req.ImageURL != "" {
			wanted = []string{req.ImageURL}
		}
		if len(current) > 1 {
			wanted = append(wanted, current[1:]...)
		}
	}

	var images []string
	for _, url := range wanted {
		if url == "" {
			return "an image address is empty"
		}
		// An older note may keep the images it has.
		if !slices.Contains(current, url) && !isUploadedImage(url) {
			return errImageNotUploaded
		}
		if !slices.Contains(images, url) {
			images = append(images, url)
		}
		if len(images) > maxNoteImages {
			return fmt.Sprintf("a note can have at most %d images", maxNoteImages)
		}
	}
	if req.Content == "" && len(images) == 0 {
		return "content is required"
	}

	storeNoteImages(note, images)
	return ""
}

// errNoteImages is why setNoteImages refused a note's images, for the caller to read.
type errNoteImages string

func (e errNoteImages) Error() string { return string(e) }

// deletedImages tells which images of req are deleted by now. The others can't be
// deleted until tx ends. Images come before notes, as in DeleteAnimalImage, or
// the two could wait for each other.
func deletedImages(tx *gorm.DB, req AnimalCommentRequest) ([]string, error) {
	sent := []string{req.ImageURL}
	if req.ImageURLs != nil {
		sent = *req.ImageURLs
	}
	if len(sent) == 0 || (len(sent) == 1 && sent[0] == "") {
		return nil, nil
	}
	// Not limited to the deleted ones: that would skip one being deleted right now.
	var images []models.AnimalImage
	if err := tx.Unscoped().Clauses(clause.Locking{Strength: "SHARE"}).
		Select("id", "image_url", "deleted_at").
		Where("image_url IN ?", sent[:min(len(sent), maxNoteImages+1)]).
		Order("id").Find(&images).Error; err != nil {
		return nil, err
	}
	var deleted []string
	for _, image := range images {
		if image.DeletedAt.Valid {
			deleted = append(deleted, image.ImageURL)
		}
	}
	return deleted, nil
}

// dropImages leaves out images that were deleted while the form was open, so
// that they don't come back into the note as broken ones.
func dropImages(note models.AnimalComment, req *AnimalCommentRequest, deleted []string) {
	if len(deleted) == 0 {
		return
	}
	if req.ImageURLs == nil {
		req.ImageURL = note.ImageURL // the one it showed is gone, so nothing changes
		return
	}
	left := slices.DeleteFunc(slices.Clone(*req.ImageURLs), func(url string) bool { return slices.Contains(deleted, url) })
	req.ImageURLs = &left
}

func storeNoteImages(note *models.AnimalComment, images []string) {
	note.ImageURL, note.ImageURLs = "", nil
	if len(images) > 0 {
		note.ImageURL = images[0]
	}
	if len(images) > 1 {
		note.ImageURLs = images
	}
}

// removeImageFromNotes takes a deleted image out of the animal's notes, which
// would show a broken one. A note that had nothing else is deleted with it.
func removeImageFromNotes(db *gorm.DB, animalID uint, url string) error {
	var notes []models.AnimalComment
	if err := db.Clauses(clause.Locking{Strength: "NO KEY UPDATE"}).Where("animal_id = ?", animalID).
		Where("image_url = ? OR CAST(image_urls AS TEXT) LIKE ?", url, `%"`+url+`"%`).
		Order("id"). // so that two deletions don't wait for each other
		Find(&notes).Error; err != nil {
		return err
	}
	for _, note := range notes {
		images := slices.DeleteFunc(slices.Clone(noteImages(note)), func(u string) bool { return u == url })
		if len(images) == 0 && embedding.IsBlank(note.Content) && note.Metadata == nil {
			if err := db.Delete(&note).Error; err != nil {
				return err
			}
			continue
		}
		storeNoteImages(&note, images)
		// It isn't an edit by its author, and its text stays the same.
		if err := db.Model(&note).UpdateColumns(map[string]any{"image_url": note.ImageURL, "image_urls": note.ImageURLs}).Error; err != nil {
			return err
		}
	}
	return nil
}

// validateSessionMetadata validates the structured session metadata field lengths
func validateSessionMetadata(metadata *models.SessionMetadata) error {
	if metadata == nil {
		return nil
	}

	if len(metadata.SessionGoal) > 200 {
		return errors.New("session goal exceeds 200 character limit")
	}
	if len(metadata.SessionOutcome) > 2000 {
		return errors.New("session outcome exceeds 2000 character limit")
	}
	if len(metadata.BehaviorNotes) > 1000 {
		return errors.New("behavior notes exceed 1000 character limit")
	}
	if len(metadata.MedicalNotes) > 1000 {
		return errors.New("medical notes exceed 1000 character limit")
	}
	if len(metadata.OtherNotes) > 1000 {
		return errors.New("other notes exceed 1000 character limit")
	}
	if metadata.SessionRating < 0 || metadata.SessionRating > 5 {
		return errors.New("session rating must be between 1 and 5 (or 0 for not set)")
	}

	if metadata.SessionDate != "" && !sessionDatePattern.MatchString(metadata.SessionDate) {
		return errors.New("session_date must be in YYYY-MM-DD format")
	}
	if metadata.SessionStartTime != "" && !sessionTimePattern.MatchString(metadata.SessionStartTime) {
		return errors.New("session_start_time must be in HH:MM 24-hour format")
	}
	if metadata.SessionEndTime != "" && !sessionTimePattern.MatchString(metadata.SessionEndTime) {
		return errors.New("session_end_time must be in HH:MM 24-hour format")
	}

	return nil
}

// htmlTagPattern matches any HTML/XML tag for stripping purposes.
var htmlTagPattern = regexp.MustCompile(`<[^>]*>`)

// sanitizeSessionMetadata strips HTML tags from free-text metadata fields.
// React JSX interpolation prevents XSS for the current client, but storing raw HTML
// in the database would expose any future non-React consumer (email digests, webhooks, etc.)
// to unescaped markup. Stripping rather than escaping avoids double-encoding entities.
func sanitizeSessionMetadata(m *models.SessionMetadata) {
	if m == nil {
		return
	}
	m.SessionGoal = htmlTagPattern.ReplaceAllString(m.SessionGoal, "")
	m.SessionOutcome = htmlTagPattern.ReplaceAllString(m.SessionOutcome, "")
	m.BehaviorNotes = htmlTagPattern.ReplaceAllString(m.BehaviorNotes, "")
	m.MedicalNotes = htmlTagPattern.ReplaceAllString(m.MedicalNotes, "")
	m.OtherNotes = htmlTagPattern.ReplaceAllString(m.OtherNotes, "")
}

// applyTagFilter joins in the tag filter's OR-matched comment_tags rows and
// groups by comment id to dedupe when a comment matches multiple requested
// tags. Shared by every animal-comments query that supports ?tags= so the
// join shape (and its Group, required for the dedupe) can't drift out of
// sync across them.
func applyTagFilter(query *gorm.DB, tagNames []string) *gorm.DB {
	return query.
		Joins("JOIN animal_comment_tags ON animal_comment_tags.animal_comment_id = animal_comments.id").
		Joins("JOIN comment_tags ON comment_tags.id = animal_comment_tags.comment_tag_id").
		Where("comment_tags.name IN ?", tagNames).
		Group("animal_comments.id")
}

// noteTextSQL is a note's text in lower case, without the labels that the session
// form puts in it (useSessionForm.ts). Every session has those, so a search for
// "session" would match them all.
const noteTextSQL = `LOWER(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(animal_comments.content,
	'**Session Goal:**', ''), '**Session Outcome:**', ''), '**Behavior:**', ''), '**Medical:**', ''), '**Other Notes:**', ''))`

// maxNoteSearchWords keeps a pasted text from becoming a huge query.
const maxNoteSearchWords = 10

// applyNoteSearch leaves the notes that have every word of search in their text.
// It goes by parts of words and not by the full-text index, as the list changes
// while someone types.
func applyNoteSearch(query *gorm.DB, search string) *gorm.DB {
	words := strings.Fields(strings.ToLower(search))
	for _, word := range words[:min(len(words), maxNoteSearchWords)] {
		query = query.Where(noteTextSQL+` LIKE ? ESCAPE '\'`, "%"+escapeSQLWildcards(word)+"%")
	}
	return query
}

// GetAnimalComments returns comments for an animal with pagination support
func GetAnimalComments(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		groupID := c.Param("id")
		animalID := c.Param("animalId")

		// Check group access
		if !callerCan(c, db, authz.ViewGroup, groupID) {
			c.JSON(http.StatusForbidden, gin.H{"error": "Access denied"})
			return
		}

		// Verify animal exists and belongs to group
		var animal models.Animal
		if err := db.Where("id = ? AND group_id = ?", animalID, groupID).First(&animal).Error; err != nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "Animal not found"})
			return
		}

		// Get pagination parameters
		limit := 10 // Default limit
		if limitParam := c.Query("limit"); limitParam != "" {
			if parsedLimit, err := strconv.Atoi(limitParam); err == nil && parsedLimit > 0 {
				limit = parsedLimit
				if limit > 100 {
					limit = 100 // Max 100 per page
				}
			}
		}

		offset := 0
		if offsetParam := c.Query("offset"); offsetParam != "" {
			if parsedOffset, err := strconv.Atoi(offsetParam); err == nil && parsedOffset >= 0 {
				offset = parsedOffset
			}
		}

		// Get sort order (default: DESC for newest first)
		sortOrder := "DESC"
		if order := c.Query("order"); order == "asc" || order == "ASC" {
			sortOrder = "ASC"
		}

		// Get filter parameter (comma-separated tag names)
		tagFilter := c.Query("tags")

		query := db.Preload("User").Preload("Tags").Where("animal_id = ?", animalID)

		// Apply tag filter if provided (multiple tags = OR logic)
		if tagFilter != "" {
			query = applyTagFilter(query, splitAndTrim(tagFilter))
		}
		query = applyNoteSearch(query, c.Query("q"))

		// Get total count
		var total int64
		countQuery := db.Model(&models.AnimalComment{}).Where("animal_id = ?", animalID)
		if tagFilter != "" {
			countQuery = applyTagFilter(countQuery, splitAndTrim(tagFilter))
		}
		countQuery = applyNoteSearch(countQuery, c.Query("q"))
		if err := countQuery.Count(&total).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to count comments"})
			return
		}

		var comments []models.AnimalComment
		// A secondary tie-break on id is required: without it, comments
		// sharing an identical created_at (bulk-inserted/seeded data, or
		// coarse client clocks) sort in whatever order Postgres happens to
		// return them in, which can differ from GetAnimalCommentPosition's
		// offset computation below and misalign which page a given comment
		// actually lands on.
		if err := query.Order("animal_comments.created_at " + sortOrder + ", animal_comments.id " + sortOrder).Limit(limit).Offset(offset).Find(&comments).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to fetch comments"})
			return
		}

		// Return paginated response
		c.JSON(http.StatusOK, gin.H{
			"comments": comments,
			"total":    total,
			"limit":    limit,
			"offset":   offset,
			"hasMore":  offset+len(comments) < int(total),
		})
	}
}

// commentMatchesTagFilter reports whether comment carries any of the given
// tag names (the same OR-match semantics as GetAnimalComments' ?tags=
// filter). tagNames is assumed already parsed via splitAndTrim.
func commentMatchesTagFilter(comment models.AnimalComment, tagNames []string) bool {
	wanted := make(map[string]bool, len(tagNames))
	for _, name := range tagNames {
		wanted[name] = true
	}
	for _, tag := range comment.Tags {
		if wanted[tag.Name] {
			return true
		}
	}
	return false
}

// GetAnimalCommentPosition returns the 0-based offset a specific comment
// falls at under the same ?tags=/?order= a client would pass to
// GetAnimalComments, so a client that only knows a comment id — e.g.
// deep-linking a search result to a specific comment — can jump straight to
// the page containing it with one request, instead of paging through every
// prior page client-side just to locate it.
func GetAnimalCommentPosition(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		groupID := c.Param("id")
		animalID := c.Param("animalId")
		commentID := c.Param("commentId")

		if !callerCan(c, db, authz.ViewGroup, groupID) {
			c.JSON(http.StatusForbidden, gin.H{"error": "Access denied"})
			return
		}

		var animal models.Animal
		if err := db.Where("id = ? AND group_id = ?", animalID, groupID).First(&animal).Error; err != nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "Animal not found"})
			return
		}

		// Parsed before the target query below so the Preload("Tags") it needs
		// can be made conditional — Tags is only read by commentMatchesTagFilter
		// when a tag filter is actually present; the sole current caller
		// (the frontend's deep-link locate effect) never sends one, so an
		// unconditional preload would be a wasted join on every request.
		tagFilter := c.Query("tags")

		targetQuery := db.Where("id = ? AND animal_id = ?", commentID, animalID)
		if tagFilter != "" {
			targetQuery = targetQuery.Preload("Tags")
		}
		var target models.AnimalComment
		if err := targetQuery.First(&target).Error; err != nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "Comment not found"})
			return
		}

		sortOrder := "DESC"
		if order := c.Query("order"); order == "asc" || order == "ASC" {
			sortOrder = "ASC"
		}

		if tagFilter != "" && !commentMatchesTagFilter(target, splitAndTrim(tagFilter)) {
			// The comment exists, but wouldn't appear in a GetAnimalComments
			// call using this tag filter — the same outcome the list
			// endpoint itself would produce (the row just never comes back).
			// Report it explicitly so the client can tell "filtered out"
			// apart from "doesn't exist" and act accordingly (e.g. clear the
			// filter) instead of silently paging forever.
			c.JSON(http.StatusOK, gin.H{"found": false})
			return
		}

		countQuery := db.Model(&models.AnimalComment{}).Where("animal_id = ?", animalID)
		if tagFilter != "" {
			countQuery = applyTagFilter(countQuery, splitAndTrim(tagFilter))
		}
		// Position = how many rows sort strictly before the target under the
		// same ORDER BY (created_at, id) GetAnimalComments uses for this
		// sortOrder — the id tie-break matters whenever another comment
		// shares the target's exact created_at.
		if sortOrder == "ASC" {
			countQuery = countQuery.Where(
				"(animal_comments.created_at < ? OR (animal_comments.created_at = ? AND animal_comments.id < ?))",
				target.CreatedAt, target.CreatedAt, target.ID,
			)
		} else {
			countQuery = countQuery.Where(
				"(animal_comments.created_at > ? OR (animal_comments.created_at = ? AND animal_comments.id > ?))",
				target.CreatedAt, target.CreatedAt, target.ID,
			)
		}

		var position int64
		if err := countQuery.Count(&position).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to locate comment"})
			return
		}

		c.JSON(http.StatusOK, gin.H{"found": true, "offset": position})
	}
}

// CreateAnimalComment creates a new comment on an animal
func CreateAnimalComment(db *gorm.DB, embedder embedding.Embedder) gin.HandlerFunc {
	meter := telemetry.Meter("internal/handlers/animal_comment")
	commentsCreated := telemetry.NewInstrument("comments.created", func() (metric.Int64Counter, error) {
		return meter.Int64Counter(
			"comments.created",
			metric.WithDescription("Comments successfully created"),
		)
	})

	return func(c *gin.Context) {
		// rawDB is captured before the shadow below so the detached
		// goroutine spawned by embedCommentAsync gets the unscoped db, not
		// one bound to this request's context (which is canceled the
		// instant this handler returns). See the same pattern in
		// animal_crud.go's sendQuarantineNotificationEmail usage.
		rawDB := db
		db := middleware.GetDB(c, db)
		groupID := c.Param("id")
		animalID := c.Param("animalId")

		// Check group access
		if !callerCan(c, db, authz.PostContent, groupID) {
			c.JSON(http.StatusForbidden, gin.H{"error": "Access denied"})
			return
		}

		// Verify animal exists and belongs to group
		var animal models.Animal
		if err := db.Where("id = ? AND group_id = ?", animalID, groupID).First(&animal).Error; err != nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "Animal not found"})
			return
		}

		var req AnimalCommentRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": formatValidationError(err)})
			return
		}

		// Validate metadata if provided
		if err := validateSessionMetadata(req.Metadata); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}

		// No server-side escaping needed: metadata is rendered as React text nodes (JSX),
		// never via dangerouslySetInnerHTML, so the frontend handles XSS prevention.
		sanitizeSessionMetadata(req.Metadata)

		aid, err := strconv.ParseUint(animalID, 10, 32)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid animal ID"})
			return
		}

		userIDUint, ok := middleware.GetUserID(c)
		if !ok {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "User context not found"})
			return
		}
		comment := models.AnimalComment{
			AnimalID: uint(aid),
			UserID:   userIDUint,
			Content:  req.Content,
			Metadata: req.Metadata,
		}
		err = db.Transaction(func(tx *gorm.DB) error {
			deleted, err := deletedImages(tx, req)
			if err != nil {
				return err
			}
			dropImages(comment, &req, deleted)
			if problem := setNoteImages(&comment, req); problem != "" {
				return errNoteImages(problem)
			}
			return tx.Create(&comment).Error
		})
		if problem := errNoteImages(""); errors.As(err, &problem) {
			c.JSON(http.StatusBadRequest, gin.H{"error": problem.Error()})
			return
		}
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to create comment"})
			return
		}
		commentsCreated.Add(c.Request.Context(), 1)

		embedCommentAsync(rawDB, embedder, comment)

		// Attach tags if provided
		if len(req.TagIDs) > 0 {
			var tags []models.CommentTag
			// Only this group's tags: the response includes them in full
			if err := db.Where("id IN ? AND group_id = ?", req.TagIDs, groupID).Find(&tags).Error; err == nil {
				if err := db.Model(&comment).Association("Tags").Append(&tags); err != nil {
					c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to attach tags"})
					return
				}
			}
		}

		// Reload with user info and tags
		if err := db.Preload("User").Preload("Tags").First(&comment, comment.ID).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to load comment"})
			return
		}

		c.JSON(http.StatusCreated, comment)
	}
}

// UpdateAnimalComment updates a comment on an animal
// Users can only edit their own comments
func UpdateAnimalComment(db *gorm.DB, embedder embedding.Embedder) gin.HandlerFunc {
	return func(c *gin.Context) {
		// rawDB is captured before the shadow below so the detached
		// goroutine spawned by embedCommentAsync gets the unscoped db, not
		// one bound to this request's context (which is canceled the
		// instant this handler returns). See the same pattern in
		// animal_crud.go's sendQuarantineNotificationEmail usage.
		rawDB := db
		db := middleware.GetDB(c, db)
		groupID := c.Param("id")
		animalID := c.Param("animalId")
		commentID := c.Param("commentId")

		// Check group access
		if !callerCan(c, db, authz.PostContent, groupID) {
			c.JSON(http.StatusForbidden, gin.H{"error": "Access denied"})
			return
		}

		// Verify animal exists and belongs to group
		var animal models.Animal
		if err := db.Where("id = ? AND group_id = ?", animalID, groupID).First(&animal).Error; err != nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "Animal not found"})
			return
		}

		// Get the comment
		var comment models.AnimalComment
		if err := db.Where("id = ? AND animal_id = ?", commentID, animalID).First(&comment).Error; err != nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "Comment not found"})
			return
		}

		// Users can only edit their own comments
		userIDUint, ok := middleware.GetUserID(c)
		if !ok {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "User context not found"})
			return
		}
		if comment.UserID != userIDUint {
			c.JSON(http.StatusForbidden, gin.H{"error": "You can only edit your own comments"})
			return
		}

		var req AnimalCommentRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": formatValidationError(err)})
			return
		}

		// Validate metadata if provided
		if err := validateSessionMetadata(req.Metadata); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}

		// No server-side escaping needed: metadata is rendered as React text nodes (JSX),
		// never via dangerouslySetInnerHTML, so the frontend handles XSS prevention.
		sanitizeSessionMetadata(req.Metadata)

		// The content before, to decide below whether re-embedding is actually
		// necessary — a metadata/image-only edit doesn't change the embedded
		// text at all.
		var oldContent string
		err := db.Transaction(func(tx *gorm.DB) error {
			deleted, err := deletedImages(tx, req)
			if err != nil {
				return err
			}
			// As it is now, and nobody else changes it until this is done.
			var current models.AnimalComment
			if err := tx.Clauses(clause.Locking{Strength: "NO KEY UPDATE"}).First(&current, comment.ID).Error; err != nil {
				return err
			}
			comment = current
			dropImages(comment, &req, deleted)
			// Changes a copy, so that the history below still gets the old images.
			updated := comment
			if problem := setNoteImages(&updated, req); problem != "" {
				return errNoteImages(problem)
			}

			// Save current version to history before updating
			// EditedBy records who authored this version (which is now being replaced)
			// On first edit: comment.UserID (original author)
			// On subsequent edits: comment.UserID (previous editor who is now in history)
			history := models.CommentHistory{
				CommentID: comment.ID,
				Content:   comment.Content,
				ImageURL:  comment.ImageURL,
				ImageURLs: comment.ImageURLs,
				Metadata:  comment.Metadata,
				EditedBy:  comment.UserID,
			}
			// In a transaction of its own, so that the update can go on without it
			if err := tx.Transaction(func(tx *gorm.DB) error { return tx.Create(&history).Error }); err != nil {
				log.Printf("Failed to save comment history: %v", err)
			}

			oldContent = comment.Content
			comment = updated
			comment.Content = req.Content
			comment.IsEdited = true
			comment.Metadata = req.Metadata
			return tx.Save(&comment).Error
		})
		if problem := errNoteImages(""); errors.As(err, &problem) {
			c.JSON(http.StatusBadRequest, gin.H{"error": problem.Error()})
			return
		}
		if errors.Is(err, gorm.ErrRecordNotFound) {
			c.JSON(http.StatusNotFound, gin.H{"error": "Comment not found"})
			return
		}
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to update comment"})
			return
		}

		// Skip the embed call entirely when the embedded text (Content)
		// didn't actually change — the reconciliation sweep only ever
		// retries rows that are actually stale, so nothing is lost by not
		// re-embedding unchanged text. When skipped, embedding_updated_at is
		// touched forward to the new updated_at instead: db.Save above
		// always bumps updated_at regardless of which fields changed, so
		// without this the sweep would see the row as stale on its very next
		// tick and re-embed the exact unchanged content anyway.
		if comment.Content != oldContent && embedding.IsBlank(comment.Content) {
			// Nothing to embed, and search must not keep matching the old text.
			// The column is only there on Postgres.
			if rawDB.Name() == "postgres" {
				if err := embedding.ClearEmbedding(rawDB, "animal_comments", comment.ID); err != nil {
					log.Printf("Failed to clear comment embedding: %v", err)
				}
			}
		} else if comment.Content != oldContent {
			embedCommentAsync(rawDB, embedder, comment)
		} else if embedding.Usable(embedder) {
			if err := embedding.TouchEmbeddingTimestamp(rawDB, "animal_comments", comment.ID, comment.UpdatedAt); err != nil {
				log.Printf("Failed to touch comment embedding timestamp: %v", err)
			}
		}

		// Update tags if provided
		if len(req.TagIDs) > 0 {
			var tags []models.CommentTag
			// Only this group's tags: the response includes them in full
			if err := db.Where("id IN ? AND group_id = ?", req.TagIDs, groupID).Find(&tags).Error; err == nil {
				if err := db.Model(&comment).Association("Tags").Replace(&tags); err != nil {
					c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to update tags"})
					return
				}
			}
		}

		// Reload with user info and tags
		if err := db.Preload("User").Preload("Tags").First(&comment, comment.ID).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to load comment"})
			return
		}

		c.JSON(http.StatusOK, comment)
	}
}

// GetCommentHistory returns the edit history for a comment (admin only)
func GetCommentHistory(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		groupID := c.Param("id")
		animalID := c.Param("animalId")
		commentID := c.Param("commentId")

		// Check for group admin or site admin access
		if !callerCan(c, db, authz.ModerateContent, groupID) {
			c.JSON(http.StatusForbidden, gin.H{"error": "Admin access required"})
			return
		}

		// Verify comment belongs to the specified animal and group
		var comment models.AnimalComment
		err := db.Joins("JOIN animals ON animals.id = animal_comments.animal_id").
			Where("animal_comments.id = ? AND animal_comments.animal_id = ? AND animals.group_id = ?", commentID, animalID, groupID).
			First(&comment).Error
		if err != nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "Comment not found"})
			return
		}

		// Get history entries
		var history []models.CommentHistory
		err = db.Where("comment_id = ?", commentID).
			Preload("User").
			Order("created_at DESC").
			Find(&history).Error
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to fetch history"})
			return
		}

		c.JSON(http.StatusOK, history)
	}
}

// GetGroupLatestComments returns the latest comments across all animals in a group
func GetGroupLatestComments(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		groupID := c.Param("id")

		// Check group access
		if !callerCan(c, db, authz.ViewGroup, groupID) {
			c.JSON(http.StatusForbidden, gin.H{"error": "Access denied"})
			return
		}

		// Get limit parameter (default 20, max 100)
		limit := 20
		if limitParam := c.Query("limit"); limitParam != "" {
			if parsedLimit, err := strconv.Atoi(limitParam); err == nil && parsedLimit > 0 {
				limit = parsedLimit
				if limit > 100 {
					limit = 100
				}
			}
		}

		// Get animals in this group first
		var animals []models.Animal
		if err := db.Where("group_id = ?", groupID).Find(&animals).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to fetch animals"})
			return
		}

		// Get animal IDs
		var animalIDs []uint
		animalMap := make(map[uint]models.Animal)
		for _, animal := range animals {
			animalIDs = append(animalIDs, animal.ID)
			animalMap[animal.ID] = animal
		}

		if len(animalIDs) == 0 {
			c.JSON(http.StatusOK, []interface{}{})
			return
		}

		// Get latest comments from these animals
		var comments []models.AnimalComment
		err := db.
			Where("animal_id IN ?", animalIDs).
			Preload("User").
			Preload("Tags").
			Order("created_at DESC").
			Limit(limit).
			Find(&comments).Error

		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to fetch comments"})
			return
		}

		// Build response with animal information
		type CommentWithAnimal struct {
			models.AnimalComment
			Animal models.Animal `json:"animal"`
		}

		var results []CommentWithAnimal
		for _, comment := range comments {
			if animal, ok := animalMap[comment.AnimalID]; ok {
				results = append(results, CommentWithAnimal{
					AnimalComment: comment,
					Animal:        animal,
				})
			}
		}

		c.JSON(http.StatusOK, results)
	}
}

// DeleteAnimalComment deletes a comment (soft delete)
// Users can delete their own comments, admins can delete any comment
func DeleteAnimalComment(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		groupID := c.Param("id")
		animalID := c.Param("animalId")
		commentID := c.Param("commentId")

		// Check group access
		if !callerCan(c, db, authz.PostContent, groupID) {
			c.JSON(http.StatusForbidden, gin.H{"error": "Access denied"})
			return
		}

		// Verify animal exists and belongs to group
		var animal models.Animal
		if err := db.Where("id = ? AND group_id = ?", animalID, groupID).First(&animal).Error; err != nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "Animal not found"})
			return
		}

		// Get the comment
		var comment models.AnimalComment
		if err := db.Where("id = ? AND animal_id = ?", commentID, animalID).First(&comment).Error; err != nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "Comment not found"})
			return
		}

		// Check if user owns the comment, is group admin, or is site admin
		isGroupAdmin := callerCan(c, db, authz.ModerateContent, groupID)
		userIDUint, ok := middleware.GetUserID(c)
		if !ok {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "User context not found"})
			return
		}
		if comment.UserID != userIDUint && !isGroupAdmin {
			c.JSON(http.StatusForbidden, gin.H{"error": "You can only delete your own comments"})
			return
		}

		// Soft delete the comment
		if err := db.Delete(&comment).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to delete comment"})
			return
		}

		c.JSON(http.StatusOK, gin.H{"message": "Comment deleted successfully"})
	}
}

// GetDeletedComments returns all soft-deleted comments (group admin or site admin)
func GetDeletedComments(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		groupID := c.Param("id")

		// Check for group admin or site admin access
		if !callerCan(c, db, authz.ModerateContent, groupID) {
			c.JSON(http.StatusForbidden, gin.H{"error": "Admin access required"})
			return
		}

		// Get animals in this group
		var animals []models.Animal
		if err := db.Where("group_id = ?", groupID).Find(&animals).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to fetch animals"})
			return
		}

		var animalIDs []uint
		animalMap := make(map[uint]models.Animal)
		for _, animal := range animals {
			animalIDs = append(animalIDs, animal.ID)
			animalMap[animal.ID] = animal
		}

		if len(animalIDs) == 0 {
			c.JSON(http.StatusOK, []interface{}{})
			return
		}

		// Get deleted comments (unscoped to include soft-deleted)
		var comments []models.AnimalComment
		err := db.Unscoped().
			Where("animal_id IN ? AND deleted_at IS NOT NULL", animalIDs).
			Preload("User").
			Preload("Tags").
			Order("deleted_at DESC").
			Find(&comments).Error

		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to fetch deleted comments"})
			return
		}

		// Build response with animal information
		type DeletedCommentWithAnimal struct {
			models.AnimalComment
			Animal models.Animal `json:"animal"`
		}

		var results []DeletedCommentWithAnimal
		for _, comment := range comments {
			if animal, ok := animalMap[comment.AnimalID]; ok {
				results = append(results, DeletedCommentWithAnimal{
					AnimalComment: comment,
					Animal:        animal,
				})
			}
		}

		c.JSON(http.StatusOK, results)
	}
}
