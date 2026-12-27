package handlers

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/authz"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/email"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/embedding"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/logging"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/middleware"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/shelterclock"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/telemetry"
	"go.opentelemetry.io/otel/metric"
	"gorm.io/gorm"
)

// escapeSQLWildcards escapes SQL wildcard characters (%, _) in user input
// to prevent unintended pattern matching in LIKE queries
func escapeSQLWildcards(input string) string {
	// Escape backslash first to prevent double-escaping
	result := strings.ReplaceAll(input, "\\", "\\\\")
	// Escape SQL wildcard characters
	result = strings.ReplaceAll(result, "%", "\\%")
	result = strings.ReplaceAll(result, "_", "\\_")
	return result
}

// animalWithCounts extends Animal with photo/video counts.
type animalWithCounts struct {
	models.Animal
	ImageCount int `json:"image_count"`
	VideoCount int `json:"video_count"`
}

// buildQuarantineEmail returns the subject and body for a bite-quarantine
// notification email for the given animal.
func buildQuarantineEmail(animal *models.Animal) (string, string) {
	const dateLayout = "January 2, 2006"
	start := ""
	if animal.QuarantineStartDate != nil {
		start = animal.QuarantineStartDate.Format(dateLayout)
	}
	end := ""
	if animal.QuarantineEndDate != nil {
		end = animal.QuarantineEndDate.Format(dateLayout)
	}
	title := fmt.Sprintf("🚨 Bite Quarantine: %s", animal.Name)
	body := fmt.Sprintf(
		"%s has been placed in bite quarantine.\n\nQuarantine Start: %s\nQuarantine End: %s\n\nIncident Details:\n%s",
		animal.Name, start, end, animal.QuarantineIncidentDetails,
	)
	return title, body
}

// sendQuarantineNotificationEmail asynchronously emails group members about a
// new bite-quarantine incident. It is a no-op when the email service is
// unavailable or there are no incident details to report.
func sendQuarantineNotificationEmail(db *gorm.DB, emailService *email.Service, animal *models.Animal) {
	if emailService == nil || !emailService.IsConfigured() {
		return
	}
	if strings.TrimSpace(animal.QuarantineIncidentDetails) == "" {
		return
	}
	title, content := buildQuarantineEmail(animal)
	groupID := animal.GroupID
	go func() {
		bgCtx := context.Background()
		if err := sendGroupAnnouncementEmails(bgCtx, db, emailService, groupID, title, content); err != nil {
			logging.WithContext(bgCtx).Error("Error sending bite quarantine notification emails", err)
		}
	}()
}

// GetAnimals returns all animals in a group with optional filtering
func GetAnimals(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		groupID := c.Param("id")

		// Check access
		if !callerCan(c, db, authz.ViewGroup, groupID) {
			c.JSON(http.StatusForbidden, gin.H{"error": "Access denied"})
			return
		}

		query := GroupAnimalsQuery(db, groupID, c.Query("status"), c.Query("name"))

		var baseAnimals []models.Animal
		if err := query.Preload("Tags").Find(&baseAnimals).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to fetch animals"})
			return
		}

		// Collect IDs for count subquery
		type countRow struct {
			AnimalID   uint `gorm:"column:animal_id"`
			ImageCount int  `gorm:"column:image_count"`
			VideoCount int  `gorm:"column:video_count"`
		}
		ids := make([]uint, len(baseAnimals))
		for i, a := range baseAnimals {
			ids[i] = a.ID
		}
		var counts []countRow
		if len(ids) > 0 {
			// Best-effort: counts remain zero on error so the list still renders.
			if result := db.Raw(`
				SELECT a.id AS animal_id,
					COUNT(DISTINCT ai.id) AS image_count,
					COUNT(DISTINCT av.id) AS video_count
				FROM animals a
				LEFT JOIN animal_images ai ON ai.animal_id = a.id
				LEFT JOIN animal_videos av ON av.animal_id = a.id
				WHERE a.id IN ?
				GROUP BY a.id`, ids).Scan(&counts); result.Error != nil {
				log.Printf("GetAnimals: failed to fetch media counts: %v", result.Error)
			}
		}
		countMap := make(map[uint]countRow, len(counts))
		for _, cr := range counts {
			countMap[cr.AnimalID] = cr
		}

		animals := make([]animalWithCounts, len(baseAnimals))
		for i, a := range baseAnimals {
			animals[i] = animalWithCounts{
				Animal:     a,
				ImageCount: countMap[a.ID].ImageCount,
				VideoCount: countMap[a.ID].VideoCount,
			}
		}

		c.JSON(http.StatusOK, animals)
	}
}

// GetAnimal returns a specific animal by ID
func GetAnimal(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		groupID := c.Param("id")
		animalID := c.Param("animalId")

		// Check access
		if !callerCan(c, db, authz.ViewGroup, groupID) {
			c.JSON(http.StatusForbidden, gin.H{"error": "Access denied"})
			return
		}

		var animal models.Animal
		if err := AnimalProfileQuery(db).Preload("BQIncidents").Where("id = ? AND group_id = ?", animalID, groupID).First(&animal).Error; err != nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "Animal not found"})
			return
		}
		if len(animal.BQIncidents) > 0 {
			// Only past quarantines: the page shows the current one from the
			// animal's own fields.
			history, ongoing := BQHistory(animal, shelterclock.Location(db))
			animal.BQIncidents = slices.DeleteFunc(history, func(b models.AnimalBQIncident) bool { return b.ID == ongoing })
		}

		// Best-effort: without them the page still renders.
		var images, videos int64
		if err := db.Model(&models.AnimalImage{}).Where("animal_id = ?", animal.ID).Count(&images).Error; err != nil {
			log.Printf("GetAnimal: failed to count photos: %v", err)
		}
		if err := db.Model(&models.AnimalVideo{}).Where("animal_id = ?", animal.ID).Count(&videos).Error; err != nil {
			log.Printf("GetAnimal: failed to count videos: %v", err)
		}

		c.JSON(http.StatusOK, animalWithCounts{Animal: animal, ImageCount: int(images), VideoCount: int(videos)})
	}
}

// CreateAnimal creates a new animal in a group
func CreateAnimal(db *gorm.DB, emailService *email.Service, embedder embedding.Embedder) gin.HandlerFunc {
	meter := telemetry.Meter("internal/handlers/animal_crud")
	animalsCreated := telemetry.NewInstrument("animals.created", func() (metric.Int64Counter, error) {
		return meter.Int64Counter(
			"animals.created",
			metric.WithDescription("Animals successfully created"),
		)
	})

	return func(c *gin.Context) {
		// rawDB is captured before the shadow below so the detached
		// goroutine spawned by sendQuarantineNotificationEmail gets the
		// unscoped db, not one bound to this request's context (which is
		// canceled the instant this handler returns). See the same pattern
		// documented in animal_admin.go's UpdateAnimalAdmin.
		rawDB := db
		db := middleware.GetDB(c, db)
		groupID := c.Param("id")
		userID, _ := c.Get("user_id")

		// Check for group admin or site admin access
		if !callerCan(c, db, authz.ManageAnimals, groupID) {
			c.JSON(http.StatusForbidden, gin.H{"error": "Admin access required"})
			return
		}

		var req AnimalRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": formatValidationError(err)})
			return
		}
		if !isValidApprovalStatus(req.QuarantineApprovalStatus) {
			c.JSON(http.StatusBadRequest, gin.H{"error": "invalid quarantine_approval_status: must be '', 'requested', or 'granted'"})
			return
		}

		gid, err := strconv.ParseUint(groupID, 10, 32)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid group ID"})
			return
		}

		now := time.Now()

		// Use provided arrival_date if available, otherwise use current time
		arrivalDate := &now
		if req.ArrivalDate.Valid && req.ArrivalDate.Time != nil {
			arrivalDate = req.ArrivalDate.Time
		}

		animal := models.Animal{
			GroupID:          uint(gid),
			Name:             req.Name,
			Species:          req.Species,
			Breed:            req.Breed,
			Age:              req.Age,
			Description:      req.Description,
			TrainerNotes:     req.TrainerNotes,
			ImageURL:         req.ImageURL,
			Status:           req.Status,
			ArrivalDate:      arrivalDate,
			LastStatusChange: &now,
		}

		// Set estimated birth date if provided
		if req.EstimatedBirthDate.Valid && req.EstimatedBirthDate.Time != nil {
			animal.EstimatedBirthDate = req.EstimatedBirthDate.Time
			// Auto-compute Age (whole years) from birth date for backward compatibility
			animal.Age = animal.AgeYearsFromBirthDate()
		}

		if animal.Status == "" {
			animal.Status = "available"
		}

		// Set status-specific dates based on initial status
		switch animal.Status {
		case "foster":
			animal.FosterStartDate = &now
		case "bite_quarantine":
			startDate, endDate, err := resolveNewQuarantineDates(shelterclock.DateOf(now, shelterclock.Location(db)), req)
			if err != nil {
				c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
				return
			}
			animal.QuarantineStartDate = &startDate
			animal.QuarantineEndDate = endDate
			// Set bite quarantine permission status if provided
			if req.QuarantineApprovalStatus != nil && *req.QuarantineApprovalStatus != "" {
				animal.QuarantineApprovalStatus = *req.QuarantineApprovalStatus
				animal.QuarantineApprovalDate = &now
			}
			if req.QuarantineIncidentDetails != nil {
				animal.QuarantineIncidentDetails = *req.QuarantineIncidentDetails
			}
		case "archived":
			animal.ArchivedDate = &now
		case "under_vet_care":
			// No dedicated date field for vet care; LastStatusChange (set elsewhere) is sufficient.
		case "under_behavior_mod":
			// No dedicated date field for behavior mod; LastStatusChange (set elsewhere) is sufficient.
		}

		if req.IsReturned != nil {
			animal.IsReturned = *req.IsReturned
		}

		if err := db.Create(&animal).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to create animal"})
			return
		}
		animalsCreated.Add(c.Request.Context(), 1)

		embedAnimalAsync(rawDB, embedder, animal)

		if animal.Status == "bite_quarantine" {
			if err := db.Create(&models.AnimalBQIncident{
				AnimalID:        animal.ID,
				IncidentDetails: animal.QuarantineIncidentDetails,
				StartDate:       *animal.QuarantineStartDate,
			}).Error; err != nil {
				// Log error but don't fail the create
				_ = c.Error(err)
			}
			sendQuarantineNotificationEmail(rawDB, emailService, &animal)
		}

		// If an image_url was provided, link any unlinked images with this URL to this animal
		// Only link images uploaded by the current user to prevent race conditions
		if req.ImageURL != "" {
			if userIDUint, ok := userID.(uint); ok {
				if err := db.Model(&models.AnimalImage{}).
					Where("image_url = ? AND animal_id IS NULL AND user_id = ?", req.ImageURL, userIDUint).
					Update("animal_id", animal.ID).Error; err != nil {
					// Log error with context but don't fail the creation
					logger := middleware.GetLogger(c)
					logger.WithFields(map[string]interface{}{
						"animal_id": animal.ID,
						"image_url": req.ImageURL,
						"user_id":   userIDUint,
					}).Error("Failed to link uploaded images to animal", err)
				}
			}
		}

		c.JSON(http.StatusCreated, animal)
	}
}

// UpdateAnimal updates an existing animal
func UpdateAnimal(db *gorm.DB, emailService *email.Service, embedder embedding.Embedder) gin.HandlerFunc {
	return func(c *gin.Context) {
		// rawDB is captured before the shadow below so the detached
		// goroutine spawned by sendQuarantineNotificationEmail gets the
		// unscoped db, not one bound to this request's context (which is
		// canceled the instant this handler returns). See the same pattern
		// documented in animal_admin.go's UpdateAnimalAdmin.
		rawDB := db
		db := middleware.GetDB(c, db)
		groupID := c.Param("id")
		animalID := c.Param("animalId")
		userID, _ := c.Get("user_id")

		// Check for group admin or site admin access
		if !callerCan(c, db, authz.ManageAnimals, groupID) {
			c.JSON(http.StatusForbidden, gin.H{"error": "Admin access required"})
			return
		}

		var req AnimalRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": formatValidationError(err)})
			return
		}
		if !isValidApprovalStatus(req.QuarantineApprovalStatus) {
			c.JSON(http.StatusBadRequest, gin.H{"error": "invalid quarantine_approval_status: must be '', 'requested', or 'granted'"})
			return
		}

		// The animal, its name history and its bite incidents change together.
		tx := db.Begin()
		if err := tx.Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to update animal"})
			return
		}
		defer tx.Rollback() // does nothing once committed

		var animal models.Animal
		if err := lockAnimals(tx).Preload("Tags").Where("id = ? AND group_id = ?", animalID, groupID).First(&animal).Error; err != nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "Animal not found"})
			return
		}

		// Captured before any field mutations below so it can be compared
		// against the post-save text to decide whether re-embedding is
		// actually necessary (e.g. a pure quarantine-status/approval-status
		// edit doesn't change the embedded text at all).
		oldEmbeddingText := animalEmbeddingText(animal)

		// Track name changes
		oldName := animal.Name
		if req.Name != oldName {
			// Create name history record
			changedByID, ok := middleware.GetUserID(c)
			if !ok {
				c.JSON(http.StatusInternalServerError, gin.H{"error": "User context not found"})
				return
			}
			nameHistory := models.AnimalNameHistory{
				AnimalID:  animal.ID,
				OldName:   oldName,
				NewName:   req.Name,
				ChangedBy: changedByID,
			}
			if err := tx.Create(&nameHistory).Error; err != nil {
				_ = c.Error(err)
				c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to update animal"})
				return
			}
		}

		// Track status changes
		oldStatus := animal.Status
		newStatus := req.Status
		now := time.Now()
		today := shelterclock.DateOf(now, shelterclock.Location(tx))
		enteredQuarantine := false
		leftQuarantine := newStatus != "" && newStatus != oldStatus && oldStatus == "bite_quarantine"
		var incidentEndDateAtExit *time.Time
		if leftQuarantine {
			resolvedEndDate, err := resolveBQExitEndDate(req.QuarantineEndDate, animal.QuarantineEndDate, animal.QuarantineStartDate, today)
			if err != nil {
				c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
				return
			}
			incidentEndDateAtExit = resolvedEndDate
		}
		midBQEdit := false
		var midBQStartDate *time.Time
		if newStatus != "" && newStatus != oldStatus {
			animal.LastStatusChange = &now
			enteredQuarantine = newStatus == "bite_quarantine" && oldStatus != "bite_quarantine"

			// Update status-specific dates
			switch newStatus {
			case "available":
				// When moving back to available from archived, reset arrival date
				if oldStatus == "archived" {
					animal.ArrivalDate = &now
				}
				// Clear specific status dates and approval when leaving quarantine
				animal.FosterStartDate = nil
				animal.QuarantineStartDate = nil
				animal.QuarantineEndDate = nil
				animal.QuarantineApprovalStatus = ""
				animal.QuarantineApprovalDate = nil
				animal.ArchivedDate = nil
				animal.QuarantineIncidentDetails = ""
			case "foster":
				animal.FosterStartDate = &now
				animal.QuarantineStartDate = nil
				animal.QuarantineEndDate = nil
				animal.QuarantineApprovalStatus = ""
				animal.QuarantineApprovalDate = nil
				animal.ArchivedDate = nil
				animal.QuarantineIncidentDetails = ""
			case "bite_quarantine":
				startDate, endDate, err := resolveNewQuarantineDates(today, req)
				if err != nil {
					c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
					return
				}
				animal.QuarantineStartDate = &startDate
				animal.QuarantineEndDate = endDate
				// Always start clean, then apply provided value if any
				animal.QuarantineApprovalStatus = ""
				animal.QuarantineApprovalDate = nil
				animal.QuarantineIncidentDetails = ""
				if req.QuarantineApprovalStatus != nil && *req.QuarantineApprovalStatus != "" {
					animal.QuarantineApprovalStatus = *req.QuarantineApprovalStatus
					animal.QuarantineApprovalDate = &now
				}
				if req.QuarantineIncidentDetails != nil {
					animal.QuarantineIncidentDetails = *req.QuarantineIncidentDetails
				}
				animal.FosterStartDate = nil
				animal.ArchivedDate = nil
			case "archived":
				// Always clear approval fields on archive (defensive: approval is only meaningful during quarantine)
				animal.QuarantineApprovalStatus = ""
				animal.QuarantineApprovalDate = nil
				animal.ArchivedDate = &now
				animal.QuarantineIncidentDetails = ""
			case "under_vet_care":
				// No dedicated date field for vet care, so clear the same fields as "available"
				animal.FosterStartDate = nil
				animal.QuarantineStartDate = nil
				animal.QuarantineEndDate = nil
				animal.QuarantineApprovalStatus = ""
				animal.QuarantineApprovalDate = nil
				animal.ArchivedDate = nil
				animal.QuarantineIncidentDetails = ""
			case "under_behavior_mod":
				// No dedicated date field for behavior mod, so clear the same fields as "available"
				animal.FosterStartDate = nil
				animal.QuarantineStartDate = nil
				animal.QuarantineEndDate = nil
				animal.QuarantineApprovalStatus = ""
				animal.QuarantineApprovalDate = nil
				animal.ArchivedDate = nil
				animal.QuarantineIncidentDetails = ""
			}
			animal.Status = newStatus
		} else if animal.Status == "bite_quarantine" {
			midBQEdit = true
			// Update approval status only when explicitly provided (nil = not sent = no change)
			if req.QuarantineApprovalStatus != nil && *req.QuarantineApprovalStatus != animal.QuarantineApprovalStatus {
				if *req.QuarantineApprovalStatus == "" {
					animal.QuarantineApprovalStatus = ""
					animal.QuarantineApprovalDate = nil
				} else {
					animal.QuarantineApprovalStatus = *req.QuarantineApprovalStatus
					animal.QuarantineApprovalDate = &now
				}
			}
			// Update quarantine start/end dates independently — both fields can change in one request
			newStart, newEnd, err := resolveQuarantineDateEdits(animal.QuarantineStartDate, req)
			if err != nil {
				c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
				return
			}
			if newStart != nil {
				animal.QuarantineStartDate = newStart
				midBQStartDate = newStart
			}
			if newEnd != nil {
				animal.QuarantineEndDate = newEnd
			}
			if req.QuarantineIncidentDetails != nil {
				animal.QuarantineIncidentDetails = *req.QuarantineIncidentDetails
			}
		}

		if req.IsReturned != nil {
			animal.IsReturned = *req.IsReturned
		}

		// Update arrival_date if provided
		if req.ArrivalDate.Valid && req.ArrivalDate.Time != nil {
			animal.ArrivalDate = req.ArrivalDate.Time
		}

		// Update estimated birth date if provided
		if req.EstimatedBirthDate.Valid && req.EstimatedBirthDate.Time != nil {
			animal.EstimatedBirthDate = req.EstimatedBirthDate.Time
		}

		// Update other fields
		animal.Name = req.Name
		animal.Species = req.Species
		animal.Breed = req.Breed
		animal.Age = req.Age
		animal.Description = req.Description
		animal.TrainerNotes = req.TrainerNotes
		animal.ImageURL = req.ImageURL

		// Auto-compute Age from birth date if set
		if animal.EstimatedBirthDate != nil {
			animal.Age = animal.AgeYearsFromBirthDate()
		}

		if err := tx.Save(&animal).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to update animal"})
			return
		}

		if enteredQuarantine {
			if err := tx.Create(&models.AnimalBQIncident{
				AnimalID:        animal.ID,
				IncidentDetails: animal.QuarantineIncidentDetails,
				StartDate:       *animal.QuarantineStartDate,
			}).Error; err != nil {
				_ = c.Error(err)
				c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to update animal"})
				return
			}
		}
		if leftQuarantine {
			if err := currentBQIncident(tx, animal.ID).Update("end_date", incidentEndDateAtExit).Error; err != nil {
				_ = c.Error(err)
				c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to update animal"})
				return
			}
		}
		if midBQEdit {
			incidentUpdates := map[string]interface{}{}
			if req.QuarantineIncidentDetails != nil {
				incidentUpdates["incident_details"] = *req.QuarantineIncidentDetails
			}
			if midBQStartDate != nil {
				incidentUpdates["start_date"] = *midBQStartDate
			}
			if len(incidentUpdates) > 0 {
				if err := currentBQIncident(tx, animal.ID).Updates(incidentUpdates).Error; err != nil {
					_ = c.Error(err)
					c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to update animal"})
					return
				}
			}
		}
		if err := tx.Commit().Error; err != nil {
			_ = c.Error(err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to update animal"})
			return
		}

		// Skip the embed call entirely when none of the embedded fields
		// actually changed (e.g. a pure quarantine/approval-status edit) —
		// the reconciliation sweep only ever retries rows that are actually
		// stale, so nothing is lost by not re-embedding unchanged text. When
		// skipped, embedding_updated_at is touched forward to the new
		// updated_at instead: the save above always bumps updated_at
		// regardless of which fields changed, so without this the sweep
		// would see the row as stale on its very next tick and re-embed the
		// exact unchanged text anyway.
		if animalEmbeddingText(animal) != oldEmbeddingText {
			embedAnimalAsync(rawDB, embedder, animal)
		} else if embedding.Usable(embedder) {
			if err := embedding.TouchEmbeddingTimestamp(rawDB, "animals", animal.ID, animal.UpdatedAt); err != nil {
				logging.WithField("error", err.Error()).Warn("Failed to touch animal embedding timestamp")
			}
		}

		if enteredQuarantine {
			sendQuarantineNotificationEmail(rawDB, emailService, &animal)
		}

		// If an image_url was provided, link any unlinked images with this URL to this animal
		// Only link images uploaded by the current user to prevent race conditions
		if req.ImageURL != "" {
			if userIDUint, ok := userID.(uint); ok {
				if err := db.Model(&models.AnimalImage{}).
					Where("image_url = ? AND animal_id IS NULL AND user_id = ?", req.ImageURL, userIDUint).
					Update("animal_id", animal.ID).Error; err != nil {
					// Log error with context but don't fail the update
					logger := middleware.GetLogger(c)
					logger.WithFields(map[string]interface{}{
						"animal_id": animal.ID,
						"image_url": req.ImageURL,
						"user_id":   userIDUint,
					}).Error("Failed to link uploaded images to animal", err)
				}
			}
		}

		c.JSON(http.StatusOK, animal)
	}
}

// DeleteAnimal deletes an animal
func DeleteAnimal(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		groupID := c.Param("id")
		animalID := c.Param("animalId")

		// Check for group admin or site admin access
		if !callerCan(c, db, authz.ManageAnimals, groupID) {
			c.JSON(http.StatusForbidden, gin.H{"error": "Admin access required"})
			return
		}

		if err := db.Where("id = ? AND group_id = ?", animalID, groupID).Delete(&models.Animal{}).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to delete animal"})
			return
		}

		c.JSON(http.StatusOK, gin.H{"message": "Animal deleted successfully"})
	}
}
