package handlers

import (
	"net/http"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/stretchr/testify/require"
)

// Only Postgres refuses to delete a tag for good that an animal or a note still has.
func TestTagName_PostgresCanBeUsedAgainAfterATagInUse(t *testing.T) {
	gin.SetMode(gin.TestMode)
	db := openSearchTestPostgres(t)
	user, group, animals := postgresAnimals(t, db, "Rex")
	rex := animals[0]
	t.Cleanup(func() {
		notes := db.Unscoped().Model(&models.AnimalComment{}).Select("id").Where("animal_id = ?", rex.ID)
		db.Exec("DELETE FROM animal_comment_tags WHERE animal_comment_id IN (?)", notes)
		db.Unscoped().Where("animal_id = ?", rex.ID).Delete(&models.AnimalComment{})
		db.Exec("DELETE FROM animal_animal_tags WHERE animal_id = ?", rex.ID)
		db.Unscoped().Where("group_id = ?", group.ID).Delete(&models.CommentTag{})
		db.Unscoped().Where("group_id = ?", group.ID).Delete(&models.AnimalTag{})
	})

	muddy := models.AnimalTag{GroupID: group.ID, Name: "muddy", Category: "behavior", Color: "#22c55e"}
	require.NoError(t, db.Create(&muddy).Error)
	require.NoError(t, db.Model(rex).Association("Tags").Append(&muddy))
	require.Equal(t, http.StatusOK, sendTagAs(db, DeleteAnimalTag, user.ID, group.ID, muddy.ID, nil).Code)
	created := sendTagAs(db, CreateAnimalTag, user.ID, group.ID, 0, AnimalTagRequest{Name: "muddy", Category: "behavior", Color: "#22c55e"})
	require.Equal(t, http.StatusCreated, created.Code, created.Body.String())

	limps := models.CommentTag{GroupID: group.ID, Name: "limps", Color: "#22c55e"}
	require.NoError(t, db.Create(&limps).Error)
	note := models.AnimalComment{AnimalID: rex.ID, UserID: user.ID, Content: "Limps", Tags: []models.CommentTag{limps}}
	require.NoError(t, db.Create(&note).Error)
	require.Equal(t, http.StatusOK, sendTagAs(db, DeleteCommentTag, user.ID, group.ID, limps.ID, nil).Code)
	created = sendTagAs(db, CreateCommentTag, user.ID, group.ID, 0, CommentTagRequest{Name: "limps", Color: "#22c55e"})
	require.Equal(t, http.StatusCreated, created.Code, created.Body.String())
}
