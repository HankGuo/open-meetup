package meetup

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

var (
	safeRoomIDPattern   = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,128}$`)
	safeFileNamePattern = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,128}\.(png|jpe?g|gif|webp|svg|avif|bmp)$`)
	safeFileNameCI      = regexp.MustCompile(`(?i)^[a-zA-Z0-9_-]{1,128}\.(png|jpe?g|gif|webp|svg|avif|bmp)$`)
)

type StoredAsset struct {
	Data        []byte
	ContentType string
}

type AssetStorage struct {
	root string
}

func NewAssetStorage(root string) *AssetStorage {
	abs, err := filepath.Abs(root)
	if err != nil {
		abs = root
	}
	return &AssetStorage{root: abs}
}

func (s *AssetStorage) resolveSafePath(roomID, fileName string) (string, string, bool) {
	roomID = strings.TrimSpace(roomID)
	fileName = strings.TrimSpace(fileName)
	if !safeRoomIDPattern.MatchString(roomID) || !safeFileNameCI.MatchString(fileName) {
		return "", "", false
	}
	roomDir := filepath.Join(s.root, roomID)
	filePath := filepath.Join(roomDir, fileName)
	if !isSubPath(s.root, roomDir) || !isSubPath(roomDir, filePath) || filepath.Dir(filePath) != roomDir {
		return "", "", false
	}
	return roomDir, filePath, true
}

func isSubPath(root, target string) bool {
	rel, err := filepath.Rel(root, target)
	if err != nil {
		return false
	}
	if rel == "." || rel == "" {
		return true
	}
	return !strings.HasPrefix(rel, "..") && !filepath.IsAbs(rel)
}

func (s *AssetStorage) PutObject(roomID, fileName string, data []byte) error {
	roomDir, filePath, ok := s.resolveSafePath(roomID, fileName)
	if !ok {
		return errors.New("invalid upload path")
	}
	if err := os.MkdirAll(roomDir, 0o750); err != nil {
		return err
	}
	temporary, err := os.CreateTemp(roomDir, ".upload-*")
	if err != nil {
		return err
	}
	temporaryPath := temporary.Name()
	defer func() {
		_ = temporary.Close()
		_ = os.Remove(temporaryPath)
	}()
	if err := temporary.Chmod(0o640); err != nil {
		return err
	}
	if _, err := temporary.Write(data); err != nil {
		return err
	}
	if err := temporary.Sync(); err != nil {
		return err
	}
	if err := temporary.Close(); err != nil {
		return err
	}
	return os.Rename(temporaryPath, filePath)
}

func (s *AssetStorage) HasObject(roomID, fileName string) (bool, error) {
	_, filePath, ok := s.resolveSafePath(roomID, fileName)
	if !ok {
		return false, nil
	}
	info, err := os.Lstat(filePath)
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return info.Mode().IsRegular() && info.Size() > 0, nil
}

func (s *AssetStorage) GetObject(roomID, fileName string) (*StoredAsset, error) {
	_, filePath, ok := s.resolveSafePath(roomID, fileName)
	if !ok {
		return nil, nil
	}
	data, err := os.ReadFile(filePath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, nil
		}
		return nil, err
	}
	return &StoredAsset{
		Data:        data,
		ContentType: ResolveContentTypeByFileName(fileName),
	}, nil
}

func (s *AssetStorage) DeleteObject(roomID, fileName string) error {
	roomDir, filePath, ok := s.resolveSafePath(roomID, fileName)
	if !ok {
		return nil
	}
	if err := os.Remove(filePath); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	entries, err := os.ReadDir(roomDir)
	if err == nil && len(entries) == 0 {
		_ = os.Remove(roomDir)
	}
	return nil
}

func (s *AssetStorage) DeleteRoom(roomID string) error {
	roomID = strings.TrimSpace(roomID)
	if !safeRoomIDPattern.MatchString(roomID) {
		return nil
	}
	roomDir := filepath.Join(s.root, roomID)
	if !isSubPath(s.root, roomDir) {
		return nil
	}
	return os.RemoveAll(roomDir)
}

func (s *AssetStorage) PruneOrphans(activeRoomID string, keep func(fileName string) bool) error {
	entries, err := os.ReadDir(s.root)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	var errs []error
	for _, entry := range entries {
		if !entry.IsDir() || !safeRoomIDPattern.MatchString(entry.Name()) {
			continue
		}
		if entry.Name() != activeRoomID {
			if err := os.RemoveAll(filepath.Join(s.root, entry.Name())); err != nil {
				errs = append(errs, err)
			}
			continue
		}
		roomDir := filepath.Join(s.root, entry.Name())
		files, err := os.ReadDir(roomDir)
		if err != nil {
			errs = append(errs, err)
			continue
		}
		for _, file := range files {
			if file.IsDir() {
				continue
			}
			if strings.HasPrefix(file.Name(), ".upload-") {
				if err := os.Remove(filepath.Join(roomDir, file.Name())); err != nil && !errors.Is(err, os.ErrNotExist) {
					errs = append(errs, err)
				}
				continue
			}
			if !safeFileNameCI.MatchString(file.Name()) || (keep != nil && keep(file.Name())) {
				continue
			}
			if err := s.DeleteObject(entry.Name(), file.Name()); err != nil {
				errs = append(errs, err)
			}
		}
	}
	return errors.Join(errs...)
}

func (s *AssetStorage) GetRoomSizeBytes(roomID string) (int64, error) {
	roomID = strings.TrimSpace(roomID)
	if !safeRoomIDPattern.MatchString(roomID) {
		return 0, nil
	}
	roomDir := filepath.Join(s.root, roomID)
	if !isSubPath(s.root, roomDir) {
		return 0, nil
	}
	entries, err := os.ReadDir(roomDir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) || errors.Is(err, fs.ErrNotExist) {
			return 0, nil
		}
		return 0, err
	}
	var total int64
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		info, err := entry.Info()
		if err == nil {
			total += info.Size()
		}
	}
	return total, nil
}

func ResolveContentTypeByFileName(fileName string) string {
	lower := strings.ToLower(fileName)
	switch {
	case strings.HasSuffix(lower, ".jpg"), strings.HasSuffix(lower, ".jpeg"):
		return "image/jpeg"
	case strings.HasSuffix(lower, ".png"):
		return "image/png"
	case strings.HasSuffix(lower, ".webp"):
		return "image/webp"
	case strings.HasSuffix(lower, ".gif"):
		return "image/gif"
	case strings.HasSuffix(lower, ".svg"):
		return "image/svg+xml"
	case strings.HasSuffix(lower, ".avif"):
		return "image/avif"
	case strings.HasSuffix(lower, ".bmp"):
		return "image/bmp"
	default:
		return "application/octet-stream"
	}
}

func NormalizeImageMimeType(raw string) string {
	idx := strings.IndexByte(raw, ';')
	if idx >= 0 {
		raw = raw[:idx]
	}
	return strings.ToLower(strings.TrimSpace(raw))
}

func SniffImageMime(data []byte) string {
	if len(data) < 6 {
		return ""
	}
	if len(data) >= 8 &&
		data[0] == 0x89 && data[1] == 0x50 && data[2] == 0x4e && data[3] == 0x47 &&
		data[4] == 0x0d && data[5] == 0x0a && data[6] == 0x1a && data[7] == 0x0a {
		return "image/png"
	}
	if data[0] == 0xff && data[1] == 0xd8 && data[2] == 0xff {
		return "image/jpeg"
	}
	if string(data[:3]) == "GIF" {
		return "image/gif"
	}
	if len(data) >= 12 && string(data[:4]) == "RIFF" && string(data[8:12]) == "WEBP" {
		return "image/webp"
	}
	if len(data) >= 12 && string(data[4:8]) == "ftyp" && strings.HasPrefix(string(data[8:12]), "avi") {
		return "image/avif"
	}
	if data[0] == 0x42 && data[1] == 0x4d {
		return "image/bmp"
	}
	headLen := len(data)
	if headLen > 256 {
		headLen = 256
	}
	head := strings.ToLower(string(bytes.TrimLeft(data[:headLen], " \t\r\n")))
	if strings.HasPrefix(head, "<?xml") || strings.HasPrefix(head, "<svg") {
		return "image/svg+xml"
	}
	return ""
}

func ExtensionForImageMime(mimeType string) string {
	switch mimeType {
	case "image/jpeg", "image/jpg":
		return ".jpg"
	case "image/png":
		return ".png"
	case "image/webp":
		return ".webp"
	case "image/gif":
		return ".gif"
	case "image/svg+xml":
		return ".svg"
	case "image/avif":
		return ".avif"
	case "image/bmp":
		return ".bmp"
	default:
		return ""
	}
}

func PersistImageUpload(storage *AssetStorage, cfg Config, roomID string, mimeTypeInput string, data []byte) (string, error) {
	if len(data) == 0 || int64(len(data)) > cfg.MaxImageUploadBytes {
		return "", errors.New("image payload size invalid")
	}
	mimeType := NormalizeImageMimeType(mimeTypeInput)
	sniffed := SniffImageMime(data)
	if sniffed == "" || !strings.HasPrefix(mimeType, "image/") {
		return "", errors.New("unsupported image content")
	}
	if sniffed == "image/svg+xml" {
		if !cfg.AllowSVGUpload || mimeType != "image/svg+xml" {
			return "", errors.New("svg upload disabled")
		}
	} else if sniffed != mimeType && !(sniffed == "image/jpeg" && mimeType == "image/jpg") {
		return "", errors.New("content-type does not match magic bytes")
	}

	ext := ExtensionForImageMime(sniffed)
	if ext == "" {
		return "", errors.New("unknown image extension")
	}

	used, err := storage.GetRoomSizeBytes(roomID)
	if err != nil || used+int64(len(data)) > cfg.MaxRoomAssetsBytes {
		return "", errors.New("room asset quota exceeded")
	}

	var rnd [5]byte
	_, _ = rand.Read(rnd[:])
	fileName := fmt.Sprintf("%s-%s%s", strconv.FormatInt(time.Now().UnixMilli(), 36), hex.EncodeToString(rnd[:]), ext)
	if err := storage.PutObject(roomID, fileName, data); err != nil {
		return "", err
	}
	return fmt.Sprintf("%s/%s/%s", UploadURLPrefix, roomID, fileName), nil
}

func NormalizeManagedUploadPath(rawPath string) string {
	cleaned := path.Clean("/" + strings.TrimPrefix(strings.TrimSpace(rawPath), "/"))
	prefix := UploadURLPrefix + "/"
	if !strings.HasPrefix(cleaned, prefix) {
		return ""
	}
	tail := strings.TrimPrefix(cleaned, prefix)
	parts := strings.Split(tail, "/")
	if len(parts) != 2 {
		return ""
	}
	roomID, fileName := parts[0], parts[1]
	if !safeRoomIDPattern.MatchString(roomID) || !safeFileNameCI.MatchString(fileName) {
		return ""
	}
	return prefix + roomID + "/" + fileName
}

func NormalizeManagedUploadURLForRoom(rawURL, roomID string) string {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return ""
	}
	candidate := trimmed
	if !strings.HasPrefix(trimmed, UploadURLPrefix+"/") {
		// Allow full URL whose pathname points to /uploads/<roomId>/<file>
		if idx := strings.Index(trimmed, UploadURLPrefix+"/"); idx >= 0 {
			candidate = trimmed[idx:]
			if q := strings.IndexAny(candidate, "?#"); q >= 0 {
				candidate = candidate[:q]
			}
		} else {
			return ""
		}
	}
	normalized := NormalizeManagedUploadPath(candidate)
	if normalized == "" {
		return ""
	}
	if !strings.HasPrefix(normalized, UploadURLPrefix+"/"+roomID+"/") {
		return ""
	}
	return normalized
}

func SanitizeUploadRoomID(segment string) string {
	trimmed := strings.TrimSpace(segment)
	if !safeRoomIDPattern.MatchString(trimmed) {
		return ""
	}
	return trimmed
}

func SanitizeUploadFileName(segment string) string {
	trimmed := strings.TrimSpace(segment)
	if !safeFileNameCI.MatchString(trimmed) {
		return ""
	}
	return trimmed
}
