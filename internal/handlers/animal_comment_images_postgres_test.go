package handlers

import (
	"bytes"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/embedding"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/maintenance"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm/clause"
)

// jsonb gives the list back in its own text form, which the cleanup searches.
func TestNoteImagesPostgres(t *testing.T) {
	tx := openSearchTestPostgres(t).Begin()
	require.NoError(t, tx.Error)
	defer tx.Rollback()

	unique := time.Now().UnixNano()
	group := models.Group{Name: fmt.Sprintf("NoteImages-%d", unique)}
	require.NoError(t, tx.Create(&group).Error)
	user := models.User{Username: fmt.Sprintf("noteimages-%d", unique), Email: fmt.Sprintf("noteimages-%d@example.com", unique), Password: "x"}
	require.NoError(t, tx.Create(&user).Error)
	animal := models.Animal{GroupID: group.ID, Name: "Buddy", Species: "Dog", Status: "available"}
	require.NoError(t, tx.Create(&animal).Error)

	first := fmt.Sprintf("/api/images/first-%d", unique)
	second := fmt.Sprintf("/api/images/second-%d", unique)
	for _, url := range []string{first, second} {
		require.NoError(t, tx.Create(&models.AnimalImage{UserID: user.ID, ImageURL: url, CreatedAt: time.Now().AddDate(0, 0, -30)}).Error)
	}
	note := models.AnimalComment{AnimalID: animal.ID, UserID: user.ID, ImageURL: first, ImageURLs: models.ImageList{first, second}}
	require.NoError(t, tx.Create(&note).Error)
	plain := models.AnimalComment{AnimalID: animal.ID, UserID: user.ID, Content: "No photos"}
	require.NoError(t, tx.Create(&plain).Error)

	var read models.AnimalComment
	require.NoError(t, tx.First(&read, note.ID).Error)
	assert.Equal(t, note.ImageURLs, read.ImageURLs)
	var isNull bool
	require.NoError(t, tx.Raw("SELECT image_urls IS NULL FROM animal_comments WHERE id = ?", plain.ID).Scan(&isNull).Error)
	assert.True(t, isNull)

	kept := func() (n int64) {
		require.NoError(t, tx.Model(&models.AnimalImage{}).Where("image_url IN ?", []string{first, second}).Count(&n).Error)
		return n
	}
	_, err := maintenance.CleanupOrphanedImages(tx, 7)
	require.NoError(t, err)
	assert.Equal(t, int64(2), kept())

	require.NoError(t, tx.Delete(&note).Error)
	_, err = maintenance.CleanupOrphanedImages(tx, 7)
	require.NoError(t, err)
	assert.Equal(t, int64(0), kept())

	// A note with photos only has nothing to embed, and emptying one drops the
	// vector of its old text.
	photos := models.AnimalComment{AnimalID: animal.ID, UserID: user.ID, ImageURL: first}
	require.NoError(t, tx.Create(&photos).Error)
	require.NoError(t, embedCommentNow(tx, &embedding.StubEmbedder{}, photos))
	require.NoError(t, embedCommentNow(tx, &embedding.StubEmbedder{}, plain))
	embedded := func(id uint) (ok bool) {
		require.NoError(t, tx.Raw("SELECT embedding IS NOT NULL FROM animal_comments WHERE id = ?", id).Scan(&ok).Error)
		return ok
	}
	assert.False(t, embedded(photos.ID))
	require.True(t, embedded(plain.ID))
	require.NoError(t, tx.Create(&models.UserGroup{UserID: user.ID, GroupID: group.ID}).Error)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodPut, "/", strings.NewReader(fmt.Sprintf(`{"content":"","image_urls":[%q]}`, noteImage(1))))
	c.Request.Header.Set("Content-Type", "application/json")
	c.Set("user_id", user.ID)
	c.Params = gin.Params{
		{Key: "id", Value: fmt.Sprint(group.ID)}, {Key: "animalId", Value: fmt.Sprint(animal.ID)}, {Key: "commentId", Value: fmt.Sprint(plain.ID)},
	}
	UpdateAnimalComment(tx, &embedding.StubEmbedder{})(c)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	assert.False(t, embedded(plain.ID))
}

// Runs all of them at the same moment.
func atOnce(run ...func()) {
	start := make(chan struct{})
	var wg sync.WaitGroup
	for _, f := range run {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			f()
		}()
	}
	close(start)
	wg.Wait()
}

func TestNoteImagesPostgres_AtTheSameTime(t *testing.T) {
	gin.SetMode(gin.TestMode)
	db := openSearchTestPostgres(t)
	unique := time.Now().UnixNano()
	group := models.Group{Name: fmt.Sprintf("NoteImagesRace-%d", unique)}
	require.NoError(t, db.Create(&group).Error)
	user := models.User{Username: fmt.Sprintf("noteimagesrace-%d", unique), Email: fmt.Sprintf("noteimagesrace-%d@example.com", unique), Password: "x"}
	require.NoError(t, db.Create(&user).Error)
	require.NoError(t, db.Create(&models.UserGroup{UserID: user.ID, GroupID: group.ID}).Error)
	animal := models.Animal{GroupID: group.ID, Name: "Buddy", Species: "Dog", Status: "available"}
	require.NoError(t, db.Create(&animal).Error)
	t.Cleanup(func() {
		db.Exec("DELETE FROM comment_histories WHERE comment_id IN (SELECT id FROM animal_comments WHERE animal_id = ?)", animal.ID)
		db.Unscoped().Where("animal_id = ?", animal.ID).Delete(&models.AnimalComment{})
		db.Unscoped().Where("animal_id = ?", animal.ID).Delete(&models.AnimalImage{})
		db.Unscoped().Delete(&animal)
		db.Unscoped().Where("group_id = ?", group.ID).Delete(&models.UserGroup{})
		db.Unscoped().Delete(&user)
		db.Unscoped().Delete(&group)
	})

	call := func(handler gin.HandlerFunc, body string, params ...gin.Param) (int, string) {
		w := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(w)
		c.Request = httptest.NewRequest(http.MethodPut, "/", strings.NewReader(body))
		c.Request.Header.Set("Content-Type", "application/json")
		c.Set("user_id", user.ID)
		c.Params = append(gin.Params{{Key: "id", Value: fmt.Sprint(group.ID)}, {Key: "animalId", Value: fmt.Sprint(animal.ID)}}, params...)
		handler(c)
		return w.Code, w.Body.String()
	}
	remove := func(image models.AnimalImage) func() {
		return func() {
			code, body := call(DeleteAnimalImage(db, &mockStorageProvider{ProviderName: "postgres"}), "", gin.Param{Key: "imageId", Value: fmt.Sprint(image.ID)})
			assert.Equal(t, http.StatusOK, code, body)
		}
	}
	number := 0
	addImage := func() models.AnimalImage {
		number++
		image := models.AnimalImage{AnimalID: &animal.ID, UserID: user.ID, ImageURL: fmt.Sprintf("/api/images/6f1c2b7e-3d2a-4a56-%04d-%012d", number, unique%1e12)}
		require.NoError(t, db.Create(&image).Error)
		return image
	}
	addNote := func(images ...models.AnimalImage) models.AnimalComment {
		note := models.AnimalComment{AnimalID: animal.ID, UserID: user.ID, Content: "A walk"}
		var urls []string
		for _, image := range images {
			urls = append(urls, image.ImageURL)
		}
		storeNoteImages(&note, urls)
		require.NoError(t, db.Create(&note).Error)
		return note
	}
	imagesOf := func(id uint) []string {
		var note models.AnimalComment
		require.NoError(t, db.First(&note, id).Error)
		return noteImages(note)
	}

	t.Run("deleting several images of the same notes", func(t *testing.T) {
		for range 10 {
			a, b, c := addImage(), addImage(), addImage()
			one, other := addNote(a, b, c), addNote(c, b, a)
			atOnce(remove(a), remove(b), remove(c))
			assert.Empty(t, imagesOf(one.ID))
			assert.Empty(t, imagesOf(other.ID))
		}
	})

	t.Run("saving a note while its images are deleted", func(t *testing.T) {
		update := UpdateAnimalComment(db, &embedding.StubEmbedder{})
		for range 25 {
			had, stays, added := addImage(), addImage(), addImage()
			note := addNote(had, stays)
			atOnce(remove(had), remove(added), func() {
				body := fmt.Sprintf(`{"content":"Edited","image_urls":[%q,%q,%q]}`, had.ImageURL, stays.ImageURL, added.ImageURL)
				code, answer := call(update, body, gin.Param{Key: "commentId", Value: fmt.Sprint(note.ID)})
				assert.Equal(t, http.StatusOK, code, answer)
			})
			assert.Equal(t, []string{stays.ImageURL}, imagesOf(note.ID))
			var saved models.AnimalComment
			require.NoError(t, db.First(&saved, note.ID).Error)
			assert.Equal(t, "Edited", saved.Content)
		}
	})

	t.Run("an older app saving a note while a later image is deleted", func(t *testing.T) {
		update := UpdateAnimalComment(db, &embedding.StubEmbedder{})
		for range 25 {
			first, later := addImage(), addImage()
			note := addNote(first, later)
			atOnce(remove(later), func() {
				code, answer := call(update, fmt.Sprintf(`{"content":"Edited","image_url":%q}`, first.ImageURL), gin.Param{Key: "commentId", Value: fmt.Sprint(note.ID)})
				assert.Equal(t, http.StatusOK, code, answer)
			})
			assert.Equal(t, []string{first.ImageURL}, imagesOf(note.ID))
		}
	})

	// Saving a note locks its images by id, so the older one first.
	t.Run("saving a note while one of its images becomes the main one", func(t *testing.T) {
		older, main := addImage(), addImage()
		require.NoError(t, db.Model(&main).Update("is_profile_picture", true).Error)

		saving := db.Begin()
		require.NoError(t, saving.Error)
		defer saving.Rollback()
		lock := func(image models.AnimalImage) error {
			return saving.Clauses(clause.Locking{Strength: "SHARE"}).Select("id").First(&models.AnimalImage{}, image.ID).Error
		}
		var pid int
		require.NoError(t, saving.Raw("SELECT pg_backend_pid()").Scan(&pid).Error)
		require.NoError(t, saving.Exec("SET LOCAL lock_timeout = '5s'").Error)
		require.NoError(t, lock(older))

		done := make(chan struct{})
		go func() {
			defer close(done)
			code, answer := call(SetAnimalProfilePictureGroupScoped(db), "", gin.Param{Key: "imageId", Value: fmt.Sprint(older.ID)})
			assert.Equal(t, http.StatusOK, code, answer)
		}()
		require.Eventually(t, func() bool {
			var waiting int64
			db.Raw("SELECT count(*) FROM pg_stat_activity WHERE ? = ANY(pg_blocking_pids(pid))", pid).Scan(&waiting)
			return waiting > 0
		}, 5*time.Second, 10*time.Millisecond, "it waits for the note")
		assert.NoError(t, lock(main), "it must not hold the other image meanwhile")
		require.NoError(t, saving.Commit().Error)
		<-done
	})

	t.Run("writing a note while its image is deleted", func(t *testing.T) {
		create := CreateAnimalComment(db, &embedding.StubEmbedder{})
		for range 25 {
			image := addImage()
			atOnce(remove(image), func() {
				code, answer := call(create, fmt.Sprintf(`{"content":"New","image_urls":[%q]}`, image.ImageURL))
				assert.Equal(t, http.StatusCreated, code, answer)
			})
			var left int64
			require.NoError(t, db.Model(&models.AnimalComment{}).Where("animal_id = ? AND image_url = ?", animal.ID, image.ImageURL).Count(&left).Error)
			assert.Zero(t, left)
		}
	})

	t.Run("sending the same upload twice", func(t *testing.T) {
		gallery := UploadAnimalImageToGallery(db, &mockStorageProvider{ProviderName: "postgres"})
		picture := testPNG(t)
		for i := range 5 {
			key := fmt.Sprintf("race-%d", i)
			send := func() {
				var body bytes.Buffer
				form := multipart.NewWriter(&body)
				part, err := form.CreateFormFile("image", "photo.png")
				assert.NoError(t, err)
				_, _ = part.Write(picture)
				assert.NoError(t, form.WriteField("upload_key", key))
				assert.NoError(t, form.Close())
				w := httptest.NewRecorder()
				c, _ := gin.CreateTestContext(w)
				c.Request = httptest.NewRequest(http.MethodPost, "/", &body)
				c.Request.Header.Set("Content-Type", form.FormDataContentType())
				c.Set("user_id", user.ID)
				c.Params = gin.Params{{Key: "id", Value: fmt.Sprint(group.ID)}, {Key: "animalId", Value: fmt.Sprint(animal.ID)}}
				gallery(c)
				assert.Equal(t, http.StatusOK, w.Code, w.Body.String())
			}
			atOnce(send, send, send)
			var stored int64
			require.NoError(t, db.Model(&models.AnimalImage{}).Where("user_id = ? AND upload_key = ?", user.ID, key).Count(&stored).Error)
			assert.Equal(t, int64(1), stored)
		}
	})
}
