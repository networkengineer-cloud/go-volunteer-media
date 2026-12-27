package handlers

import (
	"bytes"
	"context"
	"encoding/binary"
	"hash/crc32"
	"image"
	"image/jpeg"
	"image/png"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// pngClaiming returns a tiny PNG whose header says it is width x height.
func pngClaiming(t *testing.T, width, height uint32, img image.Image) []byte {
	t.Helper()
	var buf bytes.Buffer
	require.NoError(t, png.Encode(&buf, img))
	b := buf.Bytes()
	binary.BigEndian.PutUint32(b[16:], width)
	binary.BigEndian.PutUint32(b[20:], height)
	binary.BigEndian.PutUint32(b[29:], crc32.ChecksumIEEE(b[12:29]))
	return b
}

// progressiveJPEG returns the headers of a progressive JPEG whose components have
// the given sampling factors.
func progressiveJPEG(width, height uint16, sampling ...byte) []byte {
	return jpegHeaders(0xC2, width, height, []byte{1, 2, 3, 4}, sampling...)
}

// jpegHeaders returns a JPEG without picture data. A comment before the frame
// header holds a decoy for a check that stops at the first thing that looks like
// one.
func jpegHeaders(marker byte, width, height uint16, ids []byte, sampling ...byte) []byte {
	var n byte
	for range sampling {
		n++
	}
	frame := binary.BigEndian.AppendUint16([]byte{marker, 0, 8 + 3*n, 8}, height)
	frame = append(binary.BigEndian.AppendUint16(frame, width), n)
	b := append([]byte{0xFF, 0xD8, 0xFF, 0xFE, 0, 15, 0xFF}, frame...) // 15 is the comment's length
	b = append(b, 0, 0, 0)
	// Fill bytes are allowed before a marker.
	b = append(append(b, 0xFF, 0xFF, 0xFF), frame...)
	for i, s := range sampling {
		b = append(b, ids[i], s, 0)
	}
	return append(b, 0xFF, 0xDA, 0, 2)
}

// lateRGB makes a JPEG say that it is JFIF, so YCbCr, before its frame header
// and take that back after it. image.DecodeConfig stops in between.
func lateRGB(jpegFile []byte, after string) []byte {
	const jfif = "\xFF\xE0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00"
	const notJFIF = "\xFF\xE0\x00\x07OTHER"
	headers, scan := jpegFile[2:len(jpegFile)-4], jpegFile[len(jpegFile)-4:]
	return []byte("\xFF\xD8" + jfif + string(headers) + notJFIF + after + string(scan))
}

func TestProcessImage(t *testing.T) {
	small := image.Rect(0, 0, 1, 1)
	// Go 1.25 can't decode these kinds of subsampling at all; later versions can.
	unusualSampling := errProgressiveTooLarge
	if _, err := jpeg.DecodeConfig(bytes.NewReader(progressiveJPEG(16, 16, 0x22, 0x21, 0x11))); err != nil {
		unusualSampling = errInvalidImage
	}
	for name, tt := range map[string]struct {
		data []byte
		want error
	}{
		"60 megapixels":            {pngClaiming(t, 10000, 6000, image.NewRGBA(small)), errImageTooLarge},
		"largest possible":         {pngClaiming(t, 1<<31-1, 1<<31-1, image.NewGray(small)), errInvalidImage},
		"30 megapixels in 16 bit":  {pngClaiming(t, 6000, 5000, image.NewNRGBA64(small)), errImageTooLarge},
		"not an image":             {[]byte("hello"), errInvalidImage},
		"cut short":                {minimalJPEG[:len(minimalJPEG)/2], errInvalidImage},
		"progressive 4:4:4, 14 MP": {progressiveJPEG(4000, 3500, 0x11, 0x11, 0x11), errProgressiveTooLarge},
		"progressive 4:2:0, 27 MP": {progressiveJPEG(6000, 4500, 0x22, 0x11, 0x11), errProgressiveTooLarge},
		"progressive CMYK, 9 MP":   {progressiveJPEG(3000, 3000, 0x11, 0x11, 0x11, 0x11), errProgressiveTooLarge},
		"progressive grey, 45 MP":  {progressiveJPEG(9000, 5000, 0x11), errProgressiveTooLarge},
		"RGB by a late Adobe marker, 30 MP": {
			lateRGB(jpegHeaders(0xC0, 6000, 5000, []byte{1, 2, 3}, 0x11, 0x11, 0x11), "\xFF\xEE\x00\x0EAdobe\x00\x64\x00\x00\x00\x00\x00"), errImageTooLarge},
		"RGB by component names, 30 MP": {
			lateRGB(jpegHeaders(0xC0, 6000, 5000, []byte("RGB"), 0x11, 0x11, 0x11), ""), errImageTooLarge},
		"progressive, more color than brightness, 17 MP": {progressiveJPEG(4250, 4000, 0x11, 0x41, 0x41), unusualSampling},
		"progressive, odd sampling, 23 MP":               {progressiveJPEG(5750, 4000, 0x22, 0x21, 0x11), unusualSampling},
		// Within the limit, so they get as far as the missing picture data.
		"YCbCr, 48 MP": {
			lateRGB(jpegHeaders(0xC0, 8000, 6000, []byte{1, 2, 3}, 0x22, 0x11, 0x11), "\xFF\xEE\x00\x0EAdobe\x00\x64\x00\x00\x00\x00\x01"), errInvalidImage},
		"progressive 4:4:4, 13 MP": {progressiveJPEG(4000, 3250, 0x11, 0x11, 0x11), errInvalidImage},
		"progressive 4:2:0, 24 MP": {progressiveJPEG(6000, 4000, 0x22, 0x11, 0x11), errInvalidImage},
	} {
		_, err := processImage(context.Background(), bytes.NewReader(tt.data))
		assert.ErrorIs(t, err, tt.want, name)
	}

	for _, tt := range []struct{ w, h, wantW, wantH int }{{800, 600, 800, 600}, {2400, 1200, 1200, 600}, {600, 2400, 300, 1200}} {
		var buf bytes.Buffer
		require.NoError(t, png.Encode(&buf, image.NewGray(image.Rect(0, 0, tt.w, tt.h))))
		got, err := processImage(context.Background(), &readSeeker{bytes.NewReader(buf.Bytes())})
		require.NoError(t, err)
		assert.Equal(t, [2]int{tt.wantW, tt.wantH}, [2]int{got.width, got.height})
		config, err := jpeg.DecodeConfig(bytes.NewReader(got.data))
		require.NoError(t, err)
		assert.Equal(t, tt.wantW, config.Width)
	}

	// With every slot taken, a caller that gives up does not wait.
	for range cap(imageSlots) {
		imageSlots <- struct{}{}
		defer func() { <-imageSlots }()
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, err := processImage(ctx, bytes.NewReader(minimalJPEG))
	assert.ErrorIs(t, err, context.Canceled)
}

// readSeeker hides the other methods of a bytes.Reader.
type readSeeker struct{ r *bytes.Reader }

func (r *readSeeker) Read(p []byte) (int, error)           { return r.r.Read(p) }
func (r *readSeeker) Seek(off int64, w int) (int64, error) { return r.r.Seek(off, w) }

func TestUploadAnimalVideo_StoresNoMetadata(t *testing.T) {
	gin.SetMode(gin.TestMode)
	upload := func(video, thumbnail []byte) (*httptest.ResponseRecorder, *mockStorageProvider) {
		db := setupVideoTestDB(t)
		user := CreateTestUser(t, db, "vol", "v@example.org", "x", false)
		group := CreateTestGroup(t, db, "Dogs", "")
		AddUserToGroupWithAdmin(t, db, user.ID, group.ID, false)
		animal := CreateTestAnimal(t, db, group.ID, "Rex", "Dog")
		store := &mockStorageProvider{ProviderName: "azure"}

		w := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(w)
		c.Request = createVideoMultipartRequest(t, video, thumbnail)
		c.Params = gin.Params{{Key: "id", Value: itoa(group.ID)}, {Key: "animalId", Value: itoa(animal.ID)}}
		c.Set("user_id", user.ID)
		UploadAnimalVideo(db, store)(c)
		return w, store
	}

	original := testMP4("+41.8781-087.6298/")
	w, store := upload(original, minimalJPEG)
	require.Equal(t, http.StatusCreated, w.Code, w.Body)
	assert.Len(t, store.UploadedVideo, len(original))
	assert.Contains(t, string(store.UploadedVideo), "frames")
	assert.NotContains(t, string(store.UploadedVideo), "41.8781")

	unreadable := append([]byte("\x00\x00\x00\x10ftypisom\x00\x00\x00\x00"), "not a video"...)
	w, store = upload(unreadable, minimalJPEG)
	assert.Equal(t, http.StatusBadRequest, w.Code)
	assert.Nil(t, store.UploadedVideo)

	w, store = upload(original, []byte("\xFF\xD8\xFF\xE0 not a picture"))
	assert.Equal(t, http.StatusBadRequest, w.Code)
	assert.Nil(t, store.UploadedVideo)
}

func TestServeVideo_Ranges(t *testing.T) {
	gin.SetMode(gin.TestMode)
	db := setupVideoTestDB(t)
	require.NoError(t, db.Create(&models.AnimalVideo{AnimalID: 1, UserID: 1, VideoURL: "/api/videos/v", MimeType: "video/mp4", BlobIdentifier: "v.mp4"}).Error)
	r := gin.New()
	r.GET("/api/videos/:uuid", ServeVideo(db, &mockStorageProvider{GetImageData: []byte("0123456789")}))

	for _, tt := range []struct {
		header, body, contentRange string
		code                       int
	}{
		{"", "0123456789", "", 200},
		{"bytes=0-", "0123456789", "bytes 0-9/10", 206},
		{"bytes=4-5", "45", "bytes 4-5/10", 206},
		{"bytes=0-1,4-5", "0123456789", "", 200},
	} {
		req := httptest.NewRequest(http.MethodGet, "/api/videos/v", nil)
		if tt.header != "" {
			req.Header.Set("Range", tt.header)
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		assert.Equal(t, tt.code, w.Code, tt.header)
		assert.Equal(t, tt.body, w.Body.String(), tt.header)
		assert.Equal(t, tt.contentRange, w.Header().Get("Content-Range"), tt.header)
		assert.Equal(t, "video/mp4", w.Header().Get("Content-Type"))
		assert.Equal(t, "bytes", w.Header().Get("Accept-Ranges"))
		assert.Contains(t, w.Header().Get("Cache-Control"), "max-age=31536000")
	}
}
