package meetup

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestRoomLifecycleAndRestartRecovery(t *testing.T) {
	dataDir := t.TempDir()

	// Boot 1: Host creates room, configures pages, starts live, participant joins & submits work.
	h1 := newTestHarness(t, dataDir, nil)
	hostSSE := h1.connectSSE("host-cli-1", nil)
	defer hostSSE.Close()

	createEnv := h1.rpc("room:create", "host-cli-1", nil, map[string]any{
		"userName":         "AliceHost",
		"title":            "PocketBase LAN Workshop",
		"password":         "test-secret-123",
		"participantLimit": 20,
	})
	hostSync := h1.decodeSync(createEnv)
	hostIdent := &Identity{UserID: hostSync.UserID, SessionID: hostSync.SessionID}
	if hostSync.RoomCode == "" || hostSync.Ticket == "" {
		t.Fatalf("expected non-empty room code and host ticket, got code=%q ticket=%q", hostSync.RoomCode, hostSync.Ticket)
	}

	// Add one canvas page + one showcase page
	pagesEnv := h1.rpc("pages:update", "host-cli-1", hostIdent, map[string]any{
		"pages": []map[string]any{
			{"id": "p-canvas", "kind": "canvas", "theme": 1, "title": "开场白板"},
			{"id": "p-show", "kind": "showcase", "theme": 3, "title": "作品共创", "submissionMode": "url", "rankingEnabled": true},
		},
	})
	if !pagesEnv.Success {
		t.Fatalf("pages:update failed: %+v", pagesEnv.Error)
	}

	contentEnv := h1.rpc("page:update", "host-cli-1", hostIdent, map[string]any{
		"pageId":  "p-canvas",
		"content": map[string]any{"type": "markdown", "content": "# 欢迎来到局域网工作坊"},
	})
	if !contentEnv.Success {
		t.Fatalf("page:update failed: %+v", contentEnv.Error)
	}

	if res := h1.rpc("control:start-live", "host-cli-1", hostIdent, nil); !res.Success {
		t.Fatalf("start-live failed: %+v", res.Error)
	}
	if res := h1.rpc("control:next", "host-cli-1", hostIdent, nil); !res.Success {
		t.Fatalf("control:next failed: %+v", res.Error)
	}

	// Participant joins via SSE + RPC
	p1SSE := h1.connectSSE("p1-cli-1", nil)
	p1Sync := h1.decodeSync(h1.rpc("room:join", "p1-cli-1", nil, map[string]any{
		"userName": "BobBuilder",
	}))
	p1Ident := &Identity{UserID: p1Sync.UserID, SessionID: p1Sync.SessionID}

	// Active ticket hijack attempt must fail with SESSION_ACTIVE
	hijack := h1.rpc("room:join", "hijacker-cli", nil, map[string]any{
		"userName": "",
		"ticket":   p1Sync.Ticket,
	})
	if hijack.Success || hijack.Error == nil || hijack.Error.Code != ErrSessionActive {
		t.Fatalf("expected SESSION_ACTIVE on ticket hijack, got %+v", hijack)
	}

	// Submit showcase work
	subRes := h1.rpc("work:submit", "p1-cli-1", p1Ident, map[string]any{
		"pageId":      "p-show",
		"url":         "https://example.com/bob-agent",
		"description": "离线本地 Agent 知识库 Demo",
	})
	if !subRes.Success {
		t.Fatalf("work:submit failed: %+v", subRes.Error)
	}

	// Verify host SSE received state:sync containing Bob's work
	if _, ok := hostSSE.WaitEvent("state:sync", 3*time.Second); !ok {
		t.Fatalf("host SSE did not receive state:sync broadcast")
	}

	p1SSE.Close()
	hostSSE.Close()
	h1.Close()

	// Boot 2: Restart PocketBase on the SAME SQLite dataDir — room state MUST recover automatically!
	h2 := newTestHarness(t, dataDir, nil)

	resp, err := h2.client.Get(h2.server.URL + "/api/room/current")
	if err != nil {
		t.Fatalf("GET /api/room/current after restart: %v", err)
	}
	defer resp.Body.Close()
	var current map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&current); err != nil {
		t.Fatalf("decode current room: %v", err)
	}
	if current["exists"] != true || current["title"] != "PocketBase LAN Workshop" || current["code"] != hostSync.RoomCode {
		t.Fatalf("unexpected recovered room summary: %+v", current)
	}
	if int(current["currentStep"].(float64)) != 1 || current["phase"] != "live" {
		t.Fatalf("expected recovered live step=1, got %+v", current)
	}

	// Host reconnects with original (userId, sessionId)
	hostSSE2 := h2.connectSSE("host-cli-2", nil)
	defer hostSSE2.Close()
	reHost := h2.decodeSync(h2.rpc("room:reconnect", "host-cli-2", nil, map[string]any{
		"userId":    hostIdent.UserID,
		"sessionId": hostIdent.SessionID,
	}))
	if reHost.UserRole != RoleHost || len(reHost.Pages) != 2 || len(reHost.PageContents) != 1 {
		t.Fatalf("host recovery state incomplete: %+v", reHost)
	}

	// Participant rejoins using original Ticket after restart
	p1SSE2 := h2.connectSSE("p1-cli-2", nil)
	defer p1SSE2.Close()
	reP1 := h2.decodeSync(h2.rpc("room:join", "p1-cli-2", nil, map[string]any{
		"userName": "",
		"ticket":   p1Sync.Ticket,
	}))
	if reP1.UserID != p1Sync.UserID {
		t.Fatalf("expected same userId on ticket rejoin, got %q != %q", reP1.UserID, p1Sync.UserID)
	}
	foundWork := false
	for _, m := range reP1.Participants {
		if m.UserID == p1Sync.UserID && m.Works["p-show"].Description == "离线本地 Agent 知识库 Demo" {
			foundWork = true
		}
	}
	if !foundWork {
		t.Fatalf("recovered participant work missing after restart: %+v", reP1.Participants)
	}

	// End room and confirm SQLite is cleared so a third restart starts empty
	if res := h2.rpc("room:end", "host-cli-2", hostIdent, nil); !res.Success {
		t.Fatalf("room:end failed: %+v", res.Error)
	}
	if _, ok := p1SSE2.WaitEvent("room:closed", 3*time.Second); !ok {
		t.Fatalf("participant did not receive room:closed event")
	}

	p1SSE2.Close()
	hostSSE2.Close()
	h2.Close()

	h3 := newTestHarness(t, dataDir, nil)
	resp3, err := h3.client.Get(h3.server.URL + "/api/room/current")
	if err != nil {
		t.Fatalf("GET /api/room/current after room end: %v", err)
	}
	defer resp3.Body.Close()
	var afterEnd map[string]any
	_ = json.NewDecoder(resp3.Body).Decode(&afterEnd)
	if afterEnd["exists"] != false {
		t.Fatalf("expected no active room after explicit room:end, got %+v", afterEnd)
	}
}

func TestImageUploadSecurityAndMagicBytes(t *testing.T) {
	h := newTestHarness(t, "", nil)
	hostSync := h.decodeSync(h.rpc("room:create", "host", nil, map[string]any{
		"userName": "Host",
		"title":    "Upload Security Room",
		"password": "test-secret-123",
	}))
	hostIdent := &Identity{UserID: hostSync.UserID, SessionID: hostSync.SessionID}

	h.rpc("pages:update", "host", hostIdent, map[string]any{
		"pages": []map[string]any{
			{"id": "img-page", "kind": "showcase", "theme": 3, "title": "截图墙", "submissionMode": "image", "rankingEnabled": true},
		},
	})
	h.rpc("control:start-live", "host", hostIdent, nil)

	pSync := h.decodeSync(h.rpc("room:join", "p1", nil, map[string]any{"userName": "Eve"}))

	// 1. Forged PNG header with plain text payload must be rejected
	reqBad, _ := http.NewRequest(http.MethodPost, h.server.URL+"/api/uploads/image", strings.NewReader("not-actually-a-png"))
	reqBad.Header.Set("Content-Type", "image/png")
	reqBad.Header.Set("X-Open-Meetup-Ticket", pSync.Ticket)
	reqBad.Header.Set("X-Open-Meetup-Page-Id", "img-page")
	respBad, err := h.client.Do(reqBad)
	if err != nil {
		t.Fatalf("bad upload request error: %v", err)
	}
	respBad.Body.Close()
	if respBad.StatusCode != http.StatusBadRequest {
		t.Fatalf("expected 400 for spoofed image bytes, got %d", respBad.StatusCode)
	}

	// 2. Valid minimal PNG magic bytes must succeed and serve with CSP: sandbox + nosniff
	validPNG := []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d}
	reqGood, _ := http.NewRequest(http.MethodPost, h.server.URL+"/api/uploads/image", bytes.NewReader(validPNG))
	reqGood.Header.Set("Content-Type", "image/png")
	reqGood.Header.Set("X-Open-Meetup-Ticket", pSync.Ticket)
	reqGood.Header.Set("X-Open-Meetup-Page-Id", "img-page")
	respGood, err := h.client.Do(reqGood)
	if err != nil {
		t.Fatalf("good upload request error: %v", err)
	}
	defer respGood.Body.Close()
	if respGood.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(respGood.Body)
		t.Fatalf("expected 200 for valid PNG, got %d (%s)", respGood.StatusCode, string(body))
	}
	var upBody struct {
		URL string `json:"url"`
	}
	_ = json.NewDecoder(respGood.Body).Decode(&upBody)
	if !strings.HasPrefix(upBody.URL, "/uploads/") {
		t.Fatalf("unexpected upload url: %q", upBody.URL)
	}

	// Fetch uploaded image and verify security headers
	getResp, err := h.client.Get(h.server.URL + upBody.URL)
	if err != nil {
		t.Fatalf("GET uploaded asset: %v", err)
	}
	defer getResp.Body.Close()
	if getResp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 serving uploaded asset, got %d", getResp.StatusCode)
	}
	if getResp.Header.Get("Content-Security-Policy") != "sandbox" {
		t.Fatalf("expected Content-Security-Policy: sandbox, got %q", getResp.Header.Get("Content-Security-Policy"))
	}
	if getResp.Header.Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("expected nosniff header, got %q", getResp.Header.Get("X-Content-Type-Options"))
	}
}
