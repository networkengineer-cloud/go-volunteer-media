package upload

import (
	"bytes"
	"encoding/binary"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"testing/iotest"
)

func mp4Box(kind string, body ...[]byte) []byte {
	b := append(make([]byte, 4), kind...)
	for _, part := range body {
		b = append(b, part...)
	}
	binary.BigEndian.PutUint32(b, uint32(len(b))) //nolint:gosec // test data is small
	return b
}

func be32(ns ...uint32) (b []byte) {
	for _, n := range ns {
		b = binary.BigEndian.AppendUint32(b, n)
	}
	return b
}

// strip runs StripVideoMetadata and reads the result in awkward steps.
func strip(t *testing.T, video []byte) ([]byte, error) {
	t.Helper()
	r, err := StripVideoMetadata(bytes.NewReader(video), int64(len(video)))
	if err != nil {
		return nil, err
	}
	whole, err := io.ReadAll(r)
	if err != nil {
		t.Fatal(err)
	}
	r, _ = StripVideoMetadata(bytes.NewReader(video), int64(len(video)))
	stepped, err := io.ReadAll(iotest.OneByteReader(r))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(whole, stepped) {
		t.Error("the result depends on how it is read")
	}
	if len(whole) != len(video) {
		t.Errorf("size changed from %d to %d", len(video), len(whole))
	}
	return whole, nil
}

func trackBox(handler string, chunkOffset func() uint32, sizes ...uint32) []byte {
	count := uint32(len(sizes)) //nolint:gosec // test data is small
	return mp4Box("trak",
		mp4Box("tkhd", be32(0, 0xD1D1D1D1, 0xD2D2D2D2), make([]byte, 72)),
		mp4Box("udta", []byte("SECRET-in-track")),
		mp4Box("mdia",
			mp4Box("mdhd", be32(1<<24, 0xD1D1D1D1, 0xD2D2D2D2, 0xD1D1D1D1, 0xD2D2D2D2, 1000, 0, 5, 0)),
			mp4Box("hdlr", be32(0, 0), []byte(handler), make([]byte, 13)),
			mp4Box("minf", mp4Box("stbl",
				mp4Box("stsc", be32(0, 1, 1, count, 1)),
				mp4Box("stsz", be32(0, 0, count), be32(sizes...)),
				mp4Box("stco", be32(0, 1, chunkOffset())),
			)),
		))
}

func TestStripVideoMetadata(t *testing.T) {
	const picture, gps = "PICTURE-DATA", "SECRET-gps-path"
	build := func(mediaStart uint32) []byte {
		return bytes.Join([][]byte{
			mp4Box("ftyp", []byte("isom\x00\x00\x00\x00")),
			mp4Box("uuid", []byte("SECRET-xmp-packet")),
			mp4Box("moov",
				mp4Box("mvhd", be32(0, 0xD1D1D1D1, 0xD2D2D2D2), make([]byte, 88)),
				trackBox("vide", func() uint32 { return mediaStart }, uint32(len(picture))),
				trackBox("meta", func() uint32 { return mediaStart + uint32(len(picture)) }, 7, uint32(len(gps)-7)),
				mp4Box("udta", mp4Box("\xa9xyz", []byte("SECRET+41.8-087.6/"))),
				mp4Box("meta", []byte("SECRET.location.ISO6709")),
			),
			mp4Box("mdat", []byte(picture+gps)),
			mp4Box("sefd", []byte("SECRET phone data")),
			[]byte("\x00\x00\x00\x02SECRET trailer"),
		}, nil)
	}
	video := build(0)
	video = build(uint32(bytes.Index(video, []byte(picture)))) //nolint:gosec // test data is small

	got, err := strip(t, video)
	if err != nil {
		t.Fatal(err)
	}
	for _, secret := range []string{"SECRET", "gps", "ISO6709", "\xD1\xD1", "\xD2\xD2"} {
		if bytes.Contains(got, []byte(secret)) {
			t.Errorf("%q is still in the video", secret)
		}
	}
	if !bytes.Contains(got, []byte(picture)) {
		t.Error("the picture is gone")
	}
	if n := bytes.Count(got, []byte("trak")); n != 1 {
		t.Errorf("%d tracks left, want the picture alone", n)
	}
	if again, err := strip(t, got); err != nil || !bytes.Equal(again, got) {
		t.Errorf("a stripped video changes when stripped again (%v)", err)
	}
}

func TestStripVideoMetadata_RefusesWhatItCannotRead(t *testing.T) {
	ftyp := mp4Box("ftyp", []byte("isom\x00\x00\x00\x00"))
	mvhd := mp4Box("mvhd", make([]byte, 100))
	mdat := mp4Box("mdat", []byte("x"))
	deep := mp4Box("trak")
	for range 20 {
		deep = mp4Box("minf", deep)
	}
	for name, video := range map[string][]byte{
		"empty":            {},
		"no movie":         bytes.Join([][]byte{ftyp, mdat}, nil),
		"no media":         bytes.Join([][]byte{ftyp, mp4Box("moov", mvhd)}, nil),
		"compressed movie": bytes.Join([][]byte{ftyp, mp4Box("moov", mp4Box("cmov", make([]byte, 40))), mdat}, nil),
		"box too long":     bytes.Join([][]byte{ftyp, be32(5000), []byte("moov"), mvhd, mdat}, nil),
		"huge 64-bit box":  bytes.Join([][]byte{ftyp, be32(1), []byte("mdat"), be32(0xFFFFFFFF, 0xFFFFFFFF)}, nil),
		"too deep":         bytes.Join([][]byte{ftyp, mp4Box("moov", mvhd, deep), mdat}, nil),
		"data outside file": bytes.Join([][]byte{ftyp,
			mp4Box("moov", mvhd, trackBox("meta", func() uint32 { return 1 << 30 }, 9)), mdat}, nil),
		"fragmented data track": bytes.Join([][]byte{ftyp,
			mp4Box("moov", mvhd, trackBox("meta", func() uint32 { return 0 }, 0)), mp4Box("moof"), mdat}, nil),
	} {
		if _, err := strip(t, video); !errors.Is(err, ErrInvalidFile) {
			t.Errorf("%s: got %v, want ErrInvalidFile", name, err)
		}
	}
}

func FuzzStripVideoMetadata(f *testing.F) {
	f.Add(bytes.Join([][]byte{mp4Box("moov", mp4Box("mvhd", make([]byte, 100)),
		trackBox("meta", func() uint32 { return 8 }, 3, 4)), mp4Box("mdat", []byte("x"))}, nil))
	f.Fuzz(func(t *testing.T, video []byte) {
		if _, err := strip(t, video); err != nil && !errors.Is(err, ErrInvalidFile) {
			t.Error(err)
		}
	})
}

// TestStripVideoMetadata_RealVideo strips videos that ffmpeg made and checks
// that every frame still decodes to the same picture and sound.
func TestStripVideoMetadata_RealVideo(t *testing.T) {
	ffmpeg, err := exec.LookPath("ffmpeg")
	if err != nil {
		t.Skip("ffmpeg is not installed")
	}
	run := func(args ...string) string {
		out, err := exec.Command(ffmpeg, append([]string{"-v", "error", "-y"}, args...)...).CombinedOutput() //nolint:gosec // fixed arguments
		if err != nil {
			t.Fatalf("ffmpeg %v: %v\n%s", args, err, out)
		}
		return string(out)
	}
	for name, flags := range map[string][]string{
		"end.mp4":  {},
		"fast.mp4": {"-movflags", "+faststart+use_metadata_tags"},
		"clip.mov": {"-movflags", "+use_metadata_tags"},
		"frag.mp4": {"-movflags", "+frag_keyframe+empty_moov"},
	} {
		t.Run(name, func(t *testing.T) {
			in, out := filepath.Join(t.TempDir(), name), filepath.Join(t.TempDir(), name)
			args := []string{"-f", "lavfi", "-i", "testsrc=duration=2:size=160x120:rate=10", "-f", "lavfi", "-i", "sine=duration=2",
				"-metadata", "location=+41.8781-087.6298/", "-metadata", "com.apple.quicktime.location.ISO6709=+41.8781-087.6298/",
				"-metadata", "comment=SECRET", "-metadata", "creation_time=2026-01-02T03:04:05Z", "-c:v", "mpeg4", "-c:a", "aac"}
			run(append(append(args, flags...), in)...)
			video, err := os.ReadFile(in) //nolint:gosec // in a temporary directory
			if err != nil {
				t.Fatal(err)
			}
			if !bytes.Contains(video, []byte("SECRET")) {
				t.Fatal("the test video has no metadata to strip")
			}
			got, err := strip(t, video)
			if err != nil {
				t.Fatal(err)
			}
			if bytes.Contains(got, []byte("41.8781")) || bytes.Contains(got, []byte("SECRET")) {
				t.Error("metadata is still in the video")
			}
			if err := os.WriteFile(out, got, 0o600); err != nil { //nolint:gosec // in a temporary directory
				t.Fatal(err)
			}
			before, after := run("-i", in, "-f", "framemd5", "-"), run("-i", out, "-f", "framemd5", "-")
			if before != after || strings.Count(after, "\n") < 20 {
				t.Errorf("frames changed:\n%s\nwant\n%s", after, before)
			}
		})
	}
}
