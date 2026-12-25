package handlers

import (
	"bytes"
	"context"
	"encoding/binary"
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
	// decoded. A small file can describe an enormous picture. This allows
	// 50 megapixels, enough for the 48 of current phones, but only 13 to 22 in a
	// colour JPEG that is progressive.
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
		if err := checkProgressiveJPEG(src, config); err != nil {
			return nil, err
		}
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

// checkProgressiveJPEG refuses src if it is a progressive JPEG that would take
// more than maxDecodedImageBytes to decode. Go's decoder keeps a 4-byte
// coefficient for every sample of those until it has read the whole file, on
// top of the picture itself. config is what the decoder made of src, which is
// left at its start.
func checkProgressiveJPEG(src io.ReadSeeker, config image.Config) error {
	file, err := io.ReadAll(src)
	if err != nil {
		return fmt.Errorf("failed to read image: %w", err)
	}
	if _, err := src.Seek(0, io.SeekStart); err != nil {
		return fmt.Errorf("failed to read image: %w", err)
	}

	components, converted := 3, int64(0)
	switch config.ColorModel {
	case color.GrayModel:
		components = 1
	case color.CMYKModel:
		components, converted = 4, 4
	case color.RGBAModel:
		converted = 4 // also copied from separate planes to RGBA
	}

	// The start of a progressive frame header with the size that the decoder
	// found: marker, length, 8 bits a sample, height, width, components. Looking
	// for all of it, rather than walking the segments, leaves no way to hide
	// the header from this check that doesn't hide it from the decoder too.
	header := []byte{0xC2, 0, byte(8 + 3*components), 8}
	header = binary.BigEndian.AppendUint16(header, uint16(config.Height)) //nolint:gosec // a JPEG's sides are 16 bits
	header = binary.BigEndian.AppendUint16(header, uint16(config.Width))  //nolint:gosec // as above
	header = append(header, byte(components))
	pixels := int64(config.Width) * int64(config.Height)
	for {
		i := bytes.Index(file, header)
		if i < 0 {
			return nil
		}
		file = file[i+len(header):]
		if len(file) < 3*components {
			return nil // cut short, which the decoder will say
		}
		// Each component is an ID, its sampling factors and a table number.
		// One sampled less than the others has fewer coefficients.
		var maxH, maxV, blocks int64
		for n := range components {
			h, v := int64(file[3*n+1]>>4), int64(file[3*n+1]&0x0F)
			maxH, maxV, blocks = max(maxH, h), max(maxV, v), blocks+h*v
		}
		if maxH == 0 || maxV == 0 {
			continue // not a header the decoder accepts
		}
		if pixels*4*blocks/(maxH*maxV)+pixels*(int64(components)+converted) > maxDecodedImageBytes {
			return fmt.Errorf("%w: %dx%d", errProgressiveTooLarge, config.Width, config.Height)
		}
	}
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
