package meetup

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

type failingRoomStore struct {
	RoomStore
	failSave  atomic.Bool
	failClear atomic.Bool
	failLoad  atomic.Bool
}

func (s *failingRoomStore) LoadRoom() (*Room, error) {
	if s.failLoad.Load() {
		return nil, errors.New("injected load failure")
	}
	return s.RoomStore.LoadRoom()
}

func (s *failingRoomStore) SaveRoom(room *Room) error {
	if s.failSave.Load() {
		return errors.New("injected save failure")
	}
	return s.RoomStore.SaveRoom(room)
}

func (s *failingRoomStore) ClearAll() error {
	if s.failClear.Load() {
		return errors.New("injected clear failure")
	}
	return s.RoomStore.ClearAll()
}

func TestPersistenceFailureDoesNotAcknowledgeOrExposeUnsavedIdentity(t *testing.T) {
	h := newTestHarness(t, "", nil)
	store := &failingRoomStore{RoomStore: h.svc.Rooms.store}
	h.svc.Rooms.store = store

	store.failSave.Store(true)
	created := h.rpc("room:create", "unsaved-host", nil, map[string]any{
		"userName": "Host", "title": "Must not exist", "password": "test-secret-123",
	})
	assertPersistenceError(t, created)
	if room := h.svc.Rooms.SnapshotRoom(); room != nil {
		t.Fatalf("failed create left an active room: %+v", room)
	}
	if _, ok := h.svc.Rooms.clientToIdentity["unsaved-host"]; ok {
		t.Fatal("failed create exposed an unsaved host identity")
	}

	store.failSave.Store(false)
	host := h.decodeSync(h.rpc("room:create", "host", nil, map[string]any{
		"userName": "Host", "title": "Durable workshop", "password": "test-secret-123",
	}))
	store.failSave.Store(true)
	joined := h.rpc("room:join", "unsaved-participant", nil, map[string]any{"userName": "Bob"})
	assertPersistenceError(t, joined)

	current := h.svc.Rooms.SnapshotRoom()
	if current == nil || len(current.Participants) != 1 || current.Participants[host.UserID] == nil {
		t.Fatalf("failed join did not restore the previous room: %+v", current)
	}
	if _, ok := h.svc.Rooms.clientToIdentity["unsaved-participant"]; ok {
		t.Fatal("failed join exposed an unsaved participant identity")
	}
	persisted, err := store.LoadRoom()
	if err != nil {
		t.Fatal(err)
	}
	if len(persisted.Participants) != 1 || persisted.Title != "Durable workshop" {
		t.Fatalf("failed join altered durable state: %+v", persisted)
	}
}

func TestClearFailureKeepsRoomAndDoesNotBroadcastClosure(t *testing.T) {
	h := newTestHarness(t, "", nil)
	hostSSE := h.connectSSE("host-close", nil)
	defer hostSSE.Close()
	participantSSE := h.connectSSE("participant-close", nil)
	defer participantSSE.Close()
	host := h.decodeSync(h.rpc("room:create", "host-close", nil, map[string]any{
		"userName": "Host", "title": "Keep on failure", "password": "test-secret-123",
	}))
	h.decodeSync(h.rpc("room:join", "participant-close", nil, map[string]any{"userName": "Participant"}))
	if _, ok := hostSSE.WaitEvent("state:sync", time.Second); !ok {
		t.Fatal("host missed the successful join")
	}
	if _, ok := participantSSE.WaitEvent("state:sync", time.Second); !ok {
		t.Fatal("participant missed the successful join")
	}

	store := &failingRoomStore{RoomStore: h.svc.Rooms.store}
	h.svc.Rooms.store = store
	store.failClear.Store(true)
	identity := &Identity{UserID: host.UserID, SessionID: host.SessionID}
	assertPersistenceError(t, h.rpc("room:end", "host-close", identity, nil))
	if room := h.svc.Rooms.SnapshotRoom(); room == nil || room.ID != host.RoomID {
		t.Fatalf("failed clear discarded the active room: %+v", room)
	}
	if !h.svc.Broker.HasClient("participant-close") {
		t.Fatal("failed clear removed a live participant connection")
	}
	select {
	case event := <-hostSSE.events:
		t.Fatalf("failed clear broadcast %q", event.Event)
	case <-time.After(100 * time.Millisecond):
	}

	store.failClear.Store(false)
	if result := h.rpc("room:end", "host-close", identity, nil); !result.Success {
		t.Fatalf("retrying room:end failed: %+v", result.Error)
	}
	if _, ok := participantSSE.WaitEvent("room:closed", time.Second); !ok {
		t.Fatal("successful retry did not broadcast room closure")
	}
}

func assertPersistenceError(t *testing.T, result rpcEnvelope) {
	t.Helper()
	if result.Success || result.Error == nil || result.Error.Code != ErrStorageUnavailable {
		t.Fatalf("expected a visible persistence error, got %+v", result)
	}
}

func TestUploadRevertFailurePreservesFileAndOwnership(t *testing.T) {
	h := newTestHarness(t, "", nil)
	host := h.decodeSync(h.rpc("room:create", "host-revert", nil, map[string]any{
		"userName": "Host", "title": "Upload durability", "password": "test-secret-123",
	}))
	participant := h.decodeSync(h.rpc("room:join", "participant-revert", nil, map[string]any{"userName": "Participant"}))
	h.rpc("pages:update", "host-revert", identityFor(host), map[string]any{
		"pages": []map[string]any{{"id": "images", "kind": "showcase", "theme": 3, "title": "Images", "submissionMode": "image"}},
	})
	h.rpc("control:start-live", "host-revert", identityFor(host), nil)
	url := uploadPendingImage(t, h, participant.Ticket, "images")
	store := &failingRoomStore{RoomStore: h.svc.Rooms.store}
	h.svc.Rooms.store = store
	store.failSave.Store(true)
	assertPersistenceError(t, h.rpc("upload:revert", "participant-revert", identityFor(participant), map[string]any{"url": url}))
	assertUploadExists(t, h, url, true)
	if owner := h.svc.Rooms.SnapshotRoom().UploadOwners[url]; owner != participant.UserID {
		t.Fatalf("failed revert lost upload ownership: %q", owner)
	}

	store.failSave.Store(false)
	if result := h.rpc("upload:revert", "participant-revert", identityFor(participant), map[string]any{"url": url}); !result.Success {
		t.Fatalf("retrying upload:revert failed: %+v", result.Error)
	}
	assertUploadExists(t, h, url, false)
}

func TestSubmissionFailurePreservesReplacedAsset(t *testing.T) {
	h := newTestHarness(t, "", nil)
	host := h.decodeSync(h.rpc("room:create", "host-submit", nil, map[string]any{
		"userName": "Host", "title": "Replacement durability", "password": "test-secret-123",
	}))
	participant := h.decodeSync(h.rpc("room:join", "participant-submit", nil, map[string]any{"userName": "Participant"}))
	h.rpc("pages:update", "host-submit", identityFor(host), map[string]any{
		"pages": []map[string]any{{"id": "images", "kind": "showcase", "theme": 3, "title": "Images", "submissionMode": "image"}},
	})
	h.rpc("control:start-live", "host-submit", identityFor(host), nil)
	firstURL := uploadPendingImage(t, h, participant.Ticket, "images")
	payload := map[string]any{"pageId": "images", "url": firstURL, "description": "first version"}
	if result := h.rpc("work:submit", "participant-submit", identityFor(participant), payload); !result.Success {
		t.Fatalf("initial work submission failed: %+v", result.Error)
	}
	other := h.decodeSync(h.rpc("room:join", "participant-other", nil, map[string]any{"userName": "Other"}))
	stolen := h.rpc("work:submit", "participant-other", identityFor(other), payload)
	if stolen.Success || stolen.Error == nil || stolen.Error.Code != ErrNotAuthorized {
		t.Fatalf("another participant claimed an uploaded image: %+v", stolen)
	}
	secondURL := uploadPendingImage(t, h, participant.Ticket, "images")
	payload["url"] = secondURL
	payload["description"] = "second version"
	store := &failingRoomStore{RoomStore: h.svc.Rooms.store}
	h.svc.Rooms.store = store
	store.failSave.Store(true)
	assertPersistenceError(t, h.rpc("work:submit", "participant-submit", identityFor(participant), payload))
	assertUploadExists(t, h, firstURL, true)
	assertUploadExists(t, h, secondURL, true)
	room := h.svc.Rooms.SnapshotRoom()
	if work := room.Participants[participant.UserID].Works["images"]; work.URL != firstURL {
		t.Fatalf("failed replacement changed the committed work: %+v", work)
	}

	store.failSave.Store(false)
	if result := h.rpc("work:submit", "participant-submit", identityFor(participant), payload); !result.Success {
		t.Fatalf("retrying work:submit failed: %+v", result.Error)
	}
	assertUploadExists(t, h, firstURL, false)
	assertUploadExists(t, h, secondURL, true)
}

func TestRoomTotalSizeLimitRestoresPreviousContent(t *testing.T) {
	h := newTestHarness(t, "", nil)
	host := h.decodeSync(h.rpc("room:create", "host-size", nil, map[string]any{
		"userName": "Host", "title": "Room size budget", "password": "test-secret-123",
	}))
	pages := make([]map[string]any, 5)
	for index := range pages {
		pages[index] = map[string]any{"id": fmt.Sprintf("canvas-%d", index), "kind": "canvas", "theme": 1, "title": "Canvas"}
	}
	h.rpc("pages:update", "host-size", identityFor(host), map[string]any{"pages": pages})
	content := &PageContent{Type: "canvas", Content: strings.Repeat("x", 8_000_000)}
	var result RPCResult
	for index := range pages {
		pageID := fmt.Sprintf("canvas-%d", index)
		result = h.svc.Rooms.UpdatePageContent(*identityFor(host), pageID, content)
		if index < 4 && !result.Success {
			t.Fatalf("page %d should fit within the shared budget: %+v", index, result.Error)
		}
	}
	if result.Success || result.Error == nil || result.Error.Code != ErrBadRequest {
		t.Fatalf("oversized room state was not rejected explicitly: %+v", result)
	}
	room := h.svc.Rooms.SnapshotRoom()
	if _, exists := room.PageContents["canvas-4"]; exists {
		t.Fatal("oversized save replaced the previous in-memory state")
	}
	if room.PageContents["canvas-3"].Content == "" {
		t.Fatal("oversized save discarded previously committed pages")
	}
	persisted, err := h.svc.Rooms.store.LoadRoom()
	if err != nil {
		t.Fatal(err)
	}
	if _, exists := persisted.PageContents["canvas-4"]; exists {
		t.Fatal("oversized save changed the durable room")
	}
}

func TestCanvasFileReferencesPreventAssetCleanup(t *testing.T) {
	manager := &RoomManager{room: &Room{ID: "room-canvas", PageContents: map[string]PageContent{}}}
	scene, err := json.Marshal(map[string]any{
		"type":  "excalidraw",
		"files": map[string]any{"image-1": map[string]any{"dataURL": "/uploads/room-canvas/used.png"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	manager.room.PageContents["canvas"] = PageContent{Type: "canvas", Content: string(scene)}
	assets := manager.unreferencedUploadAssetsLocked([]string{
		"/uploads/room-canvas/used.png", "/uploads/room-canvas/unused.png", "/uploads/room-canvas/unused.png",
	})
	if len(assets) != 1 || assets[0].fileName != "unused.png" {
		t.Fatalf("canvas references were not protected: %+v", assets)
	}
}

func identityFor(sync RoomStateSync) *Identity {
	return &Identity{UserID: sync.UserID, SessionID: sync.SessionID}
}

func uploadPendingImage(t *testing.T, h *testHarness, ticket, pageID string) string {
	t.Helper()
	png := []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0}
	resp := uploadParticipantAsset(t, h, ticket, pageID, png)
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(resp.Body)
		t.Fatalf("upload failed with HTTP %d: %s", resp.StatusCode, body)
	}
	var uploaded struct {
		URL string `json:"url"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&uploaded); err != nil {
		t.Fatal(err)
	}
	return uploaded.URL
}

func assertUploadExists(t *testing.T, h *testHarness, url string, want bool) {
	t.Helper()
	roomID := h.svc.Rooms.ActiveRoomID()
	asset, err := h.svc.Assets.GetObject(roomID, strings.TrimPrefix(url, UploadURLPrefix+"/"+roomID+"/"))
	if err != nil || (asset != nil) != want {
		t.Fatalf("asset %q present=%v, want %v (err=%v)", url, asset != nil, want, err)
	}
}

func TestSaveAndLoadFailureUsesCommittedSnapshot(t *testing.T) {
	h := newTestHarness(t, "", nil)
	host := h.decodeSync(h.rpc("room:create", "host-snapshot", nil, map[string]any{
		"userName": "Host", "title": "Committed state", "password": "test-secret-123",
	}))
	store := &failingRoomStore{RoomStore: h.svc.Rooms.store}
	h.svc.Rooms.store = store
	store.failSave.Store(true)
	store.failLoad.Store(true)
	assertPersistenceError(t, h.rpc("room:join", "uncommitted", nil, map[string]any{"userName": "Uncommitted"}))
	room := h.svc.Rooms.SnapshotRoom()
	if room == nil || len(room.Participants) != 1 || room.Participants[host.UserID] == nil {
		t.Fatalf("failed save and load exposed uncommitted room state: %+v", room)
	}
	if _, exists := h.svc.Rooms.clientToIdentity["uncommitted"]; exists {
		t.Fatal("failed save and load exposed uncommitted identity")
	}
}

func TestHostLeaveClearFailureCanRetry(t *testing.T) {
	h := newTestHarness(t, "", nil)
	host := h.decodeSync(h.rpc("room:create", "host-leave-failure", nil, map[string]any{
		"userName": "Host", "title": "Retry host departure", "password": "test-secret-123",
	}))
	store := &failingRoomStore{RoomStore: h.svc.Rooms.store}
	h.svc.Rooms.store = store
	store.failClear.Store(true)
	result := h.rpc("room:leave", "host-leave-failure", identityFor(host), nil)
	assertPersistenceError(t, result)
	if !h.svc.Rooms.CheckTicket(host.Ticket) {
		t.Fatal("failed host departure discarded the host credential")
	}
	store.failClear.Store(false)
	if retry := h.rpc("room:leave", "host-leave-failure", identityFor(host), nil); !retry.Success {
		t.Fatalf("host leave retry failed: %+v", retry.Error)
	}
}

func TestFailedRealtimeBindingCompensatesOnlineSeat(t *testing.T) {
	h := newTestHarness(t, "", nil)
	h.decodeSync(h.rpc("room:create", "host-binding", nil, map[string]any{
		"userName": "Host", "title": "Realtime binding", "password": "test-secret-123",
	}))
	result := h.svc.Rooms.JoinRoom("Participant", "already-disconnected", nil)
	if !result.Success {
		t.Fatalf("room setup failed: %+v", result.Error)
	}
	sync := result.Data.(RoomStateSync)
	if h.svc.bindClientRoom("already-disconnected", sync.UserID) {
		t.Fatal("a missing realtime connection must not bind successfully")
	}
	participant := h.svc.Rooms.SnapshotRoom().Participants[sync.UserID]
	if participant == nil || participant.Online {
		t.Fatalf("failed binding left an online seat: %+v", participant)
	}
	persisted, err := h.svc.Rooms.store.LoadRoom()
	if err != nil {
		t.Fatal(err)
	}
	if persisted.Participants[sync.UserID].Online {
		t.Fatal("failed binding compensation was not persisted")
	}
}

func TestBrokerRemovalStillDisconnectsSeat(t *testing.T) {
	h := newTestHarness(t, "", nil)
	connection := h.connectSSE("overflow-seat", nil)
	host := h.decodeSync(h.rpc("room:create", "overflow-seat", nil, map[string]any{
		"userName": "Host", "title": "Backpressure cleanup", "password": "test-secret-123",
	}))
	h.svc.Broker.mu.RLock()
	client := h.svc.Broker.clients["overflow-seat"]
	h.svc.Broker.mu.RUnlock()
	h.svc.Broker.closeClient(client)
	connection.Close()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		participant := h.svc.Rooms.SnapshotRoom().Participants[host.UserID]
		if participant != nil && !participant.Online {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("broker removal did not transition the participant offline")
}
