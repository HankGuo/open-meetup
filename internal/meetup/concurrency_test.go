package meetup

import (
	"io"
	"net/http"
	"testing"
	"time"
)

func TestUploadAndRoomClosureLockOrdering(t *testing.T) {
	for _, action := range []string{"room:end", "room:leave", "timeout"} {
		t.Run(action, func(t *testing.T) {
			for attempt := 0; attempt < 8; attempt++ {
				h := newTestHarness(t, "", nil)
				host := h.decodeSync(h.rpc("room:create", "host-concurrent", nil, map[string]any{
					"userName": "Host", "title": "Concurrent close", "password": "test-secret-123",
				}))
				participant := h.decodeSync(h.rpc("room:join", "participant-concurrent", nil, map[string]any{"userName": "Participant"}))
				h.rpc("pages:update", "host-concurrent", identityFor(host), map[string]any{
					"pages": []map[string]any{{"id": "images", "kind": "showcase", "theme": 3, "title": "Images", "submissionMode": "image"}},
				})
				h.rpc("control:start-live", "host-concurrent", identityFor(host), nil)
				if action == "timeout" {
					h.svc.Rooms.mu.Lock()
					for _, member := range h.svc.Rooms.room.Participants {
						member.Online = false
						member.LastSeenAt = time.Now().Add(-time.Hour).UnixMilli()
					}
					h.svc.Rooms.mu.Unlock()
				}

				start := make(chan struct{})
				uploadDone := make(chan *http.Response, 1)
				go func() {
					<-start
					uploadDone <- uploadParticipantAsset(t, h, participant.Ticket, "images", []byte{
						0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0,
					})
				}()
				close(start)
				switch action {
				case "timeout":
					cleanup := h.svc.Rooms.CleanupExpired(time.Now())
					if len(cleanup.Errors) != 0 || len(cleanup.ClosedRooms) != 1 {
						t.Fatalf("timeout close failed: %+v", cleanup)
					}
				default:
					if result := h.rpc(action, "host-concurrent", identityFor(host), nil); !result.Success {
						t.Fatalf("concurrent %s failed: %+v", action, result.Error)
					}
				}
				select {
				case response := <-uploadDone:
					_, _ = io.Copy(io.Discard, response.Body)
					response.Body.Close()
					if response.StatusCode >= http.StatusInternalServerError {
						t.Fatalf("upload returned HTTP %d during room close", response.StatusCode)
					}
				case <-time.After(10 * time.Second):
					t.Fatal("upload and room close deadlocked")
				}
				h.Close()
			}
		})
	}
}
