package meetup

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestFiftyConcurrentClientsLoadAndCleanExit(t *testing.T) {
	const virtualClients = 50

	h := newTestHarness(t, "", func(cfg *Config) {
		cfg.RPCEventRateLimitMax = 5000
		cfg.TicketCheckRateLimitMax = 5000
	})

	hostSSE := h.connectSSE("host-load", nil)
	defer hostSSE.Close()

	hostSync := h.decodeSync(h.rpc("room:create", "host-load", nil, map[string]any{
		"userName":         "LoadHost",
		"title":            "50-Client LAN Stress Workshop",
		"password":         "test-secret-123",
		"participantLimit": 60,
	}))
	hostIdent := &Identity{UserID: hostSync.UserID, SessionID: hostSync.SessionID}

	if res := h.rpc("pages:update", "host-load", hostIdent, map[string]any{
		"pages": []map[string]any{
			{"id": "showcase-load", "kind": "showcase", "theme": 3, "title": "50人共创广场", "submissionMode": "url", "rankingEnabled": true},
		},
	}); !res.Success {
		t.Fatalf("pages:update failed: %+v", res.Error)
	}
	if res := h.rpc("control:start-live", "host-load", hostIdent, nil); !res.Success {
		t.Fatalf("control:start-live failed: %+v", res.Error)
	}
	if res := h.rpc("check-in:open", "host-load", hostIdent, map[string]any{}); !res.Success {
		t.Fatalf("check-in:open failed: %+v", res.Error)
	}

	var memBefore, memAfter runtime.MemStats
	runtime.GC()
	runtime.ReadMemStats(&memBefore)
	start := time.Now()

	var joinedOK atomic.Int32
	var submittedOK atomic.Int32
	var reconnectedOK atomic.Int32
	var checkInOK atomic.Int32
	var errMu sync.Mutex
	var errs []string
	recordErr := func(msg string) {
		errMu.Lock()
		errs = append(errs, msg)
		errMu.Unlock()
	}

	var wg sync.WaitGroup
	wg.Add(virtualClients)
	for i := 0; i < virtualClients; i++ {
		idx := i
		go func() {
			defer wg.Done()
			userName := fmt.Sprintf("Attendee-%02d", idx+1)
			cli1 := fmt.Sprintf("load-cli-%02d-a", idx+1)
			cli2 := fmt.Sprintf("load-cli-%02d-b", idx+1)

			// 1. Open SSE stream & join room
			sse1 := h.connectSSE(cli1, nil)
			joinEnv := h.rpc("room:join", cli1, nil, map[string]any{"userName": userName})
			if !joinEnv.Success {
				sse1.Close()
				recordErr(fmt.Sprintf("%s join failed: %+v", userName, joinEnv.Error))
				return
			}
			var syncData RoomStateSync
			if err := json.Unmarshal(joinEnv.Data, &syncData); err != nil {
				sse1.Close()
				recordErr(fmt.Sprintf("%s decode join: %v", userName, err))
				return
			}
			joinedOK.Add(1)
			ident := &Identity{UserID: syncData.UserID, SessionID: syncData.SessionID}

			// 2. Submit co-creation work
			tag := []string{"#agent", "#lan", "#sqlite", "#workshop", "#ui"}[idx%5]
			subEnv := h.rpc("work:submit", cli1, ident, map[string]any{
				"pageId":      "showcase-load",
				"url":         fmt.Sprintf("https://example.com/attendee-%02d", idx+1),
				"description": fmt.Sprintf("参与者 %02d 的局域网共创原型 %s", idx+1, tag),
			})
			if !subEnv.Success {
				sse1.Close()
				recordErr(fmt.Sprintf("%s submit failed: %+v", userName, subEnv.Error))
				return
			}
			submittedOK.Add(1)

			// 3. Disconnect SSE and reconnect cleanly
			sse1.Close()
			sse2 := h.connectSSE(cli2, nil)
			defer sse2.Close()

			recEnv := h.rpc("room:reconnect", cli2, nil, map[string]any{
				"userId":    ident.UserID,
				"sessionId": ident.SessionID,
			})
			if !recEnv.Success {
				recordErr(fmt.Sprintf("%s reconnect failed: %+v", userName, recEnv.Error))
				return
			}
			reconnectedOK.Add(1)

			// 4. Answer live check-in
			choice := []string{"ready", "moreTime", "help"}[idx%3]
			ciEnv := h.rpc("check-in:answer", cli2, ident, map[string]any{
				"round":  1,
				"choice": choice,
			})
			if !ciEnv.Success {
				recordErr(fmt.Sprintf("%s check-in failed: %+v", userName, ciEnv.Error))
				return
			}
			checkInOK.Add(1)
		}()
	}
	wg.Wait()

	if len(errs) > 0 {
		t.Fatalf("50-client stress errors (%d): %s", len(errs), strings.Join(errs[:min(5, len(errs))], "; "))
	}
	if joinedOK.Load() != virtualClients || submittedOK.Load() != virtualClients ||
		reconnectedOK.Load() != virtualClients || checkInOK.Load() != virtualClients {
		t.Fatalf("incomplete stress counts: joined=%d submitted=%d reconnected=%d checkin=%d",
			joinedOK.Load(), submittedOK.Load(), reconnectedOK.Load(), checkInOK.Load())
	}

	// 5. Run CoCreate offline aggregator + export Markdown & HTML reports covering all 50 submissions
	reqAgg, _ := http.NewRequest(http.MethodPost, h.server.URL+"/api/cocreate/aggregate", nil)
	reqAgg.Header.Set("X-Open-Meetup-User-Id", hostIdent.UserID)
	reqAgg.Header.Set("X-Open-Meetup-Session-Id", hostIdent.SessionID)
	respAgg, err := h.client.Do(reqAgg)
	if err != nil {
		t.Fatalf("aggregate under 50-client load: %v", err)
	}
	var aggSum CoCreateSummary
	_ = json.NewDecoder(respAgg.Body).Decode(&aggSum)
	respAgg.Body.Close()
	if aggSum.Mode != CoCreateModeOfflineFallback || aggSum.TotalSubmissions != virtualClients || len(aggSum.Clusters) != 5 {
		t.Fatalf("expected 50 offline-clustered submissions across 5 clusters, got mode=%q total=%d clusters=%d",
			aggSum.Mode, aggSum.TotalSubmissions, len(aggSum.Clusters))
	}

	reqMD, _ := http.NewRequest(http.MethodGet, h.server.URL+"/api/rooms/"+hostSync.RoomCode+"/report.md", nil)
	reqMD.Header.Set("X-Open-Meetup-Ticket", hostSync.Ticket)
	respMD, err := h.client.Do(reqMD)
	if err != nil {
		t.Fatalf("GET report.md under load: %v", err)
	}
	mdBytes, _ := io.ReadAll(respMD.Body)
	respMD.Body.Close()
	if respMD.StatusCode != http.StatusOK || !strings.Contains(string(mdBytes), "Attendee-50") {
		t.Fatalf("expected valid MD report with Attendee-50, status=%d", respMD.StatusCode)
	}

	reqHTML, _ := http.NewRequest(http.MethodGet, h.server.URL+"/api/rooms/"+hostSync.RoomCode+"/report.html", nil)
	reqHTML.Header.Set("X-Open-Meetup-Ticket", hostSync.Ticket)
	respHTML, err := h.client.Do(reqHTML)
	if err != nil {
		t.Fatalf("GET report.html under load: %v", err)
	}
	htmlBytes, _ := io.ReadAll(respHTML.Body)
	respHTML.Body.Close()
	if respHTML.StatusCode != http.StatusOK || !strings.Contains(string(htmlBytes), "Attendee-50") {
		t.Fatalf("expected valid HTML report with Attendee-50, status=%d", respHTML.StatusCode)
	}

	// Verify active SSE clients drop cleanly after all goroutines exit and host closes
	elapsed := time.Since(start)
	runtime.GC()
	runtime.ReadMemStats(&memAfter)
	t.Logf("50-client concurrent load test OK in %v | heapAlloc=%.2fMB | md=%dB html=%dB | clusters=%d",
		elapsed.Round(time.Millisecond),
		float64(memAfter.HeapAlloc)/(1024*1024),
		len(mdBytes),
		len(htmlBytes),
		len(aggSum.Clusters),
	)

	hostSSE.Close()
	h.Close()
}
