package handlers

import (
	"fmt"
	"testing"
	"time"

	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/stretchr/testify/require"
)

// Escaping a wildcard and combining it with the tag filter's join are up to the database.
func TestGetAnimalCommentsPostgres_Search(t *testing.T) {
	tx := openSearchTestPostgres(t).Begin()
	require.NoError(t, tx.Error)
	defer tx.Rollback()

	unique := time.Now().UnixNano()
	group := models.Group{Name: fmt.Sprintf("NoteSearch-%d", unique)}
	require.NoError(t, tx.Create(&group).Error)
	user := models.User{Username: fmt.Sprintf("notesearch-%d", unique), Email: fmt.Sprintf("notesearch-%d@example.com", unique), Password: "x"}
	require.NoError(t, tx.Create(&user).Error)
	require.NoError(t, tx.Create(&models.UserGroup{UserID: user.ID, GroupID: group.ID}).Error)
	animal := models.Animal{GroupID: group.ID, Name: "Buddy", Species: "Dog", Status: "available"}
	require.NoError(t, tx.Create(&animal).Error)
	tag := models.CommentTag{GroupID: group.ID, Name: "medical", Color: "#ff0000"}
	require.NoError(t, tx.Create(&tag).Error)

	var notes []models.AnimalComment
	for _, content := range noteSearchContents {
		note := models.AnimalComment{AnimalID: animal.ID, UserID: user.ID, Content: content}
		require.NoError(t, tx.Create(&note).Error)
		notes = append(notes, note)
	}
	assertNoteSearch(t, tx, user.ID, group.ID, animal.ID)

	require.NoError(t, tx.Model(&notes[0]).Association("Tags").Append(&tag))
	for q, want := range map[string]int64{"leash": 1, "yard": 0} {
		var found []models.AnimalComment
		query := applyNoteSearch(applyTagFilter(tx.Where("animal_id = ?", animal.ID), []string{"medical"}), q)
		require.NoError(t, query.Find(&found).Error)
		require.Len(t, found, int(want), q)
	}
}
