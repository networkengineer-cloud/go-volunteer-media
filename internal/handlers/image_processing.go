package handlers

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image"
	"image/color"
	_ "image/gif" // Register GIF format
	"image/jpeg"
	_ "image/png" // Register PNG format
	"io"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/networkengineer-cloud/go-volunteer-media/internal/middleware"
	"github.com/nfnt/resize"
)

const (
	// maxImageDimension is the longest side a stored image may have.
	maxImageDimension = 1200

	// maxDecodedImageBytes caps the memory one image may take while it is
	// processed. A small file can describe an enormous picture. This allows
	// 50 megapixels, enough for the 48 of current phones.
	maxDecodedImageBytes = 200_000_000
)

var (
	errInvalidImage  = errors.New("invalid image file")
	errImageTooLarge = errors.New("image has too many pixels")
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
	config, _, err := image.DecodeConfig(src)
	if err != nil {
		return nil, fmt.Errorf("%w: %w", errInvalidImage, err)
	}
	bytesPerPixel := int64(4)
	switch config.ColorModel {
	case color.RGBA64Model, color.NRGBA64Model:
		bytesPerPixel = 8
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

	img, _, err := image.Decode(src)
	if err != nil {
		return nil, fmt.Errorf("%w: %w", errInvalidImage, err)
	}
	if config.Width > maxImageDimension || config.Height > maxImageDimension {
		if config.Width > config.Height {
			img = resize.Resize(maxImageDimension, 0, img, resize.Lanczos3)
		} else {
			img = resize.Resize(0, maxImageDimension, img, resize.Lanczos3)
		}
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: 85}); err != nil {
		return nil, fmt.Errorf("failed to encode image: %w", err)
	}
	return &processedImage{data: buf.Bytes(), width: img.Bounds().Dx(), height: img.Bounds().Dy()}, nil
}

// respondImageError answers a request whose image processImage refused.
func respondImageError(c *gin.Context, err error) {
	switch {
	case isClientCancel(c, err):
		respondClientClosed(c)
	case errors.Is(err, errImageTooLarge):
		c.JSON(http.StatusRequestEntityTooLarge, gin.H{"error": "This image is too large. Please use one under 50 megapixels."})
	case errors.Is(err, errInvalidImage):
		c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid image file"})
	default:
		middleware.GetLogger(c).Error("Failed to process image", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to process image"})
	}
}
