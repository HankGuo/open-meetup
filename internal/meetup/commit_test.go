package meetup

import (
	"encoding/json"
	"errors"
	"net/http"
	"testing"
)

var errInjectedStorage = errors.New("test storage fault")

type faultRoomStore struct {
	RoomStore
	rejectSave  bool
	rejectClose bool
}

func (s *faultRoomStore) SaveRoom(room *Room) error {
	if s.rejectSave {
		return errInjectedStorage
	}
	return s.RoomStore.SaveRoom(room)
}
func (s *faultRoomStore) ClearAll() error {
	if s.rejectClose {
		return errInjectedStorage
	}
	return s.RoomStore.ClearAll()
}

func TestCommitRejectedCreateDoesNotPublish(t *testing.T) {
	cfg := DefaultConfigFromEnv()
	store := &faultRoomStore{RoomStore: NewMemoryRoomStore(), rejectSave: true}
	rm, err := NewRoomManager(cfg, store, nil)
	if err != nil {
		t.Fatal(err)
	}
	res := rm.CreateRoom("Host", "Test Lab", cfg.HostPassword, "h", nil)
	if res.Success || res.Error.Code != ErrStorageUnavailable || !rm.StorageDegraded() {
		t.Fatalf("failed create was not identified: %+v", res)
	}
	if rm.SnapshotRoom() != nil || len(rm.clientToIdentity) != 0 {
		t.Fatal("failed create was published")
	}
	store.rejectSave = false
	if res = rm.CreateRoom("Host", "Test Lab", cfg.HostPassword, "h", nil); !res.Success || rm.StorageDegraded() {
		t.Fatalf("retry did not recover: %+v", res)
	}
}

func TestCommitRoomSQLiteHTTPFailureRecovery(t *testing.T) {
	dir := t.TempDir()
	h1 := newTestHarness(t, dir, nil)
	rm := h1.svc.Rooms
	faults := &faultRoomStore{RoomStore: rm.store}
	rm.mu.Lock()
	rm.store = faults
	rm.mu.Unlock()
	setFaults := func(save, close bool) {
		rm.mu.Lock()
		defer rm.mu.Unlock()
		faults.rejectSave = save
		faults.rejectClose = close
	}
	act := func(action, client string, id *Identity, payload map[string]any) {
		t.Helper()
		if res := h1.rpc(action, client, id, payload); !res.Success {
			t.Fatalf("%s: %+v", action, res.Error)
		}
	}
	rejected := func(action, client string, id *Identity, payload map[string]any) {
		t.Helper()
		res := h1.rpc(action, client, id, payload)
		if res.Success || res.Error == nil || res.Error.Code != ErrStorageUnavailable {
			t.Fatalf("%s got %+v, want unavailable", action, res)
		}
	}
	hostSync := h1.decodeSync(h1.rpc("room:create", "host", nil, map[string]any{"userName": "Host", "title": "Durability Lab", "password": h1.cfg.HostPassword}))
	host := &Identity{UserID: hostSync.UserID, SessionID: hostSync.SessionID}
	act("pages:update", "host", host, map[string]any{"pages": []any{map[string]any{"id": "evidence", "kind": "showcase", "theme": 3, "title": "Evidence", "submissionMode": "image"}}})
	act("control:start-live", "host", host, nil)
	studentSync := h1.decodeSync(h1.rpc("room:join", "student", nil, map[string]any{"userName": "Builder"}))
	student := &Identity{UserID: studentSync.UserID, SessionID: studentSync.SessionID}
	roomID := rm.ActiveRoomID()
	first, second := "old.png", "new.png"
	rm.mu.Lock()
	if rm.room.UploadOwners == nil {
		rm.room.UploadOwners = make(map[string]string)
	}
	for _, file := range []string{first, second} {
		if err := h1.svc.Assets.PutObject(roomID, file, []byte(file)); err != nil {
			rm.mu.Unlock()
			t.Fatal(err)
		}
		rm.room.UploadOwners["/uploads/"+roomID+"/"+file] = student.UserID
	}
	rm.mu.Unlock()
	submit := func(file string) map[string]any {
		return map[string]any{"pageId": "evidence", "url": "/uploads/" + roomID + "/" + file, "description": file}
	}
	if res := h1.rpc("work:submit", "student", student, submit("not-uploaded.png")); res.Success || res.Error == nil || res.Error.Code != ErrBadRequest {
		t.Fatalf("missing image was accepted: %+v", res)
	}
	act("work:submit", "student", student, submit(first))
	setFaults(true, false)
	rejected("work:submit", "student", student, submit(second))
	rejected("lab:open", "host", host, map[string]any{"brief": "Try task without help", "round": 1, "target": 1})
	healthResp, err := h1.client.Get(h1.server.URL + "/health")
	if err != nil {
		t.Fatal(err)
	}
	var health struct {
		StorageDegraded bool `json:"storageDegraded"`
	}
	decodeErr := json.NewDecoder(healthResp.Body).Decode(&health)
	healthResp.Body.Close()
	if decodeErr != nil || healthResp.StatusCode != http.StatusOK || !health.StorageDegraded {
		t.Fatalf("storage degradation status not shown: %+v %v", health, decodeErr)
	}
	snapshot := rm.SnapshotRoom()
	if snapshot.Lab != nil || snapshot.Participants[student.UserID].Works["evidence"].Description != first || snapshot.Outcomes.ImageSubmissions != 1 {
		t.Fatalf("rejected mutations were published: lab=%v outcomes=%+v", snapshot.Lab, snapshot.Outcomes)
	}
	if asset, err := h1.svc.Assets.GetObject(roomID, first); err != nil || asset == nil {
		t.Fatal("previous asset was removed before SQLite commit")
	}
	setFaults(false, true)
	rejected("room:end", "host", host, nil)
	if rm.ActiveRoomID() != roomID {
		t.Fatal("failed close hid room")
	}
	h1.Close()
	h2 := newTestHarness(t, dir, nil)
	restored := h2.svc.Rooms.SnapshotRoom()
	if restored == nil || restored.Lab != nil || restored.Participants[student.UserID].Works["evidence"].Description != first {
		t.Fatal("SQLite restored an unacknowledged mutation")
	}
	if asset, err := h2.svc.Assets.GetObject(roomID, first); err != nil || asset == nil {
		t.Fatal("committed image did not survive restart")
	}
	res := h2.rpc("work:submit", "student2", student, submit(second))
	if !res.Success {
		t.Fatalf("replacement retry failed: %+v", res.Error)
	}
	if asset, err := h2.svc.Assets.GetObject(roomID, first); err != nil || asset != nil {
		t.Fatal("old unreferenced image was not removed after replacement commit")
	}
	if res := h2.rpc("room:end", "host2", host, nil); !res.Success {
		t.Fatalf("successful close failed: %+v", res.Error)
	}
	h2.Close()
	h3 := newTestHarness(t, dir, nil)
	if h3.svc.Rooms.SnapshotRoom() != nil {
		t.Fatal("acknowledged closure revived after restart")
	}
}
