package meetup

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/pocketbase/dbx"
	"github.com/pocketbase/pocketbase/core"
)

func TestPageContentSkipsUnchangedWritesAndRecovers(t *testing.T) {
	dataDir := t.TempDir()
	h := newTestHarness(t, dataDir, nil)
	host := h.decodeSync(h.rpc("room:create", "store-host", nil, map[string]any{
		"userName": "Host", "title": "Page storage", "password": "test-secret-123",
	}))
	h.rpc("pages:update", "store-host", identityFor(host), map[string]any{
		"pages": []map[string]any{{"id": "canvas", "kind": "canvas", "theme": 1, "title": "Canvas"}},
	})
	h.rpc("page:update", "store-host", identityFor(host), map[string]any{
		"pageId": "canvas", "content": map[string]any{"type": "canvas", "content": `{"elements":[{"id":"old"}]}`},
	})
	updates := 0
	h.app.OnRecordAfterUpdateSuccess(MeetupPageContentsCollectionName).BindFunc(func(event *core.RecordEvent) error {
		updates++
		return event.Next()
	})
	h.decodeSync(h.rpc("room:join", "store-participant", nil, map[string]any{"userName": "Participant"}))
	if updates != 0 {
		t.Fatalf("joining rewrote unchanged page content %d times", updates)
	}
	h.rpc("page:update", "store-host", identityFor(host), map[string]any{
		"pageId": "canvas", "content": map[string]any{"type": "canvas", "content": `{"elements":[]}`},
	})
	if updates != 1 {
		t.Fatalf("changed content should be written once, got %d", updates)
	}
	h.rpc("page:update", "store-host", identityFor(host), map[string]any{
		"pageId": "canvas", "content": map[string]any{"type": "canvas", "content": `{"elements":[]}`},
	})
	if updates != 1 {
		t.Fatalf("identical content was rewritten %d times", updates)
	}
	h.Close()

	recovered := newTestHarness(t, dataDir, nil)
	content := recovered.svc.Rooms.SnapshotRoom().PageContents["canvas"].Content
	if content != `{"elements":[]}` {
		t.Fatalf("recovered page content = %q", content)
	}
}

func TestLegacySingleSnapshotMigratesPageContents(t *testing.T) {
	dataDir := t.TempDir()
	h := newTestHarness(t, dataDir, nil)
	now := time.Now().UnixMilli()
	legacy := &Room{
		ID: "legacy-room", Code: "LEGACY", Title: "Legacy snapshot", HostID: "legacy-host",
		Status: StatusActive, Phase: PhaseSetup, UpdatedAt: now,
		Participants: map[string]*RoomParticipant{
			"legacy-host": {UserID: "legacy-host", Role: RoleHost, Online: true, SessionID: "legacy-session", LastSeenAt: now},
		},
		PageContents: map[string]PageContent{"brief": {Type: "markdown", Content: "Recovered from the old snapshot"}},
	}
	raw, err := json.Marshal(legacy)
	if err != nil {
		t.Fatal(err)
	}
	collection, err := h.app.FindCollectionByNameOrId(MeetupRoomsCollectionName)
	if err != nil {
		t.Fatal(err)
	}
	record := core.NewRecord(collection)
	record.Set("slot", activeRoomSlotKey)
	record.Set("room_id", legacy.ID)
	record.Set("state_json", string(raw))
	if err := h.app.Save(record); err != nil {
		t.Fatal(err)
	}
	h.Close()

	recovered := newTestHarness(t, dataDir, nil)
	records, err := recovered.app.FindRecordsByFilter(MeetupPageContentsCollectionName, "room_id = {:roomID}", "", 0, 0, dbx.Params{"roomID": legacy.ID})
	if err != nil {
		t.Fatal(err)
	}
	if len(records) != 1 {
		t.Fatalf("legacy content was not migrated: %d records", len(records))
	}
	stored, err := recovered.svc.Rooms.store.LoadRoom()
	if err != nil {
		t.Fatal(err)
	}
	if stored.PageContents["brief"].Content != "Recovered from the old snapshot" {
		t.Fatalf("migrated content = %+v", stored.PageContents["brief"])
	}
}
