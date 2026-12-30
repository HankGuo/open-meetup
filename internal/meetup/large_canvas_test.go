//go:build !race

package meetup

import (
	"fmt"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestLargeCanvasFiftyBallotsLatency(t *testing.T) {
	h := newTestHarness(t, "", nil)
	host := h.decodeSync(h.rpc("room:create", "large-canvas-host", nil, map[string]any{
		"userName": "Host", "title": "Large canvas latency", "password": "test-secret-123", "participantLimit": 60,
	}))
	identity := identityFor(host)
	h.rpc("pages:update", "large-canvas-host", identity, map[string]any{
		"pages": []map[string]any{{"id": "canvas", "kind": "canvas", "theme": 1, "title": "Canvas"}},
	})
	content := &PageContent{Type: "canvas", Content: strings.Repeat("x", 8_000_000)}
	if result := h.svc.Rooms.UpdatePageContent(*identity, "canvas", content); !result.Success {
		t.Fatalf("large canvas setup failed: %+v", result.Error)
	}
	h.rpc("control:start-live", "large-canvas-host", identity, nil)
	if result := h.rpc("peer:start", "large-canvas-host", identity, map[string]any{
		"id": 1, "draft": map[string]any{"prompt": "Which repair is verified?", "options": []string{"A", "B"}},
	}); !result.Success {
		t.Fatalf("peer:start failed: %+v", result.Error)
	}

	t.Log("large canvas persisted; starting participant joins")
	joinStarted := time.Now()
	const participants = 50
	identities := make([]*Identity, participants)
	for index := range identities {
		if index%10 == 0 {
			t.Logf("joining participant %d", index)
		}
		joined := h.decodeSync(h.rpc("room:join", fmt.Sprintf("large-canvas-%02d", index), nil, map[string]any{
			"userName": fmt.Sprintf("Participant %02d", index),
		}))
		identities[index] = identityFor(joined)
	}
	latencies := make([]time.Duration, participants)
	errors := make(chan error, participants)
	start := make(chan struct{})
	var group sync.WaitGroup
	for index, participant := range identities {
		group.Add(1)
		go func(index int, participant *Identity) {
			defer group.Done()
			<-start
			began := time.Now()
			result := h.rpc("peer:vote", fmt.Sprintf("large-canvas-%02d", index), participant, map[string]any{
				"id": 1, "stage": "first", "option": 0,
			})
			latencies[index] = time.Since(began)
			if !result.Success {
				errors <- fmt.Errorf("participant %d: %+v", index, result.Error)
			}
		}(index, participant)
	}
	close(start)
	group.Wait()
	close(errors)
	for err := range errors {
		t.Error(err)
	}
	if t.Failed() {
		return
	}
	sort.Slice(latencies, func(i, j int) bool { return latencies[i] < latencies[j] })
	p95 := latencies[(participants*95+99)/100-1]
	t.Logf("8,000,000-byte canvas: 50 joins=%v; concurrent ballots p50=%v p95=%v max=%v", time.Since(joinStarted), latencies[participants/2], p95, latencies[participants-1])
	if p95 > 2*time.Second {
		t.Fatalf("large-canvas ballot p95 exceeded 2s: %v", p95)
	}
}
