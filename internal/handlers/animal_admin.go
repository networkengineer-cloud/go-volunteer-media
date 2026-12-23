package handlers

import (
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/authz"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/email"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/embedding"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/middleware"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"gorm.io/gorm"
)

// UpdateAnimalAdmin updates an existing animal by ID (admin only, no group check needed)
func UpdateAnimalAdmin(db *gorm.DB, emailService *email.Service, embedder embedding.Embedder) gin.HandlerFunc {
	return func(c *gin.Context) {
		logger := middleware.GetLogger(c)
		animalID := c.Param("animalId")

		// dbCtx is the request-scoped DB (set once per request by
		// middleware.DBMiddleware) so DB spans nest under the request's
		// trace. sendQuarantineNotificationEmail below spawns a detached
		// goroutine, so it's intentionally passed the original, unscoped
		// `db` instead — using dbCtx there would tie its background email
		// send to a context that gets canceled the instant this handler
		// returns.
		dbCtx := middleware.GetDB(c, db)

		var req AnimalRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": formatValidationError(err)})
			return
		}
		if !isValidApprovalStatus(req.QuarantineApprovalStatus) {
			c.JSON(http.StatusBadRequest, gin.H{"error": "invalid quarantine_approval_status: must be '', 'requested', or 'granted'"})
			return
		}

		var animal models.Animal
		if err := dbCtx.Preload("Tags").First(&animal, animalID).Error; err != nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "Animal not found"})
			return
		}

		// Captured before any field mutations below so it can be compared
		// against the post-update text to decide whether re-embedding is
		// actually necessary — mirrors the same pattern in
		// animal_crud.go's UpdateAnimal.
		oldEmbeddingText := animalEmbeddingText(animal)

		// Build update map with only provided fields
		updates := make(map[string]interface{})
		if req.Name != "" {
			updates["name"] = req.Name
		}
		if req.Species != "" {
			updates["species"] = req.Species
		}
		if req.Breed != "" {
			updates["breed"] = req.Breed
		}
		if req.Age >= 0 && req.Age != animal.Age {
			updates["age"] = req.Age
		}
		if req.EstimatedBirthDate.Valid && req.EstimatedBirthDate.Time != nil {
			updates["estimated_birth_date"] = *req.EstimatedBirthDate.Time
			// Auto-compute Age from birth date to keep fields in sync
			tempAnimal := models.Animal{EstimatedBirthDate: req.EstimatedBirthDate.Time}
			updates["age"] = tempAnimal.AgeYearsFromBirthDate()
		}
		// Always include trainer_notes so it can be cleared by setting an empty value
		updates["trainer_notes"] = req.TrainerNotes
		if req.Description != "" {
			updates["description"] = req.Description
		}
		if req.ImageURL != "" {
			updates["image_url"] = req.ImageURL
		}
		now := time.Now()
		enteredQuarantine := false
		leftQuarantine := req.Status != "" && req.Status != animal.Status && animal.Status == "bite_quarantine"
		var incidentEndDateAtExit *time.Time
		if leftQuarantine {
			resolvedEndDate, err := resolveBQExitEndDate(req.QuarantineEndDate, animal.QuarantineEndDate, animal.QuarantineStartDate, now)
			if err != nil {
				c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
				return
			}
			incidentEndDateAtExit = resolvedEndDate
		}
		var bqStartDate time.Time
		var bqStartDateEdit *time.Time
		if req.Status != "" && req.Status != animal.Status {
			// Track status change
			updates["status"] = req.Status
			updates["last_status_change"] = now

			// Update status-specific dates
			switch req.Status {
			case "available":
				updates["foster_start_date"] = nil
				updates["quarantine_start_date"] = nil
				updates["quarantine_end_date"] = nil
				updates["quarantine_approval_status"] = ""
				updates["quarantine_approval_date"] = nil
				updates["archived_date"] = nil
				updates["quarantine_incident_details"] = ""
			case "foster":
				updates["foster_start_date"] = now
				updates["quarantine_start_date"] = nil
				updates["quarantine_end_date"] = nil
				updates["quarantine_approval_status"] = ""
				updates["quarantine_approval_date"] = nil
				updates["archived_date"] = nil
				updates["quarantine_incident_details"] = ""
			case "bite_quarantine":
				enteredQuarantine = true
				startDate, endDate, err := resolveNewQuarantineDates(now, req)
				if err != nil {
					c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
					return
				}
				bqStartDate = startDate
				updates["quarantine_start_date"] = startDate
				updates["quarantine_end_date"] = *endDate
				// Always start clean, then apply provided value if any
				updates["quarantine_approval_status"] = ""
				updates["quarantine_approval_date"] = nil
				if req.QuarantineApprovalStatus != nil && *req.QuarantineApprovalStatus != "" {
					updates["quarantine_approval_status"] = *req.QuarantineApprovalStatus
					updates["quarantine_approval_date"] = now
				}
				if req.QuarantineIncidentDetails != nil {
					updates["quarantine_incident_details"] = *req.QuarantineIncidentDetails
				}
				updates["foster_start_date"] = nil
				updates["archived_date"] = nil
			case "archived":
				// Always clear approval fields on archive (defensive: approval is only meaningful during quarantine)
				updates["quarantine_approval_status"] = ""
				updates["quarantine_approval_date"] = nil
				updates["archived_date"] = now
				updates["quarantine_incident_details"] = ""
			case "under_vet_care":
				// No dedicated date field for vet care, so clear the same fields as "available"
				updates["foster_start_date"] = nil
				updates["quarantine_start_date"] = nil
				updates["quarantine_end_date"] = nil
				updates["quarantine_approval_status"] = ""
				updates["quarantine_approval_date"] = nil
				updates["archived_date"] = nil
				updates["quarantine_incident_details"] = ""
			case "under_behavior_mod":
				// No dedicated date field for behavior mod, so clear the same fields as "available"
				updates["foster_start_date"] = nil
				updates["quarantine_start_date"] = nil
				updates["quarantine_end_date"] = nil
				updates["quarantine_approval_status"] = ""
				updates["quarantine_approval_date"] = nil
				updates["archived_date"] = nil
				updates["quarantine_incident_details"] = ""
			}
		} else if animal.Status == "bite_quarantine" {
			// Update approval status only when explicitly provided (nil = not sent = no change)
			if req.QuarantineApprovalStatus != nil && *req.QuarantineApprovalStatus != animal.QuarantineApprovalStatus {
				if *req.QuarantineApprovalStatus == "" {
					updates["quarantine_approval_status"] = ""
					updates["quarantine_approval_date"] = nil
				} else {
					updates["quarantine_approval_status"] = *req.QuarantineApprovalStatus
					updates["quarantine_approval_date"] = now
				}
			}
			// Update quarantine start/end dates independently — both fields can change in one request
			newStart, newEnd, err := resolveQuarantineDateEdits(animal.QuarantineStartDate, req)
			if err != nil {
				c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
				return
			}
			if newStart != nil {
				updates["quarantine_start_date"] = *newStart
				bqStartDateEdit = newStart
			}
			if newEnd != nil {
				updates["quarantine_end_date"] = *newEnd
			}
			if req.QuarantineIncidentDetails != nil {
				updates["quarantine_incident_details"] = *req.QuarantineIncidentDetails
			}
		}
		if req.GroupID != 0 {
			updates["group_id"] = req.GroupID
		}

		if len(updates) == 0 {
			c.JSON(http.StatusBadRequest, gin.H{"error": "No updates provided"})
			return
		}

		if err := dbCtx.Model(&animal).Updates(updates).Error; err != nil {
			logger.Error("Failed to update animal", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to update animal"})
			return
		}

		// Reload animal to get updated data
		if err := dbCtx.Preload("Tags").First(&animal, animalID).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to reload animal"})
			return
		}

		// db is the unscoped *gorm.DB (see the comment on dbCtx above) so the
		// detached embed goroutine isn't tied to this request's context.
		if animalEmbeddingText(animal) != oldEmbeddingText {
			embedAnimalAsync(db, embedder, animal)
		} else if embedding.Usable(embedder) {
			if err := embedding.TouchEmbeddingTimestamp(db, "animals", animal.ID, animal.UpdatedAt); err != nil {
				logger.Error("Failed to touch animal embedding timestamp", err)
			}
		}

		if enteredQuarantine {
			incidentDetails := ""
			if req.QuarantineIncidentDetails != nil {
				incidentDetails = *req.QuarantineIncidentDetails
			}
			if err := dbCtx.Create(&models.AnimalBQIncident{
				AnimalID:        animal.ID,
				IncidentDetails: incidentDetails,
				StartDate:       bqStartDate,
			}).Error; err != nil {
				logger.Error("Failed to record BQ incident", err)
			}
			sendQuarantineNotificationEmail(db, emailService, &animal)
		}
		if leftQuarantine {
			if err := dbCtx.Model(&models.AnimalBQIncident{}).
				Where("animal_id = ? AND end_date IS NULL", animal.ID).
				Update("end_date", incidentEndDateAtExit).Error; err != nil {
				logger.Error("Failed to close BQ incident", err)
			}
		}
		if !enteredQuarantine && !leftQuarantine && animal.Status == "bite_quarantine" {
			incidentUpdates := map[string]interface{}{}
			if req.QuarantineIncidentDetails != nil {
				incidentUpdates["incident_details"] = *req.QuarantineIncidentDetails
			}
			if bqStartDateEdit != nil {
				incidentUpdates["start_date"] = *bqStartDateEdit
			}
			if len(incidentUpdates) > 0 {
				if err := dbCtx.Model(&models.AnimalBQIncident{}).
					Where("animal_id = ? AND end_date IS NULL", animal.ID).
					Updates(incidentUpdates).Error; err != nil {
					logger.Error("Failed to update BQ incident", err)
				}
			}
		}

		logger.WithFields(map[string]interface{}{
			"animal_id": animal.ID,
			"updates":   updates,
		}).Info("Updated animal")

		c.JSON(http.StatusOK, animal)
	}
}

// BulkUpdateAnimalsRequest represents the bulk update request
type BulkUpdateAnimalsRequest struct {
	AnimalIDs []uint  `json:"animal_ids" binding:"required"`
	GroupID   *uint   `json:"group_id,omitempty"`
	Status    *string `json:"status,omitempty"`
}

// BulkUpdateAnimals updates multiple animals at once (admin or group admin)
func BulkUpdateAnimals(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		logger := middleware.GetLogger(c)

		subject, ok := authz.SubjectFromContext(c)
		if !ok {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Invalid user context"})
			return
		}

		// Only callers who can manage animals in at least one group (site
		// admins, group admins) can access this endpoint.
		scope, err := authz.GroupsWhere(c.Request.Context(), db, subject, authz.ManageAnimals)
		if err != nil {
			middleware.GetLogger(c).Error("Failed to resolve animal management scope", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to verify permissions"})
			return
		}
		if scope.Empty() {
			c.JSON(http.StatusForbidden, gin.H{"error": "Admin or group admin access required"})
			return
		}

		var req BulkUpdateAnimalsRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": formatValidationError(err)})
			return
		}

		if len(req.AnimalIDs) == 0 {
			c.JSON(http.StatusBadRequest, gin.H{"error": "No animal IDs provided"})
			return
		}

		// Unless the caller can manage animals everywhere, every animal must
		// be in - and any destination group must be - a group they manage.
		if !scope.All {
			if req.GroupID != nil && !scope.Contains(*req.GroupID) {
				c.JSON(http.StatusForbidden, gin.H{"error": "You can only move animals into groups you administer"})
				return
			}

			var animalCount int64
			if err := db.Model(&models.Animal{}).
				Where("id IN ? AND group_id IN ?", req.AnimalIDs, scope.GroupIDs).
				Count(&animalCount).Error; err != nil {
				logger.Error("Failed to verify animal ownership", err)
				c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to verify permissions"})
				return
			}

			if int(animalCount) != len(req.AnimalIDs) {
				c.JSON(http.StatusForbidden, gin.H{"error": "You can only update animals in groups you administer"})
				return
			}
		}

		// Build update map
		updates := make(map[string]interface{})
		if req.GroupID != nil {
			updates["group_id"] = *req.GroupID
		}
		if req.Status != nil {
			updates["status"] = *req.Status
			// Only for animals whose status really changes, as the single-animal
			// updates do. SET expressions see the row's old values.
			updates["last_status_change"] = gorm.Expr(
				"CASE WHEN status <> ? THEN ? ELSE last_status_change END", *req.Status, time.Now())
		}

		if len(updates) == 0 {
			c.JSON(http.StatusBadRequest, gin.H{"error": "No updates provided"})
			return
		}

		// Perform bulk update
		if err := db.Model(&models.Animal{}).Where("id IN ?", req.AnimalIDs).Updates(updates).Error; err != nil {
			logger.Error("Failed to bulk update animals", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to update animals"})
			return
		}

		logger.WithFields(map[string]interface{}{
			"count":    len(req.AnimalIDs),
			"group_id": req.GroupID,
			"status":   req.Status,
		}).Info("Bulk updated animals")

		c.JSON(http.StatusOK, gin.H{
			"message": fmt.Sprintf("Successfully updated %d animals", len(req.AnimalIDs)),
			"count":   len(req.AnimalIDs),
		})
	}
}

// GetAllAnimals returns all animals (admin or group admin, for bulk edit page)
func GetAllAnimals(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		db := middleware.GetDB(c, db)
		subject, ok := authz.SubjectFromContext(c)
		if !ok {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Invalid user context"})
			return
		}

		// Only callers who can manage animals in at least one group (site
		// admins, group admins) can access this endpoint.
		scope, err := authz.GroupsWhere(c.Request.Context(), db, subject, authz.ManageAnimals)
		if err != nil {
			middleware.GetLogger(c).Error("Failed to resolve animal management scope", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to verify permissions"})
			return
		}
		if scope.Empty() {
			c.JSON(http.StatusForbidden, gin.H{"error": "Admin or group admin access required"})
			return
		}

		// Build query with filters
		query := db.Model(&models.Animal{})

		// Unless the caller can manage animals everywhere, only show animals
		// from groups they manage
		if !scope.All {
			query = query.Where("group_id IN ?", scope.GroupIDs)
		}

		// Status filter
		status := c.Query("status")
		if status != "" && status != "all" {
			query = query.Where("status = ?", status)
		}

		// Group filter
		groupID := c.Query("group_id")
		if groupID != "" {
			query = query.Where("group_id = ?", groupID)
		}

		// Name search filter
		nameSearch := c.Query("name")
		if nameSearch != "" {
			// Escape SQL wildcards to prevent unintended pattern matching
			escaped := escapeSQLWildcards(strings.ToLower(nameSearch))
			query = query.Where("LOWER(name) LIKE ?", "%"+escaped+"%")
		}

		var animals []models.Animal
		if err := query.Preload("Tags").Order("group_id, name").Find(&animals).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to fetch animals"})
			return
		}

		c.JSON(http.StatusOK, animals)
	}
}
