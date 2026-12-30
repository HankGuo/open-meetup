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

func TestRoomNavigationTemplateOutcomesAndDeparture(t *testing.T) {
	h := newTestHarness(t, "", nil)
	hostEvents := h.connectSSE("host-operations", nil)
	defer hostEvents.Close()

	if res := h.rpc("room:leave", "anonymous", nil, nil); res.Success || res.Error.Code != ErrNotAuthenticated {
		t.Fatalf("anonymous leave must fail with NOT_AUTHENTICATED: %+v", res)
	}
	hostSync := h.decodeSync(h.rpc("room:create", "host-operations", nil, map[string]any{
		"userName": "Host",
		"title":    "Room operations",
		"password": "test-secret-123",
	}))
	hostIdent := &Identity{UserID: hostSync.UserID, SessionID: hostSync.SessionID}

	if res := h.rpc("layout:import", "host-operations", hostIdent, map[string]any{"version": 2}); res.Success {
		t.Fatal("unsupported template version must be rejected")
	}
	template := map[string]any{
		"version": 1,
		"pages": []map[string]any{
			{"id": "brief", "kind": "canvas", "theme": 1, "title": "任务说明"},
			{"id": "works", "kind": "showcase", "theme": 3, "title": "作品墙", "submissionMode": "url", "rankingEnabled": false},
		},
		"pageContents": []any{
			[]any{"brief", map[string]any{"type": "markdown", "content": "# 先完成邻桌任务"}},
		},
	}
	imported := h.decodeSync(h.rpc("layout:import", "host-operations", hostIdent, map[string]any{"template": template}))
	if len(imported.Pages) != 2 || len(imported.PageContents) != 1 {
		t.Fatalf("template did not restore pages and content: %+v", imported)
	}
	if !h.svc.Rooms.CheckTicket(strings.ToLower(hostSync.Ticket)) || h.svc.Rooms.CheckTicket("TKT-NOT-REAL") {
		t.Fatal("ticket lookup must normalize valid tickets and reject unknown tickets")
	}
	assertTicketCheck(t, h, hostSync.Ticket, http.StatusOK, true)
	assertTicketCheck(t, h, "TKT-NOT-REAL", http.StatusOK, false)

	participantEvents := h.connectSSE("participant-operations", nil)
	participantSync := h.decodeSync(h.rpc("room:join", "participant-operations", nil, map[string]any{"userName": "Participant"}))
	participantIdent := &Identity{UserID: participantSync.UserID, SessionID: participantSync.SessionID}
	if res := h.rpc("room:outcomes", "participant-operations", participantIdent, nil); res.Success || res.Error.Code != ErrNotAuthorized {
		t.Fatalf("participant outcomes export must be forbidden: %+v", res)
	}

	if res := h.rpc("control:start-live", "host-operations", hostIdent, nil); !res.Success {
		t.Fatalf("start live: %+v", res.Error)
	}
	for _, action := range []string{"control:next", "control:next", "control:prev", "control:prev"} {
		if res := h.rpc(action, "host-operations", hostIdent, nil); !res.Success {
			t.Fatalf("%s: %+v", action, res.Error)
		}
	}
	if step := h.svc.Rooms.GetActiveRoomSummary()["currentStep"]; step != 0 {
		t.Fatalf("navigation must stay within page bounds, got step %d", step)
	}
	if res := h.rpc("layout:import", "host-operations", hostIdent, map[string]any{"template": template}); res.Success {
		t.Fatal("template import must be frozen while live")
	}
	if res := h.rpc("pages:update", "host-operations", hostIdent, map[string]any{"pages": []any{}}); res.Success {
		t.Fatal("page configuration must be frozen while live")
	}
	if res := h.rpc("control:prev", "participant-operations", participantIdent, nil); res.Success || res.Error.Code != ErrNotAuthorized {
		t.Fatalf("participant navigation must be forbidden: %+v", res)
	}
	if res := h.rpc("check-in:open", "host-operations", hostIdent, nil); !res.Success {
		t.Fatalf("open check-in: %+v", res.Error)
	}
	if res := h.rpc("work:submit", "participant-operations", participantIdent, map[string]any{
		"pageId": "works", "url": "https://example.test/result", "description": "可复核的成果",
	}); !res.Success {
		t.Fatalf("submit work: %+v", res.Error)
	}

	outcomesRes := h.rpc("room:outcomes", "host-operations", hostIdent, nil)
	var outcomes WorkshopOutcomes
	if err := json.Unmarshal(outcomesRes.Data, &outcomes); err != nil {
		t.Fatal(err)
	}
	if outcomes.JoinedSessions != 1 || outcomes.SubmittingSessions != 1 || outcomes.URLSubmissions != 1 {
		t.Fatalf("unexpected outcomes: %+v", outcomes)
	}
	if res := h.rpc("control:return-setup", "host-operations", hostIdent, nil); !res.Success {
		t.Fatalf("return to setup: %+v", res.Error)
	}
	checkInsRes := h.rpc("check-in:list", "host-operations", hostIdent, nil)
	var checkIns []CheckInRound
	_ = json.Unmarshal(checkInsRes.Data, &checkIns)
	if len(checkIns) != 1 || checkIns[0].Open {
		t.Fatalf("return to setup must close the active check-in: %+v", checkIns)
	}
	if res := h.rpc("page:update", "host-operations", hostIdent, map[string]any{"pageId": "brief", "content": nil}); !res.Success {
		t.Fatalf("clear page content: %+v", res.Error)
	}
	if res := h.rpc("room:end", "participant-operations", participantIdent, nil); res.Success || res.Error.Code != ErrNotAuthorized {
		t.Fatalf("participant room end must be forbidden: %+v", res)
	}

	leaveRes := h.rpc("room:leave", "participant-operations", participantIdent, nil)
	var leave struct {
		RoomClosed bool `json:"roomClosed"`
	}
	if err := json.Unmarshal(leaveRes.Data, &leave); err != nil || leave.RoomClosed {
		t.Fatalf("participant leave must keep the room open: %+v %v", leave, err)
	}
	participantEvents.Close()
	if h.svc.Rooms.CheckTicket(participantSync.Ticket) {
		t.Fatal("departed participant ticket must no longer be valid")
	}

	kickedEvents := h.connectSSE("kicked-participant", nil)
	kickedSync := h.decodeSync(h.rpc("room:join", "kicked-participant", nil, map[string]any{"userName": "Second"}))
	kickedIdent := &Identity{UserID: kickedSync.UserID, SessionID: kickedSync.SessionID}
	if res := h.rpc("room:kick", "kicked-participant", kickedIdent, map[string]any{"userId": hostSync.UserID}); res.Success || res.Error.Code != ErrNotAuthorized {
		t.Fatalf("participant kick must be forbidden: %+v", res)
	}
	if res := h.rpc("room:kick", "host-operations", hostIdent, map[string]any{"userId": hostSync.UserID}); res.Success {
		t.Fatal("host must not be kicked as a participant")
	}
	if res := h.rpc("room:kick", "host-operations", hostIdent, map[string]any{"userId": kickedSync.UserID}); !res.Success {
		t.Fatalf("host kick: %+v", res.Error)
	}
	if _, ok := kickedEvents.WaitEvent("room:kicked", 3*time.Second); !ok {
		t.Fatal("kicked participant did not receive a targeted SSE notification")
	}
	kickedEvents.Close()

	observerEvents := h.connectSSE("room-observer", nil)
	defer observerEvents.Close()
	h.decodeSync(h.rpc("room:join", "room-observer", nil, map[string]any{"userName": "Observer"}))
	if res := h.rpc("room:leave", "host-operations", hostIdent, nil); !res.Success {
		t.Fatalf("host leave: %+v", res.Error)
	}
	if _, ok := observerEvents.WaitEvent("room:closed", 3*time.Second); !ok {
		t.Fatal("host departure must broadcast room closure to remaining participants")
	}
	if h.svc.Rooms.GetActiveRoomCount() != 0 || h.svc.Rooms.GetPublicSnapshot() != nil {
		t.Fatal("host departure must clear the active room")
	}
}

func TestTemplateAssetUploadAndParticipantRevert(t *testing.T) {
	h := newTestHarness(t, "", nil)
	hostSync := h.decodeSync(h.rpc("room:create", "host-assets", nil, map[string]any{
		"userName": "Host", "title": "Assets", "password": "test-secret-123",
	}))
	participantSync := h.decodeSync(h.rpc("room:join", "participant-assets", nil, map[string]any{"userName": "Participant"}))
	participantIdent := &Identity{UserID: participantSync.UserID, SessionID: participantSync.SessionID}
	hostIdent := &Identity{UserID: hostSync.UserID, SessionID: hostSync.SessionID}

	for _, test := range []struct {
		name        string
		ticket      string
		contentType string
		body        string
		wantStatus  int
	}{
		{"missing ticket", "", "image/png", "png", http.StatusBadRequest},
		{"wrong type", hostSync.Ticket, "application/json", "{}", http.StatusBadRequest},
		{"empty payload", hostSync.Ticket, "image/png", "", http.StatusBadRequest},
		{"participant forbidden", participantSync.Ticket, "image/png", "png", http.StatusForbidden},
		{"fake image", hostSync.Ticket, "image/png", "not-a-png", http.StatusBadRequest},
	} {
		t.Run(test.name, func(t *testing.T) {
			resp := uploadTemplateAsset(t, h, test.ticket, test.contentType, []byte(test.body))
			defer resp.Body.Close()
			if resp.StatusCode != test.wantStatus {
				body, _ := io.ReadAll(resp.Body)
				t.Fatalf("got HTTP %d, want %d: %s", resp.StatusCode, test.wantStatus, body)
			}
		})
	}

	png := []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d}
	resp := uploadTemplateAsset(t, h, hostSync.Ticket, "image/png", png)
	var uploaded struct {
		URL string `json:"url"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&uploaded); err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || NormalizeManagedUploadURLForRoom(uploaded.URL, h.svc.Rooms.ActiveRoomID()) == "" {
		t.Fatalf("unexpected template asset response: HTTP %d %+v", resp.StatusCode, uploaded)
	}
	if res := h.rpc("upload:revert", "host-assets", hostIdent, map[string]any{"url": uploaded.URL}); res.Success || res.Error.Code != ErrNotAuthorized {
		t.Fatalf("host must not use participant upload revert: %+v", res)
	}
	if res := h.rpc("upload:revert", "participant-assets", participantIdent, map[string]any{"url": uploaded.URL}); res.Success || res.Error.Code != ErrNotAuthorized {
		t.Fatalf("participant must not delete a host template asset: %+v", res)
	}
	if res := h.rpc("pages:update", "host-assets", hostIdent, map[string]any{
		"pages": []map[string]any{{"id": "participant-image", "kind": "showcase", "theme": 3, "title": "图片页", "submissionMode": "image"}},
	}); !res.Success {
		t.Fatalf("configure participant image page: %+v", res.Error)
	}
	if res := h.rpc("control:start-live", "host-assets", hostIdent, nil); !res.Success {
		t.Fatalf("start live: %+v", res.Error)
	}
	participantUploadResp := uploadParticipantAsset(t, h, participantSync.Ticket, "participant-image", png)
	var participantUpload struct {
		URL string `json:"url"`
	}
	if err := json.NewDecoder(participantUploadResp.Body).Decode(&participantUpload); err != nil {
		t.Fatal(err)
	}
	participantUploadResp.Body.Close()
	if participantUploadResp.StatusCode != http.StatusOK {
		t.Fatalf("participant image upload failed: HTTP %d", participantUploadResp.StatusCode)
	}
	if res := h.rpc("upload:revert", "participant-assets", participantIdent, map[string]any{"url": "https://example.test/not-managed"}); res.Success {
		t.Fatal("external upload URL must be rejected")
	}
	if res := h.rpc("upload:revert", "participant-assets", participantIdent, map[string]any{"url": participantUpload.URL}); !res.Success {
		t.Fatalf("participant must revert their own pending upload: %+v", res.Error)
	}
	asset, err := h.svc.Assets.GetObject(h.svc.Rooms.ActiveRoomID(), strings.TrimPrefix(uploaded.URL, UploadURLPrefix+"/"+h.svc.Rooms.ActiveRoomID()+"/"))
	if err != nil || asset == nil {
		t.Fatalf("host template asset must remain after participant rejection: asset=%+v err=%v", asset, err)
	}
}

func assertTicketCheck(t *testing.T, h *testHarness, ticket string, wantStatus int, wantValid bool) {
	t.Helper()
	body, _ := json.Marshal(map[string]string{"ticket": ticket})
	resp, err := h.client.Post(h.server.URL+"/api/room/ticket-check", "application/json", bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var result struct {
		Valid bool `json:"valid"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != wantStatus || result.Valid != wantValid {
		t.Fatalf("ticket check got HTTP %d valid=%v, want HTTP %d valid=%v", resp.StatusCode, result.Valid, wantStatus, wantValid)
	}
}

func uploadParticipantAsset(t *testing.T, h *testHarness, ticket, pageID string, body []byte) *http.Response {
	t.Helper()
	req, err := http.NewRequest(http.MethodPost, h.server.URL+"/api/uploads/image", bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "image/png")
	req.Header.Set("X-Open-Meetup-Ticket", ticket)
	req.Header.Set("X-Open-Meetup-Page-Id", pageID)
	resp, err := h.client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	return resp
}

func uploadTemplateAsset(t *testing.T, h *testHarness, ticket, contentType string, body []byte) *http.Response {
	t.Helper()
	req, err := http.NewRequest(http.MethodPost, h.server.URL+"/api/uploads/template-asset", bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", contentType)
	if ticket != "" {
		req.Header.Set("X-Open-Meetup-Ticket", ticket)
	}
	resp, err := h.client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	return resp
}
