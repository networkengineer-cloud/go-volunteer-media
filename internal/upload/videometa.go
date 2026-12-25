package upload

import (
	"cmp"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"math"
	"slices"
	"sort"
)

// Phones write where a video was filmed into it, and the video route is
// public, so an MP4/MOV is stripped before it is stored. Nothing moves: what
// goes is overwritten with zeros in place, so every offset in the file still
// holds and the video needn't be rebuilt or loaded into memory.

const (
	maxVideoBoxes      = 100_000
	maxVideoBoxDepth   = 8
	maxSampleTableSize = 16 << 20
)

// topLevelVideoBoxes are the boxes at the top of a file that playback needs.
var topLevelVideoBoxes = map[string]bool{
	"ftyp": true, "styp": true, "moov": true, "mdat": true, "moof": true,
	"sidx": true, "mfra": true, "wide": true,
}

// videoContainers are the boxes searched for metadata boxes inside them.
var videoContainers = map[string]bool{
	"moov": true, "trak": true, "mdia": true, "minf": true, "moof": true, "traf": true,
}

// videoMetadataBoxes can hold a location, a device name, or anything at all.
var videoMetadataBoxes = map[string]bool{
	"udta": true, "meta": true, "uuid": true, "free": true, "skip": true,
}

// playableTracks are the track types kept: picture, sound and timecode.
// Action cameras and drones record their GPS path as a track of another type.
var playableTracks = map[string]bool{"vide": true, "soun": true, "tmcd": true}

type byteRange struct{ start, end int64 }

type videoBox struct {
	kind             string
	start, body, end int64
}

type videoStripper struct {
	src          io.ReaderAt
	size         int64
	boxes        int
	zeros        []byteRange
	frees        []int64 // offsets of box types to rewrite as "free"
	fragmented   bool
	droppedTrack bool
	hasHeader    bool
	hasMedia     bool
}

// StripVideoMetadata returns the MP4 or MOV video in src, which is size bytes
// long, without its metadata: location, device, dates, and tracks other than
// picture and sound. The result has the same size. It returns ErrInvalidFile
// for a video it can't read well enough to be sure of that.
func StripVideoMetadata(src io.ReaderAt, size int64) (io.Reader, error) {
	s := &videoStripper{src: src, size: size}
	if err := s.file(); err != nil {
		return nil, err
	}
	return s.reader(), nil
}

func (s *videoStripper) read(offset, n int64) ([]byte, error) {
	if n < 0 || offset < 0 || offset > s.size-n {
		return nil, fmt.Errorf("%w: video is cut short", ErrInvalidFile)
	}
	b := make([]byte, n)
	if _, err := s.src.ReadAt(b, offset); err != nil && !errors.Is(err, io.EOF) {
		return nil, fmt.Errorf("failed to read video: %w", err)
	}
	return b, nil
}

// next reads the header of the box at offset, inside a parent ending at end.
func (s *videoStripper) next(offset, end int64) (videoBox, error) {
	if s.boxes++; s.boxes > maxVideoBoxes {
		return videoBox{}, fmt.Errorf("%w: video has too many parts", ErrInvalidFile)
	}
	invalid := fmt.Errorf("%w: video structure is damaged", ErrInvalidFile)
	if end-offset < 8 {
		return videoBox{}, invalid
	}
	header, err := s.read(offset, 8)
	if err != nil {
		return videoBox{}, err
	}
	box := videoBox{kind: string(header[4:8]), start: offset, body: offset + 8}
	length := int64(binary.BigEndian.Uint32(header))
	switch length {
	case 0: // to the end
		length = end - offset
	case 1: // the length follows, in 64 bits
		if end-offset < 16 {
			return videoBox{}, invalid
		}
		large, err := s.read(offset+8, 8)
		if err != nil {
			return videoBox{}, err
		}
		n := binary.BigEndian.Uint64(large)
		if n > math.MaxInt64 {
			return videoBox{}, invalid
		}
		length, box.body = int64(n), offset+16
	}
	if length < box.body-offset || length > end-offset {
		return videoBox{}, invalid
	}
	box.end = offset + length
	return box, nil
}

func (s *videoStripper) zero(start, end int64) {
	if start < end {
		s.zeros = append(s.zeros, byteRange{start, end})
	}
}

// blank empties a box and marks it as free space.
func (s *videoStripper) blank(box videoBox) {
	s.frees = append(s.frees, box.start+4)
	s.zero(box.body, box.end)
}

func (s *videoStripper) file() error {
	for offset := int64(0); offset < s.size; {
		box, err := s.next(offset, s.size)
		damaged := errors.Is(err, ErrInvalidFile) || box.kind == "\x00\x00\x00\x00"
		if damaged && s.hasHeader && s.hasMedia {
			// Some phones append data of their own after the video.
			s.zero(offset, s.size)
			break
		}
		if err != nil {
			return err
		}
		switch {
		case !topLevelVideoBoxes[box.kind]:
			s.blank(box)
		case videoContainers[box.kind]:
			s.fragmented = s.fragmented || box.kind == "moof"
			if err := s.children(box, 1); err != nil {
				return err
			}
		}
		s.hasMedia = s.hasMedia || box.kind == "mdat"
		offset = box.end
	}
	if !s.hasHeader || !s.hasMedia {
		return fmt.Errorf("%w: file has no playable video", ErrInvalidFile)
	}
	if s.fragmented && s.droppedTrack {
		return fmt.Errorf("%w: video has a data track that can't be removed", ErrInvalidFile)
	}
	return nil
}

func (s *videoStripper) children(parent videoBox, depth int) error {
	if depth > maxVideoBoxDepth {
		return fmt.Errorf("%w: video structure is too deep", ErrInvalidFile)
	}
	for offset := parent.body; offset < parent.end; {
		if parent.end-offset < 8 { // padding
			s.zero(offset, parent.end)
			return nil
		}
		box, err := s.next(offset, parent.end)
		if err != nil {
			return err
		}
		switch {
		case videoMetadataBoxes[box.kind]:
			s.blank(box)
		case box.kind == "mvhd" || box.kind == "tkhd" || box.kind == "mdhd":
			s.hasHeader = s.hasHeader || box.kind == "mvhd"
			if err := s.dates(box); err != nil {
				return err
			}
		case box.kind == "trak":
			if err := s.track(box, depth); err != nil {
				return err
			}
		case videoContainers[box.kind]:
			if err := s.children(box, depth+1); err != nil {
				return err
			}
		}
		offset = box.end
	}
	return nil
}

// dates clears the creation and modification times of a header box.
func (s *videoStripper) dates(box videoBox) error {
	version, err := s.read(box.body, 1)
	if err != nil {
		return err
	}
	length := int64(8)
	if version[0] == 1 {
		length = 16
	}
	if box.end-box.body < 4+length {
		return fmt.Errorf("%w: video structure is damaged", ErrInvalidFile)
	}
	s.zero(box.body+4, box.body+4+length)
	return nil
}

// find returns the box at path under parent.
func (s *videoStripper) find(parent videoBox, path ...string) (videoBox, bool, error) {
	for _, kind := range path {
		found := false
		for offset := parent.body; parent.end-offset >= 8; {
			box, err := s.next(offset, parent.end)
			if err != nil {
				return videoBox{}, false, err
			}
			if box.kind == kind {
				parent, found = box, true
				break
			}
			offset = box.end
		}
		if !found {
			return videoBox{}, false, nil
		}
	}
	return parent, true, nil
}

func (s *videoStripper) track(trak videoBox, depth int) error {
	handler, ok, err := s.find(trak, "mdia", "hdlr")
	if err != nil {
		return err
	}
	if ok {
		kind, err := s.read(handler.body+8, 4)
		if err != nil {
			return err
		}
		if playableTracks[string(kind)] {
			return s.children(trak, depth+1)
		}
	}
	s.droppedTrack = true
	if err := s.zeroSamples(trak); err != nil {
		return err
	}
	s.blank(trak)
	return nil
}

// table reads a sample table: its entries, after skip bytes of header.
func (s *videoStripper) table(stbl videoBox, kind string, skip, entrySize int64) (header, entries []byte, err error) {
	box, ok, err := s.find(stbl, kind)
	if err != nil || !ok {
		return nil, nil, err
	}
	if box.end-box.body > maxSampleTableSize {
		return nil, nil, fmt.Errorf("%w: video data track is too long", ErrInvalidFile)
	}
	b, err := s.read(box.body, box.end-box.body)
	if err != nil {
		return nil, nil, err
	}
	if int64(len(b)) < skip {
		return nil, nil, fmt.Errorf("%w: video structure is damaged", ErrInvalidFile)
	}
	count := int64(binary.BigEndian.Uint32(b[skip-4:]))
	entries = b[skip:]
	if count*entrySize < int64(len(entries)) {
		entries = entries[:count*entrySize]
	}
	return b[:skip], entries[:int64(len(entries))/entrySize*entrySize], nil
}

// zeroSamples clears the data of a track, which lies in chunks among that of
// the other tracks.
func (s *videoStripper) zeroSamples(trak videoBox) error {
	stbl, ok, err := s.find(trak, "mdia", "minf", "stbl")
	if err != nil || !ok {
		return err
	}
	offsetSize := int64(4)
	_, chunks, err := s.table(stbl, "stco", 8, 4)
	if err != nil {
		return err
	}
	if chunks == nil {
		offsetSize = 8
		if _, chunks, err = s.table(stbl, "co64", 8, 8); err != nil {
			return err
		}
	}
	if len(chunks) == 0 {
		return nil
	}
	_, runs, err := s.table(stbl, "stsc", 8, 12)
	if err != nil {
		return err
	}
	sizeHeader, sizes, err := s.table(stbl, "stsz", 12, 4)
	if err != nil {
		return err
	}
	if len(runs) == 0 || sizeHeader == nil {
		return fmt.Errorf("%w: video has a data track that can't be removed", ErrInvalidFile)
	}
	fixedSize := int64(binary.BigEndian.Uint32(sizeHeader[4:]))

	perChunk := int64(0)
	for i := int64(0); i*offsetSize < int64(len(chunks)); i++ {
		for len(runs) > 0 && int64(binary.BigEndian.Uint32(runs)) <= i+1 {
			perChunk = int64(binary.BigEndian.Uint32(runs[4:]))
			runs = runs[12:]
		}
		if fixedSize > 0 && perChunk > s.size/fixedSize {
			return fmt.Errorf("%w: video is cut short", ErrInvalidFile)
		}
		length := perChunk * fixedSize
		if fixedSize == 0 {
			n := min(perChunk*4, int64(len(sizes)))
			for ; n > 0; n -= 4 {
				length += int64(binary.BigEndian.Uint32(sizes))
				sizes = sizes[4:]
			}
		}
		var start int64
		if offsetSize == 4 {
			start = int64(binary.BigEndian.Uint32(chunks[i*4:]))
		} else {
			start = int64(binary.BigEndian.Uint64(chunks[i*8:])) //nolint:gosec // an overflow is negative, refused below
		}
		if start < 0 || start > s.size || length > s.size-start {
			return fmt.Errorf("%w: video is cut short", ErrInvalidFile)
		}
		s.zero(start, start+length)
	}
	return nil
}

// reader returns the file with the recorded changes applied as it is read.
func (s *videoStripper) reader() io.Reader {
	slices.SortFunc(s.zeros, func(a, b byteRange) int { return cmp.Compare(a.start, b.start) })
	merged := s.zeros[:0]
	for _, r := range s.zeros {
		if n := len(merged); n > 0 && r.start <= merged[n-1].end {
			merged[n-1].end = max(merged[n-1].end, r.end)
			continue
		}
		merged = append(merged, r)
	}
	slices.Sort(s.frees)
	return &strippedVideo{src: io.NewSectionReader(s.src, 0, s.size), zeros: merged, frees: s.frees}
}

type strippedVideo struct {
	src    io.Reader
	offset int64
	zeros  []byteRange
	frees  []int64
}

var freeBox = []byte("free")

func (v *strippedVideo) Read(p []byte) (int, error) {
	n, err := v.src.Read(p)
	p = p[:n]
	start, end := v.offset, v.offset+int64(n)
	v.offset = end

	i := sort.Search(len(v.zeros), func(i int) bool { return v.zeros[i].end > start })
	for ; i < len(v.zeros) && v.zeros[i].start < end; i++ {
		clear(p[max(v.zeros[i].start, start)-start : min(v.zeros[i].end, end)-start])
	}
	i = sort.Search(len(v.frees), func(i int) bool { return v.frees[i]+4 > start })
	for ; i < len(v.frees) && v.frees[i] < end; i++ {
		from := max(v.frees[i], start)
		copy(p[from-start:], freeBox[from-v.frees[i]:])
	}
	return n, err
}
