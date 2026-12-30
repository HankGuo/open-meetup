package meetup

import (
	"crypto/subtle"
	"os"
	"strconv"
	"strings"
	"time"
)

const (
	RoomParticipantLimitMin = 1
	RoomParticipantLimitMax = 500
	MaxMeetingPages         = 30
	MaxWorkURLLength        = 2048
	MaxWorkDescriptionRunes = 120
	MaxPageTitleRunes       = 64
	MaxRoomIdleDuration     = 8 * time.Hour
	UploadURLPrefix         = "/uploads"
)

type Config struct {
	HostPassword                string
	IsHostPasswordDefault       bool
	DefaultParticipantsPerRoom  int
	DisconnectGrace             time.Duration
	RoomCleanupInterval         time.Duration
	MaxPageContentCanvasBytes   int
	MaxPageContentTextBytes     int
	MaxRoomAssetsBytes          int64
	MaxImageUploadBytes         int64
	AllowSVGUpload              bool
	RPCEventRateLimitMax        int
	RPCEventRateLimitWindow     time.Duration
	TicketCheckRateLimitMax     int
	TicketCheckRateLimitWindow  time.Duration
	ImageUploadRateLimitMax     int
	ImageUploadRateLimitWindow  time.Duration
	CreatePasswordMaxFailures   int
	CreatePasswordFailureWindow time.Duration
	CreatePasswordLockout       time.Duration
	LLMBaseURL                  string
	LLMAPIKey                   string
	LLMModel                    string
	LLMTimeout                  time.Duration
}

func DefaultConfigFromEnv() Config {
	envPassword := strings.TrimSpace(os.Getenv("HOST_PASSWORD"))
	hostPassword := envPassword
	isDefault := false
	if hostPassword == "" {
		hostPassword = "12345678"
		isDefault = true
	}

	return Config{
		HostPassword:                hostPassword,
		IsHostPasswordDefault:       isDefault,
		DefaultParticipantsPerRoom:  parseEnvInt("MAX_PARTICIPANTS_PER_ROOM", 50, RoomParticipantLimitMin, RoomParticipantLimitMax),
		DisconnectGrace:             time.Duration(parseEnvInt("DISCONNECT_GRACE_MS", 300_000, 5_000, 1_800_000)) * time.Millisecond,
		RoomCleanupInterval:         time.Duration(parseEnvInt("ROOM_CLEANUP_INTERVAL_MS", 30_000, 1_000, 60_000)) * time.Millisecond,
		MaxPageContentCanvasBytes:   parseEnvInt("MAX_PAGE_CONTENT_CANVAS_BYTES", 8_000_000, 1_000, maxRoomPageContentBytes-2*1024*1024),
		MaxPageContentTextBytes:     parseEnvInt("MAX_PAGE_CONTENT_TEXT_BYTES", 64_000, 100, 1_000_000),
		MaxRoomAssetsBytes:          int64(parseEnvInt("MAX_ROOM_ASSETS_BYTES", 268_435_456, 1_048_576, 1_073_741_824)),
		MaxImageUploadBytes:         int64(parseEnvInt("IMAGE_UPLOAD_MAX_BYTES", 4_000_000, 10_000, 50_000_000)),
		AllowSVGUpload:              os.Getenv("ALLOW_SVG_UPLOAD") == "1",
		RPCEventRateLimitMax:        parseEnvInt("SOCKET_EVENT_RATE_LIMIT_MAX", 180, 10, 10_000),
		RPCEventRateLimitWindow:     time.Duration(parseEnvInt("SOCKET_EVENT_RATE_LIMIT_WINDOW_MS", 10_000, 1_000, 60_000)) * time.Millisecond,
		TicketCheckRateLimitMax:     parseEnvInt("TICKET_CHECK_RATE_LIMIT_MAX_REQUESTS", 300, 1, 10_000),
		TicketCheckRateLimitWindow:  time.Duration(parseEnvInt("TICKET_CHECK_RATE_LIMIT_WINDOW_MS", 60_000, 1_000, 600_000)) * time.Millisecond,
		ImageUploadRateLimitMax:     parseEnvInt("IMAGE_UPLOAD_RATE_LIMIT_MAX_REQUESTS", 30, 1, 10_000),
		ImageUploadRateLimitWindow:  60 * time.Second,
		CreatePasswordMaxFailures:   parseEnvInt("CREATE_PASSWORD_MAX_FAILURES", 10, 1, 1_000),
		CreatePasswordFailureWindow: time.Duration(parseEnvInt("CREATE_PASSWORD_FAILURE_WINDOW_MS", 300_000, 1_000, 3_600_000)) * time.Millisecond,
		CreatePasswordLockout:       time.Duration(parseEnvInt("CREATE_PASSWORD_LOCKOUT_MS", 300_000, 1_000, 3_600_000)) * time.Millisecond,
		LLMBaseURL:                  strings.TrimSpace(os.Getenv("OPEN_MEETUP_LLM_BASE_URL")),
		LLMAPIKey:                   strings.TrimSpace(os.Getenv("OPEN_MEETUP_LLM_API_KEY")),
		LLMModel:                    strings.TrimSpace(os.Getenv("OPEN_MEETUP_LLM_MODEL")),
		LLMTimeout:                  time.Duration(parseEnvInt("OPEN_MEETUP_LLM_TIMEOUT_MS", 20_000, 1_000, 120_000)) * time.Millisecond,
	}
}

func (c Config) VerifyHostPassword(input string) bool {
	a := []byte(input)
	b := []byte(c.HostPassword)
	if len(a) != len(b) {
		_ = subtle.ConstantTimeCompare(b, b)
		return false
	}
	return subtle.ConstantTimeCompare(a, b) == 1
}

func parseEnvInt(name string, fallback, minVal, maxVal int) int {
	raw := strings.TrimSpace(os.Getenv(name))
	if raw == "" {
		return fallback
	}
	v, err := strconv.Atoi(raw)
	if err != nil || v < minVal || v > maxVal {
		return fallback
	}
	return v
}
