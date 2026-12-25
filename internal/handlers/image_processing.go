package handlers

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	_ "image/gif" // Register GIF format
	"image/jpeg"
	_ "image/png" // Register PNG format
	"io"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/middleware"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/models"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/storage"
	"github.com/nfnt/resize"
	"gorm.io/gorm"
)

const (
	// maxImageDimension is the longest side a stored image may have.
	maxImageDimension = 1200
	// maxBannerDimension is that of the pictures of groups, announcements and
	// protocols, some of which are shown across the whole page.
	maxBannerDimension = 1920

	// maxDecodedImageBytes caps the memory one image may take while it is
	// decoded. A small file can describe an enormous picture. This allows
	// 50 megapixels, enough for the 48 of current phones, but only 13 to 26 in a
	// color JPEG that is progressive.
	maxDecodedImageBytes = 200_000_000
)

var (
	errInvalidImage  = errors.New("invalid image file")
	errImageTooLarge = errors.New("image has too many pixels")
	// errProgressiveTooLarge is an errImageTooLarge that a baseline JPEG of the
	// same size might not be.
	errProgressiveTooLarge = fmt.Errorf("%w for a progressive JPEG", errImageTooLarge)
)

// imageSlots limits how many images this replica decodes at a time, since
// each can take maxDecodedImageBytes of the container's memory.
var imageSlots = make(chan struct{}, 2)

type processedImage struct {
	data          []byte // JPEG
	width, height int
}

// processImage turns an uploaded image into a JPEG no longer than
// maxImageDimension on either side. Re-encoding also drops its metadata.
func processImage(ctx context.Context, src io.ReadSeeker) (*processedImage, error) {
	return processImageTo(ctx, src, maxImageDimension)
}

// processImageTo is processImage with another limit on the sides.
func processImageTo(ctx context.Context, src io.ReadSeeker, maxDimension uint) (*processedImage, error) {
	config, format, err := image.DecodeConfig(src)
	if err != nil {
		return nil, fmt.Errorf("%w: %w", errInvalidImage, err)
	}
	bytesPerPixel := int64(4)
	switch config.ColorModel {
	case color.RGBA64Model, color.NRGBA64Model, color.CMYKModel:
		bytesPerPixel = 8
	case color.RGBAModel:
		if format == "jpeg" {
			bytesPerPixel = 8 // decoded in separate planes, then copied to RGBA
		}
	}
	if config.Width <= 0 || config.Height <= 0 {
		return nil, errInvalidImage
	}
	if int64(config.Width) > maxDecodedImageBytes/bytesPerPixel/int64(config.Height) {
		return nil, fmt.Errorf("%w: %dx%d", errImageTooLarge, config.Width, config.Height)
	}
	if _, err := src.Seek(0, io.SeekStart); err != nil {
		return nil, fmt.Errorf("failed to read image: %w", err)
	}

	select {
	case imageSlots <- struct{}{}:
		defer func() { <-imageSlots }()
	case <-ctx.Done():
		return nil, ctx.Err()
	}

	if format == "jpeg" {
		if err := checkJPEG(src, config); err != nil {
			return nil, err
		}
	}

	img, _, err := image.Decode(src)
	if err != nil {
		return nil, fmt.Errorf("%w: %w", errInvalidImage, err)
	}
	if longest := max(config.Width, config.Height); uint(longest) > maxDimension { //nolint:gosec // checked to be positive above
		if config.Width > config.Height {
			img = resize.Resize(maxDimension, 0, img, resize.Lanczos3)
		} else {
			img = resize.Resize(0, maxDimension, img, resize.Lanczos3)
		}
	}
	if o, ok := img.(interface{ Opaque() bool }); ok && !o.Opaque() {
		// A JPEG has no transparency, and would show it as black.
		flat := image.NewRGBA(img.Bounds())
		draw.Draw(flat, flat.Bounds(), image.White, image.Point{}, draw.Src)
		draw.Draw(flat, flat.Bounds(), img, img.Bounds().Min, draw.Over)
		img = flat
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: 85}); err != nil {
		return nil, fmt.Errorf("failed to encode image: %w", err)
	}
	return &processedImage{data: buf.Bytes(), width: img.Bounds().Dx(), height: img.Bounds().Dy()}, nil
}

// checkJPEG refuses src if it is a JPEG that would take more than
// maxDecodedImageBytes to decode. Beyond the picture itself, Go's decoder keeps a
// 4-byte coefficient for every sample of a progressive JPEG until it has read
// the whole file, and it copies an RGB or CMYK one to 4 bytes a pixel. config is
// what the decoder made of src, which is left at its start.
func checkJPEG(src io.ReadSeeker, config image.Config) error {
	file, err := io.ReadAll(src)
	if err != nil {
		return fmt.Errorf("failed to read image: %w", err)
	}
	if _, err := src.Seek(0, io.SeekStart); err != nil {
		return fmt.Errorf("failed to read image: %w", err)
	}

	components := 3
	copied := config.ColorModel == color.RGBAModel || hasAdobeRGBMarker(file)
	switch config.ColorModel {
	case color.GrayModel:
		components, copied = 1, false
	case color.CMYKModel:
		components, copied = 4, true
	}

	// The start of a frame header with the size that the decoder found: length,
	// 8 bits a sample, height, width, components. Looking for all of it, rather
	// than walking the segments, leaves no way to hide the header from this
	// check that doesn't hide it from the decoder too.
	header := []byte{0, byte(8 + 3*components), 8}
	header = binary.BigEndian.AppendUint16(header, uint16(config.Height)) //nolint:gosec // a JPEG's sides are 16 bits
	header = binary.BigEndian.AppendUint16(header, uint16(config.Width))  //nolint:gosec // as above
	header = append(header, byte(components))
	pixels := int64(config.Width) * int64(config.Height)
	for rest := file; ; {
		i := bytes.Index(rest, header)
		if i < 0 {
			return nil
		}
		var marker byte
		if i > 0 {
			marker = rest[i-1]
		}
		frame := rest[i+len(header):]
		rest = rest[i+1:]
		if marker < 0xC0 || marker > 0xC2 || len(frame) < 3*components {
			continue // not a header the decoder accepts
		}
		progressive := marker == 0xC2

		// Each component is an ID, its sampling factors and a table number.
		// One sampled less than the others takes less memory.
		var h, v [4]int64
		var maxH, maxV, blocks int64
		for n := range components {
			h[n], v[n] = int64(frame[3*n+1]>>4), int64(frame[3*n+1]&0x0F)
			maxH, maxV, blocks = max(maxH, h[n]), max(maxV, v[n]), blocks+h[n]*v[n]
		}
		if maxH == 0 || maxV == 0 {
			continue
		}
		samples := pixels * blocks / (maxH * maxV)
		need := samples
		if h[0] != maxH || v[0] != maxV || h[1] != h[2] || v[1] != v[2] ||
			(maxH != h[1] && maxH != 2*h[1] && maxH != 4*h[1]) || (maxV != v[1] && maxV != 2*v[1]) {
			// These aren't the standard kinds of subsampling, so the
			// decoder stores every component in full.
			need = max(need, pixels*int64(components))
		}
		if progressive {
			need += 4 * samples
		}
		if copied || components == 3 && frame[0] == 'R' && frame[3] == 'G' && frame[6] == 'B' {
			need += 4 * pixels
		}
		if need > maxDecodedImageBytes {
			tooLarge := errImageTooLarge
			if progressive {
				tooLarge = errProgressiveTooLarge
			}
			return fmt.Errorf("%w: %dx%d", tooLarge, config.Width, config.Height)
		}
	}
}

// hasAdobeRGBMarker reports whether a JPEG has an Adobe segment that can make
// the decoder take its three components for RGB. image.DecodeConfig doesn't
// always read far enough to find it.
func hasAdobeRGBMarker(file []byte) bool {
	name := []byte("Adobe")
	for {
		i := bytes.Index(file, name)
		if i < 0 {
			return false
		}
		// The marker and a 2-byte length come before the name, and the color
		// transform is 11 bytes after its start: 0 means none.
		if i >= 3 && file[i-3] == 0xEE && len(file) > i+11 && file[i+11] == 0 {
			return true
		}
		file = file[i+1:]
	}
}

// storeImage saves a picture that belongs to no animal, and returns its URL.
// ServeImage finds pictures by their database row, so there must be one even if
// the picture itself is in blob storage.
func storeImage(ctx context.Context, db *gorm.DB, storageProvider storage.Provider, userID uint, img *processedImage) (string, error) {
	const mimeType = "image/jpeg"
	url, id, ext, err := storageProvider.UploadImage(ctx, img.data, mimeType, nil)
	if err != nil {
		return "", err
	}
	record := models.AnimalImage{
		UserID:          userID,
		ImageURL:        url,
		MimeType:        mimeType,
		Width:           img.width,
		Height:          img.height,
		FileSize:        int64(len(img.data)),
		StorageProvider: storageProvider.Name(),
		BlobIdentifier:  id + ext,
		BlobExtension:   ext,
	}
	if record.StorageProvider == storage.ProviderPostgres {
		record.ImageData = img.data // that provider leaves storing it to us
	}
	return url, db.Create(&record).Error
}

// respondImageError answers a request whose image processImage refused.
func respondImageError(c *gin.Context, err error) {
	switch {
	case isClientCancel(c, err):
		respondClientClosed(c)
	case errors.Is(err, errProgressiveTooLarge):
		c.JSON(http.StatusRequestEntityTooLarge, gin.H{"error": "This image is too large to process. Please make it smaller, or save it as a standard JPEG instead of a progressive one."})
	case errors.Is(err, errImageTooLarge):
		c.JSON(http.StatusRequestEntityTooLarge, gin.H{"error": "This image is too large. Please use one under 50 megapixels."})
	case errors.Is(err, errInvalidImage):
		c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid image file"})
	default:
		middleware.GetLogger(c).Error("Failed to process image", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to process image"})
	}
}
