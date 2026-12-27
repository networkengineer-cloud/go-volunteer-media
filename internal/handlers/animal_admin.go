package handlers

import (
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/authz"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/email"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/embedding"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/middleware"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/shelterclock"
	"gorm.io/gorm"
)

// UpdateAnimalAdmin updates an existing animal by ID (admin only, no group check needed)
func UpdateAnimalAdmin(db *gorm.DB, emailService *email.Service, embedder embedding.Embedder) gin.HandlerFunc {
	return func(c *gin.Context) {
		logger := middleware.GetLogger(c)
		animalID, err := strconv.ParseUint(c.Param("animalId"), 10, 32)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid animal ID"})
			return
		}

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

		// The animal and its bite incidents change together.
		tx := dbCtx.Begin()
		if err := tx.Error; err != nil {
			logger.Error("Failed to update animal", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to update animal"})
			return
		}
		defer tx.Rollback() // does nothing once committed

		var animal models.Animal
		if err := lockAnimals(tx).Preload("Tags").First(&animal, animalID).Error; err != nil {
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
		today := shelterclock.DateOf(now, shelterclock.Location(tx))
		enteredQuarantine := false
		leftQuarantine := req.Status != "" && req.Status != animal.Status && animal.Status == "bite_quarantine"
		var incidentEndDateAtExit *time.Time
		if leftQuarantine {
			resolvedEndDate, err := resolveBQExitEndDate(req.QuarantineEndDate, animal.QuarantineEndDate, animal.QuarantineStartDate, today)
			if err != nil {
				c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
				return
			}
			incidentEndDateAtExit = resolvedEndDate
		}
		var bqStartDate time.Time
		var bqStartDateEdit *time.Time
		if req.Status != "" && req.Status != animal.Status {
			for column, value := range statusChangeUpdates(req.Status, now, today) {
				updates[column] = value
			}
			if req.Status == "bite_quarantine" {
				enteredQuarantine = true
				startDate, endDate, err := resolveNewQuarantineDates(today, req)
				if err != nil {
					c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
					return
				}
				bqStartDate = startDate
				updates["quarantine_start_date"] = startDate
				updates["quarantine_end_date"] = *endDate
				if req.QuarantineApprovalStatus != nil && *req.QuarantineApprovalStatus != "" {
					updates["quarantine_approval_status"] = *req.QuarantineApprovalStatus
					updates["quarantine_approval_date"] = now
				}
				if req.QuarantineIncidentDetails != nil {
					updates["quarantine_incident_details"] = *req.QuarantineIncidentDetails
				}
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

		if err := tx.Model(&animal).Updates(updates).Error; err != nil {
			logger.Error("Failed to update animal", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to update animal"})
			return
		}

		// Reload animal to get updated data
		if err := tx.Preload("Tags").First(&animal, animalID).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to reload animal"})
			return
		}

		if enteredQuarantine {
			incidentDetails := ""
			if req.QuarantineIncidentDetails != nil {
				incidentDetails = *req.QuarantineIncidentDetails
			}
			if err := tx.Create(&models.AnimalBQIncident{
				AnimalID:        animal.ID,
				IncidentDetails: incidentDetails,
				StartDate:       bqStartDate,
			}).Error; err != nil {
				logger.Error("Failed to record BQ incident", err)
				c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to update animal"})
				return
			}
		}
		if leftQuarantine {
			if err := currentBQIncident(tx, animal.ID).Update("end_date", incidentEndDateAtExit).Error; err != nil {
				logger.Error("Failed to close BQ incident", err)
				c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to update animal"})
				return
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
				if err := currentBQIncident(tx, animal.ID).Updates(incidentUpdates).Error; err != nil {
					logger.Error("Failed to update BQ incident", err)
					c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to update animal"})
					return
				}
			}
		}
		if err := tx.Commit().Error; err != nil {
			logger.Error("Failed to update animal", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to update animal"})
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
			sendQuarantineNotificationEmail(db, emailService, &animal)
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

		if req.GroupID == nil && req.Status == nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "No updates provided"})
			return
		}

		if err := db.Transaction(func(tx *gorm.DB) error { return bulkUpdateAnimals(tx, req, time.Now()) }); err != nil {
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

// bulkUpdateAnimals applies req inside tx. An animal whose status really changes
// gets the same dates and bite incident records as from a single-animal update;
// one that already has the status keeps its dates.
func bulkUpdateAnimals(tx *gorm.DB, req BulkUpdateAnimalsRequest, now time.Time) error {
	// Locked in ID order before any update, so that two bulk edits of the same
	// animals wait for each other instead of deadlocking.
	var animals []models.Animal
	if err := lockAnimals(tx).
		Select("id", "status", "quarantine_start_date", "quarantine_end_date").
		Where("id IN ?", req.AnimalIDs).Order("id").Find(&animals).Error; err != nil {
		return err
	}
	if req.GroupID != nil {
		if err := tx.Model(&models.Animal{}).Where("id IN ?", req.AnimalIDs).Update("group_id", *req.GroupID).Error; err != nil {
			return err
		}
	}
	if req.Status == nil {
		return nil
	}

	changing := slices.DeleteFunc(animals, func(a models.Animal) bool { return a.Status == *req.Status })
	if len(changing) == 0 {
		return nil
	}
	ids := make([]uint, len(changing))
	for i, a := range changing {
		ids[i] = a.ID
	}
	today := shelterclock.DateOf(now, shelterclock.Location(tx))
	if err := tx.Model(&models.Animal{}).Where("id IN ?", ids).Updates(statusChangeUpdates(*req.Status, now, today)).Error; err != nil {
		return err
	}

	if *req.Status == "bite_quarantine" {
		incidents := make([]models.AnimalBQIncident, len(ids))
		for i, id := range ids {
			incidents[i] = models.AnimalBQIncident{AnimalID: id, StartDate: today}
		}
		return tx.Create(&incidents).Error
	}
	for _, a := range changing {
		if a.Status != "bite_quarantine" {
			continue
		}
		end, err := resolveBQExitEndDate(NullableTime{}, a.QuarantineEndDate, a.QuarantineStartDate, today)
		if err != nil {
			return err
		}
		if err := currentBQIncident(tx, a.ID).Update("end_date", end).Error; err != nil {
			return err
		}
	}
	return nil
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
