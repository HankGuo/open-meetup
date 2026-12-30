package meetup

import (
	"bytes"
	"io"
	"net/http"
	"testing"
)

func TestRequestOriginAllowed(t *testing.T) {
	for _, test := range []struct {
		name      string
		origin    string
		fetchSite string
		host      string
		want      bool
	}{
		{"missing origin allowed for CLI", "", "", "192.168.1.20:8080", true},
		{"same origin", "http://192.168.1.20:8080", "", "192.168.1.20:8080", true},
		{"cross origin", "https://evil.example", "", "192.168.1.20:8080", false},
		{"null origin", "null", "", "192.168.1.20:8080", false},
		{"malformed origin", "not-a-url", "", "192.168.1.20:8080", false},
		{"cross-site metadata without origin", "", "cross-site", "192.168.1.20:8080", false},
	} {
		t.Run(test.name, func(t *testing.T) {
			req := &http.Request{Host: test.host, Header: http.Header{}}
			if test.origin != "" {
				req.Header.Set("Origin", test.origin)
			}
			if test.fetchSite != "" {
				req.Header.Set("Sec-Fetch-Site", test.fetchSite)
			}
			if got := requestOriginAllowed(req); got != test.want {
				t.Fatalf("requestOriginAllowed() = %v, want %v", got, test.want)
			}
		})
	}
}

func TestValidateServeSecurity(t *testing.T) {
	for _, test := range []struct {
		name     string
		password string
		addr     string
		wantErr  bool
	}{
		{"default rejected on LAN", "12345678", "0.0.0.0:8080", true},
		{"explicit accepted on LAN", "workshop-secret", "0.0.0.0:8080", false},
		{"short rejected on LAN", "short", "0.0.0.0:8080", true},
		{"empty rejected on LAN", "", "0.0.0.0:8080", true},
		{"default allowed on loopback", "12345678", "127.0.0.1:8090", false},
		{"localhost allowed for development", "12345678", "localhost:8090", false},
	} {
		t.Run(test.name, func(t *testing.T) {
			err := validateServeSecurity(Config{HostPassword: test.password}, test.addr)
			if (err != nil) != test.wantErr {
				t.Fatalf("validateServeSecurity() error = %v, wantErr=%v", err, test.wantErr)
			}
		})
	}
}

func TestAPISourceAndAdminBoundaries(t *testing.T) {
	h := newTestHarness(t, "", nil)
	for _, test := range []struct {
		name        string
		method      string
		path        string
		origin      string
		contentType string
		wantStatus  int
	}{
		{"cross-site simple write rejected", http.MethodPost, "/api/rpc/room:create", "https://evil.example", "text/plain", http.StatusForbidden},
		{"cross-site preflight rejected", http.MethodOptions, "/api/rpc/room:join", "https://evil.example", "application/json", http.StatusForbidden},
		{"plain text rejected without CSRF bypass", http.MethodPost, "/api/rpc/room:create", "", "text/plain", http.StatusUnsupportedMediaType},
		{"missing realtime binding rejected", http.MethodPost, "/api/rpc/room:join", "", "application/json", http.StatusBadRequest},
		{"admin UI disabled", http.MethodGet, "/_/", "", "", http.StatusNotFound},
		{"PocketBase collections disabled", http.MethodGet, "/api/collections", "", "", http.StatusNotFound},
	} {
		t.Run(test.name, func(t *testing.T) {
			req, err := http.NewRequest(test.method, h.server.URL+test.path, bytes.NewReader([]byte(`{}`)))
			if err != nil {
				t.Fatal(err)
			}
			if test.origin != "" {
				req.Header.Set("Origin", test.origin)
			}
			if test.contentType != "" {
				req.Header.Set("Content-Type", test.contentType)
			}
			resp, err := h.client.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			defer resp.Body.Close()
			if resp.StatusCode != test.wantStatus {
				body, _ := io.ReadAll(resp.Body)
				t.Fatalf("HTTP %d, want %d: %s", resp.StatusCode, test.wantStatus, body)
			}
			if h.svc.Rooms.GetActiveRoomCount() != 0 {
				t.Fatal("rejected request must not create a room")
			}
		})
	}

	create := h.rpc("room:create", "host-security", nil, map[string]any{
		"userName": "Host", "title": "Allowed same-origin CLI", "password": "test-secret-123",
	})
	if !create.Success {
		t.Fatalf("originless CLI create must remain available: %+v", create.Error)
	}
}

func TestRPCBodyLimitIncludesTrailingData(t *testing.T) {
	h := newTestHarness(t, "", func(cfg *Config) {
		cfg.MaxPageContentCanvasBytes = 64
	})
	prefix := []byte(`{"action":"noop"}`)
	padding := h.svc.Config.MaxPageContentCanvasBytes + 2*1024*1024 + 1 - len(prefix)
	body := append(prefix, bytes.Repeat([]byte{' '}, padding)...)
	req, err := http.NewRequest(http.MethodPost, h.server.URL+"/api/rpc/unknown", bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := h.client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusRequestEntityTooLarge {
		body, _ := io.ReadAll(resp.Body)
		t.Fatalf("oversized trailing body returned HTTP %d, want 413 (canvas limit=%d, body=%d, response=%s)", resp.StatusCode, h.svc.Config.MaxPageContentCanvasBytes, len(body), body)
	}
}
