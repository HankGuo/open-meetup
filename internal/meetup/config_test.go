package meetup

import (
	"encoding/json"
	"testing"
)

func TestParseEnvIntAndPasswordBoundaries(t *testing.T) {
	for _, test := range []struct {
		raw      string
		fallback int
		want     int
	}{
		{"", 50, 50},
		{"not-a-number", 50, 50},
		{"0", 50, 50},
		{"501", 50, 50},
		{"1", 50, 1},
		{"500", 50, 500},
		{" 42 ", 50, 42},
	} {
		t.Setenv("OPEN_MEETUP_TEST_INT", test.raw)
		if got := parseEnvInt("OPEN_MEETUP_TEST_INT", test.fallback, 1, 500); got != test.want {
			t.Fatalf("parseEnvInt(%q) = %d, want %d", test.raw, got, test.want)
		}
	}
	cfg := Config{HostPassword: "保密-123"}
	if !cfg.VerifyHostPassword("保密-123") || cfg.VerifyHostPassword("保密-1234") || cfg.VerifyHostPassword("wrong") {
		t.Fatal("host password verification must accept only an exact match")
	}
}

func TestPageContentEntryJSONValidation(t *testing.T) {
	for _, raw := range []string{
		`["page-1"]`,
		`["page-1", {"type":"markdown"}, "extra"]`,
		`[1, null]`,
		`["page-1", "markdown"]`,
		`not-json`,
	} {
		var entry PageContentEntry
		if err := json.Unmarshal([]byte(raw), &entry); err == nil {
			t.Fatalf("malformed page content entry accepted: %s", raw)
		}
	}
	var nullable PageContentEntry
	if err := json.Unmarshal([]byte(`["page-1", null]`), &nullable); err != nil || nullable.Content != nil {
		t.Fatalf("nullable page content failed: %+v, err=%v", nullable, err)
	}
}
