package handlers

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Postgres is stricter than SQLite about what a grouped query may order by.
func TestGetUserProfileActivityPostgres(t *testing.T) {
	tx := openSearchTestPostgres(t).Begin()
	require.NoError(t, tx.Error)
	defer tx.Rollback()

	unique := time.Now().UnixNano()
	user := models.User{Username: fmt.Sprintf("profile-%d", unique), Email: fmt.Sprintf("profile-%d@example.com", unique), Password: "x"}
	require.NoError(t, tx.Create(&user).Error)
	addGroup := func(name string) models.Group {
		group := models.Group{Name: fmt.Sprintf("%s-%d", name, unique)}
		require.NoError(t, tx.Create(&group).Error)
		return group
	}
	addAnimal := func(group models.Group, name string, notes int) models.Animal {
		animal := models.Animal{GroupID: group.ID, Name: name, Species: "Dog", Status: "available"}
		require.NoError(t, tx.Create(&animal).Error)
		for range notes {
			require.NoError(t, tx.Create(&models.AnimalComment{AnimalID: animal.ID, UserID: user.ID, Content: name}).Error)
		}
		return animal
	}
	dogs, cats, closed := addGroup("Dogs"), addGroup("Cats"), addGroup("Closed")
	addAnimal(dogs, "Juniper", 3)
	addAnimal(dogs, "Mochi", 1)
	addAnimal(cats, "Tater", 2)
	gone := addAnimal(cats, "Gone", 9)
	addAnimal(closed, "Elsewhere", 9)
	require.NoError(t, tx.Delete(&gone).Error)
	require.NoError(t, tx.Delete(&closed).Error)

	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodGet, "/", nil)
	c.Params = gin.Params{{Key: "id", Value: fmt.Sprint(user.ID)}}
	c.Set("user_id", user.ID)
	c.Set("is_admin", false)
	GetUserProfile(tx)(c)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())

	var profile UserProfileResponse
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &profile))
	assert.Equal(t, int64(24), profile.Statistics.TotalComments)
	assert.Equal(t, int64(3), profile.Statistics.AnimalsInteracted)
	assert.Equal(t, &GroupActivityInfo{GroupID: dogs.ID, GroupName: dogs.Name, CommentCount: 4}, profile.Statistics.MostActiveGroup)
	names := []string{}
	for _, animal := range profile.AnimalsInteractedWith {
		names = append(names, animal.AnimalName)
	}
	assert.Equal(t, []string{"Juniper", "Tater", "Mochi"}, names)
	assert.Len(t, profile.RecentComments, 6)
}
