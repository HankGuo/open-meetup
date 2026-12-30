package meetup

import (
	"testing"
	"time"
)

func TestRealtimeBrokerTargetedDeliveryAndLifecycle(t *testing.T) {
	broker := NewRealtimeBroker()
	first, unregisterFirst := broker.Register("first")
	second, unregisterSecond := broker.Register("second")
	defer unregisterFirst()
	defer unregisterSecond()

	broker.JoinRoom("first", "user-1")
	broker.JoinRoom("second", "user-2")
	if got := broker.ActiveClientCount(); got != 2 {
		t.Fatalf("active clients = %d, want 2", got)
	}
	broker.SendToClient("first", "private", map[string]string{"value": "only-first"})
	assertSSEEvent(t, first, "private")
	broker.SendToClient("missing", "ignored", map[string]bool{})
	broker.SendToClient("second", "invalid-json", make(chan int))

	broker.KickClient("second")
	assertSSEEvent(t, second, "room:kicked")
	broker.BroadcastRoom("state:sync", map[string]string{"phase": "live"})
	assertSSEEvent(t, first, "state:sync")

	broker.LeaveRoom("first")
	broker.BroadcastRoom("after-leave", map[string]bool{})
	broker.JoinRoom("first", "user-1")
	broker.ClearRoom()
	broker.CloseAll()
	if got := broker.ActiveClientCount(); got != 0 {
		t.Fatalf("active clients after CloseAll = %d, want 0", got)
	}
}

func TestRealtimeRegisterReplacementAndBackpressure(t *testing.T) {
	broker := NewRealtimeBroker()
	old, _ := broker.Register("same-client")
	broker.JoinRoom("same-client", "user-1")
	_, unregister := broker.Register("same-client")
	defer unregister()
	if _, ok := <-old; ok {
		t.Fatal("replaced client channel must be closed")
	}
	if got := broker.clients["same-client"].userID; got != "user-1" {
		t.Fatalf("replacement lost room identity: %q", got)
	}

	stalled := &sseClient{ch: make(chan SSEMessage)}
	if stalled.send(SSEMessage{Event: "backpressure"}) {
		t.Fatal("a stalled unbuffered client must report backpressure")
	}
	stalled.close()
	stalled.close()
	if stalled.send(SSEMessage{Event: "closed"}) {
		t.Fatal("a closed client must not accept events")
	}

	_, unregisterOverflow := broker.Register("overflow")
	defer unregisterOverflow()
	broker.JoinRoom("overflow", "user-overflow")
	overflow := make(chan SSEMessage)
	broker.clients["overflow"].ch = overflow
	broker.BroadcastRoom("room:closed", map[string]string{"reason": "HOST_ENDED"})
	if _, ok := <-overflow; ok {
		t.Fatal("overflowed client stream must close so the client reconnects")
	}
	if broker.HasClient("overflow") {
		t.Fatal("overflowed client must be unregistered")
	}
}

func TestReplacedSSEConnectionDoesNotDisconnectCurrentSeat(t *testing.T) {
	h := newTestHarness(t, "", nil)
	oldConnection := h.connectSSE("shared-client", nil)
	hostSync := h.decodeSync(h.rpc("room:create", "shared-client", nil, map[string]any{
		"userName": "Host", "title": "SSE replacement", "password": "test-secret-123",
	}))
	newConnection := h.connectSSE("shared-client", nil)
	oldConnection.Close()
	participant := h.svc.Rooms.SnapshotRoom().Participants[hostSync.UserID]
	if participant == nil || !participant.Online {
		t.Fatal("stale SSE cleanup marked the replacement connection offline")
	}
	newConnection.Close()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		participant = h.svc.Rooms.SnapshotRoom().Participants[hostSync.UserID]
		if participant != nil && !participant.Online {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("current SSE cleanup did not mark the seat offline")
}

func TestMemoryRoomStoreReturnsIndependentSnapshots(t *testing.T) {
	store := NewMemoryRoomStore()
	if got, err := store.LoadRoom(); err != nil || got != nil {
		t.Fatalf("empty store returned room=%+v err=%v", got, err)
	}
	room := &Room{
		ID:           "room-1",
		Participants: map[string]*RoomParticipant{"user-1": {UserID: "user-1", Works: map[string]ParticipantWorkSubmission{}}},
		PageContents: map[string]PageContent{"page-1": {Type: "markdown", Content: "original"}},
	}
	if err := store.SaveRoom(room); err != nil {
		t.Fatal(err)
	}
	room.Title = "changed outside"
	room.PageContents["page-1"] = PageContent{Type: "markdown", Content: "changed outside"}
	loaded, err := store.LoadRoom()
	if err != nil {
		t.Fatal(err)
	}
	if loaded == nil || loaded.Title != "" || loaded.PageContents["page-1"].Content != "original" {
		t.Fatalf("store did not isolate saved snapshot: %+v", loaded)
	}
	loaded.Title = "changed loaded"
	reloaded, err := store.LoadRoom()
	if err != nil || reloaded.Title != "" {
		t.Fatalf("store returned a mutable shared snapshot: room=%+v err=%v", reloaded, err)
	}
	if err := store.ClearAll(); err != nil {
		t.Fatal(err)
	}
	cleared, err := store.LoadRoom()
	if err != nil || cleared != nil {
		t.Fatalf("ClearAll must remove the saved room: room=%+v err=%v", cleared, err)
	}
}

func assertSSEEvent(t *testing.T, ch <-chan SSEMessage, event string) {
	t.Helper()
	select {
	case msg, ok := <-ch:
		if !ok || msg.Event != event {
			t.Fatalf("got event %q (open=%v), want %q", msg.Event, ok, event)
		}
	case <-time.After(time.Second):
		t.Fatalf("timed out waiting for %q", event)
	}
}
