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
	tater := addAnimal(cats, "Tater", 1)
	require.NoError(t, tx.Create(&models.AnimalComment{
		AnimalID: tater.ID, UserID: user.ID, CreatedAt: time.Now().Add(time.Minute),
		ImageURL: "/a", ImageURLs: models.ImageList{"/a", "/b"}, Metadata: &models.SessionMetadata{SessionGoal: "Walk"},
	}).Error)
	gone := addAnimal(cats, "Gone", 9)
	addAnimal(closed, "Elsewhere", 9)
	require.NoError(t, tx.Delete(&gone).Error)
	require.NoError(t, tx.Delete(&closed).Error)

	get := func(address string) (profile UserProfileResponse) {
		w := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(w)
		c.Request = httptest.NewRequest(http.MethodGet, address, nil)
		c.Params = gin.Params{{Key: "id", Value: fmt.Sprint(user.ID)}}
		c.Set("user_id", user.ID)
		c.Set("is_admin", false)
		GetUserProfile(tx)(c)
		require.Equal(t, http.StatusOK, w.Code, w.Body.String())
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &profile))
		return profile
	}

	profile := get("/")
	assert.Equal(t, int64(24), profile.Statistics.TotalComments)
	assert.Equal(t, int64(3), profile.Statistics.AnimalsInteracted)
	assert.Equal(t, &GroupActivityInfo{GroupID: dogs.ID, GroupName: dogs.Name, CommentCount: 4}, profile.Statistics.MostActiveGroup)
	names := []string{}
	for _, animal := range profile.AnimalsInteractedWith {
		names = append(names, animal.AnimalName)
	}
	assert.Equal(t, []string{"Juniper", "Tater", "Mochi"}, names)
	require.Len(t, profile.RecentComments, 6)
	assert.Equal(t, models.ImageList{"/a", "/b"}, profile.RecentComments[0].ImageURLs)
	require.NotNil(t, profile.RecentComments[0].Metadata)
	assert.Equal(t, "Walk", profile.RecentComments[0].Metadata.SessionGoal)
	assert.Nil(t, profile.RecentComments[1].Metadata)

	for i := range 20 {
		addAnimal(dogs, fmt.Sprintf("Dog %d", i), 1)
	}
	assert.Len(t, get("/").AnimalsInteractedWith, 20)
	assert.Len(t, get("/?animals=all").AnimalsInteractedWith, 23)
}
