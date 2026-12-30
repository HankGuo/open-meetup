package meetup

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestManagedUploadURLNormalization(t *testing.T) {
	for _, test := range []struct {
		name   string
		raw    string
		roomID string
		want   string
	}{
		{"relative", "/uploads/room-1/image.PNG", "room-1", "/uploads/room-1/image.PNG"},
		{"full URL and query", "https://lan.local/uploads/room-1/image.png?download=1", "room-1", "/uploads/room-1/image.png"},
		{"wrong room", "/uploads/room-2/image.png", "room-1", ""},
		{"external", "https://example.test/image.png", "room-1", ""},
		{"missing file", "/uploads/room-1", "room-1", ""},
		{"unsafe extension", "/uploads/room-1/image.html", "room-1", ""},
		{"empty", "  ", "room-1", ""},
	} {
		t.Run(test.name, func(t *testing.T) {
			if got := NormalizeManagedUploadURLForRoom(test.raw, test.roomID); got != test.want {
				t.Fatalf("got %q, want %q", got, test.want)
			}
		})
	}
	if got := NormalizeManagedUploadPath("uploads/room-1/image.png"); got != "/uploads/room-1/image.png" {
		t.Fatalf("normalized path = %q", got)
	}
	if SanitizeUploadRoomID("../room") != "" || SanitizeUploadFileName("../image.png") != "" {
		t.Fatal("unsafe upload segments must be rejected")
	}
}

func TestImageMIMEAndMagicByteBoundaries(t *testing.T) {
	for _, test := range []struct {
		data []byte
		want string
	}{
		{[]byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a}, "image/png"},
		{[]byte{0xff, 0xd8, 0xff, 0x00, 0x00, 0x00}, "image/jpeg"},
		{[]byte("GIF89a"), "image/gif"},
		{[]byte("RIFF0000WEBP"), "image/webp"},
		{[]byte("0000ftypavif"), "image/avif"},
		{[]byte("BM0000"), "image/bmp"},
		{[]byte("  \n<svg xmlns=\"http://www.w3.org/2000/svg\"/>"), "image/svg+xml"},
		{[]byte("<?xml version=\"1.0\"?><svg/>"), "image/svg+xml"},
		{[]byte("plain text"), ""},
		{[]byte("tiny"), ""},
	} {
		if got := SniffImageMime(test.data); got != test.want {
			t.Fatalf("SniffImageMime(%q) = %q, want %q", test.data, got, test.want)
		}
	}
	if NormalizeImageMimeType(" Image/PNG; charset=binary ") != "image/png" {
		t.Fatal("MIME normalization failed")
	}
	for mime, ext := range map[string]string{
		"image/jpeg": ".jpg", "image/jpg": ".jpg", "image/png": ".png", "image/webp": ".webp",
		"image/gif": ".gif", "image/svg+xml": ".svg", "image/avif": ".avif", "image/bmp": ".bmp",
	} {
		if got := ExtensionForImageMime(mime); got != ext {
			t.Fatalf("ExtensionForImageMime(%q) = %q, want %q", mime, got, ext)
		}
		if got := ResolveContentTypeByFileName("asset" + ext); got != NormalizeImageMimeType(mime) && !(mime == "image/jpg" && got == "image/jpeg") {
			t.Fatalf("ResolveContentTypeByFileName(%q) = %q", ext, got)
		}
	}
	if ExtensionForImageMime("text/plain") != "" || ResolveContentTypeByFileName("asset.txt") != "application/octet-stream" {
		t.Fatal("unknown image types must have safe fallbacks")
	}
}

func TestAssetStorageLifecycleAndPathBoundaries(t *testing.T) {
	storage := NewAssetStorage(t.TempDir())
	if err := storage.PutObject("room-1", "image.PNG", []byte("image-data")); err != nil {
		t.Fatal(err)
	}
	if err := storage.PutObject("room-1", "../escape.png", []byte("bad")); err == nil {
		t.Fatal("path traversal must be rejected")
	}
	asset, err := storage.GetObject("room-1", "image.PNG")
	if err != nil || asset == nil || !bytes.Equal(asset.Data, []byte("image-data")) || asset.ContentType != "image/png" {
		t.Fatalf("unexpected asset: %+v err=%v", asset, err)
	}
	size, err := storage.GetRoomSizeBytes("room-1")
	if err != nil || size != int64(len("image-data")) {
		t.Fatalf("room size = %d, err=%v", size, err)
	}
	if err := storage.DeleteObject("room-1", "image.PNG"); err != nil {
		t.Fatal(err)
	}
	if err := storage.DeleteObject("room-1", "image.PNG"); err != nil {
		t.Fatal(err)
	}
	asset, err = storage.GetObject("room-1", "image.PNG")
	if err != nil || asset != nil {
		t.Fatalf("deleted asset returned %+v, err=%v", asset, err)
	}
	if err := storage.PutObject("room-2", "image.png", []byte("x")); err != nil {
		t.Fatal(err)
	}
	if err := storage.DeleteRoom("room-2"); err != nil {
		t.Fatal(err)
	}
	if size, err := storage.GetRoomSizeBytes("room-2"); err != nil || size != 0 {
		t.Fatalf("deleted room size = %d, err=%v", size, err)
	}
	if size, err := storage.GetRoomSizeBytes("../invalid"); err != nil || size != 0 {
		t.Fatalf("invalid room size = %d, err=%v", size, err)
	}
}

func TestPersistImageUploadValidationAndQuota(t *testing.T) {
	storage := NewAssetStorage(t.TempDir())
	cfg := Config{MaxImageUploadBytes: 32, MaxRoomAssetsBytes: 32}
	png := []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a}
	for _, test := range []struct {
		name string
		mime string
		data []byte
	}{
		{"empty", "image/png", nil},
		{"too large", "image/png", append(png, make([]byte, 33)...)},
		{"declared not image", "text/plain", png},
		{"unknown bytes", "image/png", []byte("not-a-real-png")},
		{"mismatch", "image/jpeg", png},
		{"svg disabled", "image/svg+xml", []byte("<svg xmlns=\"http://www.w3.org/2000/svg\"/>")},
		{"tiff rejected before decoder", "image/tiff", []byte{'I', 'I', 0x2a, 0x00, 0x08, 0x00}},
	} {
		t.Run(test.name, func(t *testing.T) {
			if _, err := PersistImageUpload(storage, cfg, "room-1", test.mime, test.data); err == nil {
				t.Fatal("expected upload validation to fail")
			}
		})
	}
	url, err := PersistImageUpload(storage, cfg, "room-1", "image/png; charset=binary", png)
	if err != nil || NormalizeManagedUploadURLForRoom(url, "room-1") == "" {
		t.Fatalf("valid PNG upload failed: url=%q err=%v", url, err)
	}
	cfg.MaxRoomAssetsBytes = int64(len(png))
	if _, err := PersistImageUpload(storage, cfg, "room-1", "image/png", png); err == nil {
		t.Fatal("room asset quota must reject the second image")
	}
}

func TestPruneOrphanUploadsRetainsCommittedReferences(t *testing.T) {
	storage := NewAssetStorage(t.TempDir())
	manager := &RoomManager{
		assets: storage,
		room: &Room{
			ID: "room-active",
			Participants: map[string]*RoomParticipant{
				"participant": {UserID: "participant", Works: map[string]ParticipantWorkSubmission{
					"images": {URL: "/uploads/room-active/submitted.png"},
				}},
			},
			PageContents: map[string]PageContent{
				"canvas": {Type: "canvas", Content: `{"files":{"one":{"dataURL":"/uploads/room-active/canvas.png"}}}`},
			},
			UploadOwners: map[string]string{"/uploads/room-active/pending.png": "participant"},
		},
	}
	for _, name := range []string{"pending.png", "submitted.png", "canvas.png", "unused.png"} {
		if err := storage.PutObject("room-active", name, []byte(name)); err != nil {
			t.Fatal(err)
		}
	}
	if err := storage.PutObject("room-closed", "old.png", []byte("old")); err != nil {
		t.Fatal(err)
	}
	temporary := filepath.Join(storage.root, "room-active", ".upload-interrupted")
	if err := os.WriteFile(temporary, []byte("partial"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := manager.PruneOrphanUploads(); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"pending.png", "submitted.png", "canvas.png"} {
		asset, err := storage.GetObject("room-active", name)
		if err != nil || asset == nil {
			t.Fatalf("referenced asset %q was pruned: %+v", name, err)
		}
	}
	for _, name := range []string{"unused.png"} {
		asset, err := storage.GetObject("room-active", name)
		if err != nil || asset != nil {
			t.Fatalf("unreferenced asset %q remains: %+v", name, err)
		}
	}
	if _, err := os.Stat(temporary); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("interrupted upload remains: %v", err)
	}
	if size, err := storage.GetRoomSizeBytes("room-closed"); err != nil || size != 0 {
		t.Fatalf("closed-room files remain: %d, %v", size, err)
	}
}
