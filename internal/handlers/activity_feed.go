package handlers

import (
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/authz"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/embedding"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/middleware"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/shelterclock"
	"gorm.io/gorm"
)

// coverageRequestsFeedEnabled gates whether coverage requests are surfaced in
// the group activity feed. This feed item type is still being rolled out and
// must not go live just because the PR that introduces it merges.
func coverageRequestsFeedEnabled() bool {
	return embedding.OptInEnvFlag("COVERAGE_REQUESTS_FEED_ENABLED")
}

// ActivityItem represents a unified activity feed item
type ActivityItem struct {
	ID             uint                    `json:"id"`
	Type           string                  `json:"type"` // "comment", "announcement", "coverage_request"
	CreatedAt      time.Time               `json:"created_at"`
	UserID         uint                    `json:"user_id"`
	User           *models.Author          `json:"user,omitempty"`
	Content        string                  `json:"content"`
	Title          string                  `json:"title,omitempty"` // For announcements
	ImageURL       string                  `json:"image_url,omitempty"`
	ImageURLs      models.ImageList        `json:"image_urls,omitempty"`      // Notes with more than one image
	AnimalID       *uint                   `json:"animal_id,omitempty"`       // For comments
	Animal         *models.Animal          `json:"animal,omitempty"`          // For comments
	Tags           []models.CommentTag     `json:"tags,omitempty"`            // For comments
	Metadata       *models.SessionMetadata `json:"metadata,omitempty"`        // For session reports
	CoverageShifts []CoverageRequestShift  `json:"coverage_shifts,omitempty"` // For coverage requests
}

// CoverageRequestShift is one shift within a coverage_request activity item.
// A single item can represent several ShiftCoverageRequest rows created
// together in the same requester action (a single request, or a batch of
// several) - see groupCoverageRequests below for how rows get bucketed
// together. Each shift still carries its own live status/claim state, since
// members of a group can be claimed independently of one another.
type CoverageRequestShift struct {
	ID uint `json:"id"`
	// Date-only, matching toCoverageRequestResponse in schedule_coverage.go -
	// a raw time.Time here would marshal as a full RFC3339 timestamp, which
	// scheduleGrid.ts's formatDateLabel/dayOfWeekFromIso (fed a "date"
	// string with a literal "T00:00:00Z" appended) would then double-suffix
	// into an invalid date string.
	Date          string         `json:"date"`
	Hour          int            `json:"hour"`
	Status        string         `json:"status"`
	Priority      string         `json:"priority"`
	ClaimedByUser *models.Author `json:"claimed_by_user,omitempty"`
}

// ActivityFeedSummary provides quick stats about concerns
type ActivityFeedSummary struct {
	BehaviorConcernsCount int `json:"behavior_concerns_count"`
	MedicalConcernsCount  int `json:"medical_concerns_count"`
	PoorSessionsCount     int `json:"poor_sessions_count"` // Sessions rated 1-2
}

// coverageRequestBatchWindow bounds how far a ShiftCoverageRequest row's
// created_at can be from its group's first row's created_at and still count
// as "the same batch" for feed grouping. createOneCoverageRequest runs one
// DB transaction per row even for a multi-shift batch submission
// (CreateCoverageRequestsBatch loops sequentially), and that batch can be up
// to maxBatchItems (200, see schedule_coverage.go and the frontend's
// MAX_BATCH_ITEMS - a long-leave coverage request spanning up to 90 days is
// a real, designed-for use case, not a hypothetical). A single row's
// transaction (2 selects + 1 insert) is normally well under 100ms, but the
// DB runs on a burstable tier (B_Standard_B1ms) that throttles toward its
// baseline performance once its CPU credits are exhausted under sustained
// load - a 200-item batch is exactly that kind of sustained load. 10
// minutes gives ~3s/row of margin end-to-end (600s / 199 gaps between the
// first and last row) even in that degraded case - genuine headroom, not
// just barely covering the typical-case estimate - while staying short
// enough that two genuinely separate submissions from the same person still
// rarely collide.
const coverageRequestBatchWindow = 10 * time.Minute

// coverageRequestFetchCap bounds how many non-cancelled ShiftCoverageRequest
// rows the activity feed fetches for a group, most-recent first. Nothing
// ever expires an open request - not even once its shift date is in the
// past - so a group's open (especially "optional") requests can otherwise
// accumulate forever, unlike the comments query in this same handler, which
// is already bounded to Limit(offset+limit).
//
// This can't use that same offset+limit bound, though: a comment row maps
// 1:1 to a feed item, so "fetch the top offset+limit rows" trivially fetches
// the top offset+limit items too. A coverage_request item can represent
// several rows (see groupCoverageRequests), so bounding tightly to
// offset+limit rows risks truncating a group mid-batch - cutting off its
// true earliest (anchor) row would hand the item's id/created_at/requester
// to a later row instead, the same class of identity drift already accepted
// for the anchor-row-gets-cancelled case below. A looser, fixed cap avoids
// making that worse while still turning "unbounded forever" into "bounded."
// It also means totalCoverageRequests (and the total/hasMore this
// contributes to) is an upper-bound estimate rather than a true count once
// a group's history exceeds the cap - computing an exact total for grouped
// data would require the same unbounded fetch this cap exists to avoid.
const coverageRequestFetchCap = 300

// groupCoverageRequests buckets ShiftCoverageRequest rows into the groups
// that should render as a single coverage_request activity item: consecutive
// (sorted by requester then time) rows from the same requester join the
// current group as long as each is within coverageRequestBatchWindow of that
// group's *first* row - not just the previous row - so a group's total span
// is capped at the window instead of being able to drift indefinitely
// (chaining off only the previous row would let several genuinely separate,
// closely-spaced submissions merge into one ever-growing group). This has no
// explicit "batch ID" to key off of (the requests aren't otherwise linked),
// so it's a best-effort reconstruction of "submitted together" from timing
// alone - see the activity feed handler's caller for how each group becomes
// one item. Within a group, shifts are ordered by date/hour for a stable
// display order independent of insertion order.
func groupCoverageRequests(requests []models.ShiftCoverageRequest) [][]models.ShiftCoverageRequest {
	if len(requests) == 0 {
		return nil
	}

	sorted := make([]models.ShiftCoverageRequest, len(requests))
	copy(sorted, requests)
	sort.Slice(sorted, func(i, j int) bool {
		if sorted[i].RequestedByUserID != sorted[j].RequestedByUserID {
			return sorted[i].RequestedByUserID < sorted[j].RequestedByUserID
		}
		return sorted[i].CreatedAt.Before(sorted[j].CreatedAt)
	})

	var groups [][]models.ShiftCoverageRequest
	for _, req := range sorted {
		if n := len(groups); n > 0 {
			first := groups[n-1][0]
			if first.RequestedByUserID == req.RequestedByUserID && req.CreatedAt.Sub(first.CreatedAt) <= coverageRequestBatchWindow {
				groups[n-1] = append(groups[n-1], req)
				continue
			}
		}
		groups = append(groups, []models.ShiftCoverageRequest{req})
	}

	// Each group's slice stays ordered by CreatedAt ascending (from the sort
	// above) so group[0] is reliably its earliest-created member - the
	// caller uses that row for the item's ID/CreatedAt/requester. groups
	// itself is left in that same bucketing order (not re-sorted newest
	// first) since GetGroupActivityFeed re-sorts the full combined
	// activityItems slice by CreatedAt before returning anyway.
	return groups
}

// isSessionSQL is true for a comment with any field of a session report, and
// null-safe for one without metadata. The date alone doesn't count: the form
// fills it in by itself. Empty fields are left out of the document
// (SessionMetadata's omitempty), so a key that is there has a value. Keep in
// step with hasSessionFields in the frontend's NoteCard.tsx.
const isSessionSQL = `COALESCE(
	animal_comments.metadata->>'session_goal',
	animal_comments.metadata->>'session_outcome',
	animal_comments.metadata->>'behavior_notes',
	animal_comments.metadata->>'medical_notes',
	animal_comments.metadata->>'session_rating',
	animal_comments.metadata->>'other_notes',
	animal_comments.metadata->>'session_start_time',
	animal_comments.metadata->>'session_end_time'
) IS NOT NULL`

const isQuickNoteSQL = "NOT (" + isSessionSQL + ")"

// parseFeedDate reads a from/to filter: an instant (RFC3339), or a plain
// YYYY-MM-DD, which is that whole day at the shelter. Anything else is no filter.
func parseFeedDate(value string, loc *time.Location, endOfDay bool) *time.Time {
	if t, err := time.Parse(time.RFC3339, value); err == nil {
		return &t
	}
	t, err := time.ParseInLocation("2006-01-02", value, loc)
	if err != nil {
		return nil
	}
	if endOfDay {
		// Just before the next midnight, because the queries compare with <=.
		// AddDate rather than 24 hours: a day the clocks change isn't that long.
		t = t.AddDate(0, 0, 1).Add(-time.Nanosecond)
	}
	return &t
}

// GetGroupActivityFeed returns a unified activity feed combining updates/announcements and comments
func GetGroupActivityFeed(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		groupID := c.Param("id")

		// Check group access
		if !callerCan(c, db, authz.ViewGroup, groupID) {
			c.JSON(http.StatusForbidden, gin.H{"error": "Access denied"})
			return
		}

		// Get pagination parameters
		limit := 20
		if limitParam := c.Query("limit"); limitParam != "" {
			if parsedLimit, err := strconv.Atoi(limitParam); err == nil && parsedLimit > 0 {
				limit = parsedLimit
				if limit > 100 {
					limit = 100
				}
			}
		}

		offset := 0
		if offsetParam := c.Query("offset"); offsetParam != "" {
			if parsedOffset, err := strconv.Atoi(offsetParam); err == nil && parsedOffset >= 0 {
				offset = parsedOffset
			}
		}

		// Get filter parameters
		filterType := c.Query("type")     // all, comments (or only its sessions, quick_notes), announcements, coverage_requests
		filterAnimal := c.Query("animal") // animal ID
		filterTags := c.Query("tags")     // comma-separated tag names
		filterRating := c.Query("rating") // 1-5 or "poor" (1-2)
		filterDateFrom := c.Query("from") // ISO date
		filterDateTo := c.Query("to")     // ISO date

		// Initialize with empty slice to ensure we never return nil
		activityItems := make([]ActivityItem, 0)

		var dateFrom, dateTo *time.Time
		if filterDateFrom != "" || filterDateTo != "" {
			loc := shelterclock.Location(db)
			dateFrom = parseFeedDate(filterDateFrom, loc, false)
			dateTo = parseFeedDate(filterDateTo, loc, true)
		}

		// totalAnnouncements/totalComments are true counts, independent of
		// any bounded fetch below - len(activityItems) can no longer be used
		// for "total"/"hasMore" once the comments query is limited, since it
		// would silently undercount past the fetched window.
		// totalCoverageRequests (below) doesn't get the same treatment - see
		// coverageRequestFetchCap's comment for why an exact total isn't
		// available there without undoing the point of capping the fetch.
		var totalAnnouncements int
		summary := ActivityFeedSummary{}

		// Fetch announcements (Updates) if not filtering for comments only.
		// Tags, ratings, and the animal filter are all comment-only concepts
		// (models.Update has no tag relation, no metadata/rating, and no
		// animal association at all - announcements are group-wide), so an
		// active tag, rating, or animal filter must exclude announcements
		// entirely - otherwise every announcement in the group is returned
		// regardless of which tag/rating/animal was requested.
		if (filterType == "" || filterType == "all" || filterType == "announcements") && filterTags == "" && filterRating == "" && filterAnimal == "" {
			var updates []models.Update
			query := db.Where("group_id = ?", groupID)

			if dateFrom != nil {
				query = query.Where("created_at >= ?", dateFrom)
			}
			if dateTo != nil {
				query = query.Where("created_at <= ?", dateTo)
			}

			err := query.Preload("User").
				Order("created_at DESC").
				Find(&updates).Error

			if err != nil {
				respondInternalErrorUnlessCanceled(c, err, "Failed to fetch announcements")
				return
			}
			totalAnnouncements = len(updates)

			for _, update := range updates {
				activityItems = append(activityItems, ActivityItem{
					ID:        update.ID,
					Type:      "announcement",
					CreatedAt: update.CreatedAt,
					UserID:    update.UserID,
					User:      update.User.AsAuthor(),
					Content:   update.Content,
					Title:     update.Title,
					ImageURL:  update.ImageURL,
				})
			}
		}

		var totalCoverageRequests int

		// Fetch coverage requests under the same gating as announcements
		// above: tags/rating/animal are comment-only concepts, and a
		// ShiftCoverageRequest has none of them either. Cancelled requests
		// are excluded outright - a cancelled request isn't something that
		// happened, from the feed's point of view.
		showCoverageRequests := coverageRequestsFeedEnabled() && (filterType == "" || filterType == "all" || filterType == "coverage_requests") && filterTags == "" && filterRating == "" && filterAnimal == ""
		if showCoverageRequests {
			// A group that turned scheduling off has no use for its old requests.
			var scheduling int64
			if err := db.Model(&models.Group{}).Where("id = ? AND scheduling_enabled = ?", groupID, true).Count(&scheduling).Error; err != nil {
				respondInternalErrorUnlessCanceled(c, err, "Failed to fetch coverage requests")
				return
			}
			showCoverageRequests = scheduling > 0
		}
		if showCoverageRequests {
			var coverageRequests []models.ShiftCoverageRequest
			query := db.Where("group_id = ? AND status != ?", groupID, models.CoverageRequestCancelled)

			if dateFrom != nil {
				query = query.Where("created_at >= ?", dateFrom)
			}
			if dateTo != nil {
				query = query.Where("created_at <= ?", dateTo)
			}

			err := query.Preload("RequestedByUser").
				Preload("ClaimedByUser").
				Order("created_at DESC").
				Limit(coverageRequestFetchCap).
				Find(&coverageRequests).Error

			if err != nil {
				respondInternalErrorUnlessCanceled(c, err, "Failed to fetch coverage requests")
				return
			}
			groups := groupCoverageRequests(coverageRequests)
			totalCoverageRequests = len(groups)

			for _, group := range groups {
				// first is captured (by value) before sorting group in
				// place for display order below - group itself is never
				// read again after this point, so no separate copy is
				// needed just to reorder it.
				first := group[0]
				sortShiftsByDateHour(group)
				shifts := make([]CoverageRequestShift, 0, len(group))
				for _, req := range group {
					shifts = append(shifts, CoverageRequestShift{
						ID:            req.ID,
						Date:          req.Date.Format("2006-01-02"),
						Hour:          req.Hour,
						Status:        string(req.Status),
						Priority:      req.Priority,
						ClaimedByUser: req.ClaimedByUser.AsAuthor(),
					})
				}
				activityItems = append(activityItems, ActivityItem{
					ID:             first.ID,
					Type:           "coverage_request",
					CreatedAt:      first.CreatedAt,
					UserID:         first.RequestedByUserID,
					User:           first.RequestedByUser.AsAuthor(),
					CoverageShifts: shifts,
				})
			}
		}

		var totalComments int64

		// Fetch comments if not filtering for announcements only
		if filterType == "" || filterType == "all" || filterType == "comments" ||
			filterType == "sessions" || filterType == "quick_notes" {
			// First get all animals in this group
			var animals []models.Animal
			animalQuery := db.Where("group_id = ?", groupID)

			// Filter by specific animal if requested
			if filterAnimal != "" {
				animalQuery = animalQuery.Where("id = ?", filterAnimal)
			}

			if err := animalQuery.Find(&animals).Error; err != nil {
				respondInternalErrorUnlessCanceled(c, err, "Failed to fetch animals")
				return
			}

			// Get animal IDs
			var animalIDs []uint
			animalMap := make(map[uint]models.Animal)
			for _, animal := range animals {
				animalIDs = append(animalIDs, animal.ID)
				animalMap[animal.ID] = animal
			}

			if len(animalIDs) > 0 {
				commentQuery := db.Where("animal_id IN ?", animalIDs)

				// Apply date filters. With the table's name, because
				// applyTagFilter joins one that has a created_at too.
				if dateFrom != nil {
					commentQuery = commentQuery.Where("animal_comments.created_at >= ?", dateFrom)
				}
				if dateTo != nil {
					commentQuery = commentQuery.Where("animal_comments.created_at <= ?", dateTo)
				}

				switch filterType {
				case "sessions":
					commentQuery = commentQuery.Where(isSessionSQL)
				case "quick_notes":
					commentQuery = commentQuery.Where(isQuickNoteSQL)
				}

				// Apply tag filter if specified
				if filterTags != "" {
					commentQuery = applyTagFilter(commentQuery, splitAndTrim(filterTags))
				}

				// Apply the rating filter in SQL (against the metadata jsonb
				// column) rather than after fetching every row - this has to
				// happen in SQL, not after Find(), for the Limit(offset+
				// limit) below to be safe: a post-fetch filter could still
				// drop rows out of an already-limited page, silently
				// under-filling it.
				//
				// Replicates the old post-fetch Go loop's semantics exactly,
				// including its structure: a comment needs *some* rating for
				// any non-empty filterRating value (checked unconditionally,
				// before branching - not just within the poor/exact cases),
				// then poor/exact further narrow that, and a non-numeric,
				// non-"poor" value is a deliberate no-op on top of the
				// has-a-rating gate (the old code's strconv.Atoi failure
				// branch didn't skip the comment either, so this preserves
				// that quirk rather than silently tightening it).
				//
				// SessionRating is `json:"session_rating,omitempty"`, so a
				// zero rating is never actually present as JSON 0 - the key
				// is omitted from the document entirely - meaning
				// metadata->>'session_rating' IS NOT NULL alone is
				// equivalent to "has a nonzero rating", covering both a NULL
				// metadata column and a present-but-keyless one.
				if filterRating != "" {
					commentQuery = commentQuery.Where("(animal_comments.metadata->>'session_rating') IS NOT NULL")
					if filterRating == "poor" {
						commentQuery = commentQuery.Where("(animal_comments.metadata->>'session_rating')::int BETWEEN 1 AND 2")
					} else if ratingVal, err := strconv.Atoi(filterRating); err == nil {
						commentQuery = commentQuery.Where("(animal_comments.metadata->>'session_rating')::int = ?", ratingVal)
					}
				}

				// True count of every matching comment (all filters above,
				// no Limit) - see totalComments' declaration comment.
				if err := commentQuery.Session(&gorm.Session{}).
					Model(&models.AnimalComment{}).
					Count(&totalComments).Error; err != nil {
					respondInternalErrorUnlessCanceled(c, err, "Failed to count comments")
					return
				}

				// Summary stats need every matching comment's metadata, not
				// just the current page - fetched separately (and leanly:
				// just the metadata column, no User/Tags preload) from the
				// bounded page query below so bounding that query for
				// performance can't also silently narrow the summary counts
				// to whatever happened to fit on this page.
				var summaryRows []models.AnimalComment
				if err := commentQuery.Session(&gorm.Session{}).
					Select("metadata").
					Find(&summaryRows).Error; err != nil {
					respondInternalErrorUnlessCanceled(c, err, "Failed to compute activity feed summary")
					return
				}
				for _, row := range summaryRows {
					if row.Metadata == nil {
						continue
					}
					if row.Metadata.BehaviorNotes != "" {
						summary.BehaviorConcernsCount++
					}
					if row.Metadata.MedicalNotes != "" {
						summary.MedicalConcernsCount++
					}
					if row.Metadata.SessionRating > 0 && row.Metadata.SessionRating <= 2 {
						summary.PoorSessionsCount++
					}
				}

				// The actual page of comments to display. Bounded to
				// offset+limit rather than fetched in full - this is the
				// query that caused the incident this fix addresses (it
				// previously had no Limit at all, pulling every comment
				// across every animal in the group). offset+limit (not just
				// limit) is required, not a rounding-friendly shortcut: the
				// final response interleaves comments with announcements by
				// created_at and only then slices out [offset:offset+limit],
				// so anything that could land in that slice - across both
				// sources - has to be fetched first. Any comment that ends
				// up in the true top offset+limit of the *merged* feed must
				// itself be within the top offset+limit of the
				// comments-only list too (at most offset+limit-1 items,
				// comments or announcements, can be more recent than it) -
				// the standard bounded top-K merge argument. Announcements
				// are left unbounded (fetched in full, as before), which
				// trivially satisfies the same "at least top-K" requirement
				// for that side.
				var comments []models.AnimalComment
				if err := commentQuery.Session(&gorm.Session{}).
					Preload("User").
					Preload("Tags").
					Order("created_at DESC").
					Limit(offset + limit).
					Find(&comments).Error; err != nil {
					respondInternalErrorUnlessCanceled(c, err, "Failed to fetch comments")
					return
				}

				for _, comment := range comments {
					animal := animalMap[comment.AnimalID]
					activityItems = append(activityItems, ActivityItem{
						ID:        comment.ID,
						Type:      "comment",
						CreatedAt: comment.CreatedAt,
						UserID:    comment.UserID,
						User:      comment.User.AsAuthor(),
						Content:   comment.Content,
						ImageURL:  comment.ImageURL,
						ImageURLs: comment.ImageURLs,
						AnimalID:  &comment.AnimalID,
						Animal:    &animal,
						Tags:      comment.Tags,
						Metadata:  comment.Metadata,
					})
				}
			}
		}

		// Sort all items by creation time (newest first) - O(n log n)
		sort.Slice(activityItems, func(i, j int) bool {
			return activityItems[i].CreatedAt.After(activityItems[j].CreatedAt)
		})

		// Apply pagination. Slicing is bounded against len(activityItems)
		// purely to stay in-range (activityItems no longer holds every
		// matching comment, just the bounded page fetched above) - the
		// reported total/hasMore below use the true counts instead, not
		// this length.
		sliceLen := len(activityItems)
		start := offset
		if start > sliceLen {
			start = sliceLen
		}
		end := start + limit
		if end > sliceLen {
			end = sliceLen
		}

		paginatedItems := activityItems[start:end]

		// Ensure we return an empty array instead of nil
		if paginatedItems == nil {
			paginatedItems = []ActivityItem{}
		}

		// True total across both sources: announcements are fetched in full
		// above (len(updates) is already an accurate count), comments use
		// the dedicated count query above (totalComments) since the comment
		// fetch itself is now bounded.
		total := int64(totalAnnouncements) + int64(totalCoverageRequests) + totalComments
		hasMore := int64(offset+len(paginatedItems)) < total

		// Return response with pagination metadata and summary
		c.JSON(http.StatusOK, gin.H{
			"items":   paginatedItems,
			"total":   total,
			"limit":   limit,
			"offset":  offset,
			"hasMore": hasMore,
			"summary": summary,
			// So the frontend offers a filter for them only where they show up.
			"includes_coverage_requests": coverageRequestsFeedEnabled(),
		})
	}
}

// splitAndTrim splits a comma-separated string and trims whitespace
func splitAndTrim(s string) []string {
	if s == "" {
		return []string{}
	}
	parts := []string{}
	for _, part := range strings.Split(s, ",") {
		trimmed := strings.TrimSpace(part)
		if trimmed != "" {
			parts = append(parts, trimmed)
		}
	}
	return parts
}
