package meetup

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func sampleSubmissionsRoom() *Room {
	return &Room{
		ID:    "room-agg-1",
		Code:  "AGG123",
		Title: "AI 工作坊共创",
		Pages: []MeetingPageDefinition{
			{ID: "p1", Kind: "showcase", Theme: 3, Title: "创意作品墙", SubmissionMode: "url"},
		},
		Participants: map[string]*RoomParticipant{
			"u1": {
				UserID: "u1", UserName: "Alice", Role: RoleParticipant,
				Works: map[string]ParticipantWorkSubmission{
					"p1": {URL: "https://example.com/1", Description: "基于本地 Agent 自动整理会议纪要与待办清单 #agent", UpdatedAt: 100},
				},
			},
			"u2": {
				UserID: "u2", UserName: "Bob", Role: RoleParticipant,
				Works: map[string]ParticipantWorkSubmission{
					"p1": {URL: "https://example.com/2", Description: "离线局域网 Agent 辅助代码审查工具 #agent", UpdatedAt: 200},
				},
			},
			"u3": {
				UserID: "u3", UserName: "Carol", Role: RoleParticipant,
				Works: map[string]ParticipantWorkSubmission{
					"p1": {URL: "https://example.com/3", Description: "用自动化脚本批量生成工作坊海报与卡片 #design", UpdatedAt: 300},
				},
			},
		},
	}
}

func TestCoCreateAggregatorOfflineFallbackDeterministic(t *testing.T) {
	agg := NewCoCreateAggregator(CoCreateConfig{}, 5*time.Second)
	room := sampleSubmissionsRoom()

	s1 := agg.Aggregate(context.Background(), room, nil)
	s2 := agg.Aggregate(context.Background(), room, nil)

	if s1.Mode != CoCreateModeOfflineFallback {
		t.Fatalf("expected offline_fallback mode, got %q", s1.Mode)
	}
	if s1.TotalSubmissions != 3 || len(s1.Clusters) == 0 || len(s1.Tags) == 0 {
		t.Fatalf("expected populated offline clustering, got %+v", s1)
	}
	if s1.Clusters[0].Title != s2.Clusters[0].Title || s1.Summary != s2.Summary {
		t.Fatalf("expected deterministic offline fallback output across runs")
	}
	if s1.Tags[0].Tag != "agent" || s1.Tags[0].Count != 2 {
		t.Fatalf("expected top tag 'agent' count=2, got %+v", s1.Tags)
	}
}

func TestCoCreateAggregatorMockOpenAIStreaming(t *testing.T) {
	mockLLM := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/chat/completions" {
			http.Error(w, "wrong path", http.StatusNotFound)
			return
		}
		if r.Header.Get("Authorization") != "Bearer sk-test-key" {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		flusher, _ := w.(http.Flusher)

		payload := `{"summary":"3 份作品覆盖本地 Agent 协作与设计自动化两大方向。","highlights":["Alice 的本地会议纪要 Agent","Bob 的局域网代码审查工具"],"tags":[{"tag":"agent","count":2},{"tag":"design","count":1}],"clusters":[{"title":"本地 Agent 效率工具","keywords":["agent","离线"],"summary":"聚焦局域网与离线场景的智能助手。","itemIndices":[0,1]},{"title":"创意与海报自动化","keywords":["design","海报"],"summary":"批量生成视觉素材。","itemIndices":[2]}]}`

		// Split JSON across multiple SSE delta chunks to prove streaming parser reassembles properly
		chunks := []string{payload[:60], payload[60:150], payload[150:]}
		for _, part := range chunks {
			deltaBytes, _ := json.Marshal(map[string]any{
				"choices": []map[string]any{
					{"delta": map[string]string{"content": part}},
				},
			})
			fmt.Fprintf(w, "data: %s\n\n", string(deltaBytes))
			if flusher != nil {
				flusher.Flush()
			}
		}
		fmt.Fprint(w, "data: [DONE]\n\n")
		if flusher != nil {
			flusher.Flush()
		}
	}))
	defer mockLLM.Close()

	agg := NewCoCreateAggregator(CoCreateConfig{
		BaseURL: mockLLM.URL,
		APIKey:  "sk-test-key",
		Model:   "mock-gpt-stream",
	}, 5*time.Second)

	receivedChunks := 0
	summary := agg.Aggregate(context.Background(), sampleSubmissionsRoom(), func(delta string) {
		if delta != "" {
			receivedChunks++
		}
	})

	if summary.Mode != CoCreateModeLLMStreaming {
		t.Fatalf("expected llm_streaming mode, got %q (reason=%q)", summary.Mode, summary.FallbackReason)
	}
	if summary.Model != "mock-gpt-stream" {
		t.Fatalf("expected model mock-gpt-stream, got %q", summary.Model)
	}
	if receivedChunks < 3 {
		t.Fatalf("expected >=3 streamed SSE chunks, got %d", receivedChunks)
	}
	if len(summary.Clusters) != 2 || summary.Clusters[0].Count != 2 || summary.Clusters[1].Count != 1 {
		t.Fatalf("unexpected streamed clusters: %+v", summary.Clusters)
	}
}

func TestCoCreateAggregatorSilentFallbackOnUpstreamFailure(t *testing.T) {
	// Upstream returns HTTP 503 — must silently fall back to offline_fallback with zero error!
	failingLLM := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "upstream overloaded", http.StatusServiceUnavailable)
	}))
	defer failingLLM.Close()

	agg := NewCoCreateAggregator(CoCreateConfig{
		BaseURL: failingLLM.URL,
		APIKey:  "sk-test-key",
		Model:   "gpt-4o-mini",
	}, 2*time.Second)

	summary := agg.Aggregate(context.Background(), sampleSubmissionsRoom(), nil)
	if summary.Mode != CoCreateModeOfflineFallback {
		t.Fatalf("expected silent offline_fallback on HTTP 503, got %q", summary.Mode)
	}
	if !strings.Contains(summary.FallbackReason, "http_503") {
		t.Fatalf("expected fallback reason mentioning http_503, got %q", summary.FallbackReason)
	}
	if summary.TotalSubmissions != 3 || len(summary.Clusters) == 0 {
		t.Fatalf("expected complete offline clusters on fallback, got %+v", summary)
	}
}

func TestCoCreateHTTPEndpointsAndRuntimeConfig(t *testing.T) {
	h := newTestHarness(t, "", nil)
	hostSync := h.decodeSync(h.rpc("room:create", "h1", nil, map[string]any{
		"userName": "Host",
		"title":    "HTTP Aggregator Test",
		"password": "test-secret-123",
	}))
	hostIdent := &Identity{UserID: hostSync.UserID, SessionID: hostSync.SessionID}
	h.rpc("pages:update", "h1", hostIdent, map[string]any{
		"pages": []map[string]any{
			{"id": "s1", "kind": "showcase", "theme": 3, "title": "展示页", "submissionMode": "url"},
		},
	})
	h.rpc("control:start-live", "h1", hostIdent, nil)

	p1 := h.decodeSync(h.rpc("room:join", "p1", nil, map[string]any{"userName": "Dev1"}))
	h.rpc("work:submit", "p1", &Identity{UserID: p1.UserID, SessionID: p1.SessionID}, map[string]any{
		"pageId": "s1", "url": "https://example.com/p1", "description": "Rust 本地推理加速 #rust",
	})

	// Update config to empty (offline mode) via host endpoint
	cfgBody, _ := json.Marshal(CoCreateConfig{BaseURL: "", APIKey: "", Model: "gpt-4o-mini"})
	reqCfg, _ := http.NewRequest(http.MethodPost, h.server.URL+"/api/cocreate/config", bytes.NewReader(cfgBody))
	reqCfg.Header.Set("Content-Type", "application/json")
	reqCfg.Header.Set("X-Open-Meetup-User-Id", hostIdent.UserID)
	reqCfg.Header.Set("X-Open-Meetup-Session-Id", hostIdent.SessionID)
	respCfg, err := h.client.Do(reqCfg)
	if err != nil {
		t.Fatalf("POST /api/cocreate/config error: %v", err)
	}
	respCfg.Body.Close()
	if respCfg.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 on config post, got %d", respCfg.StatusCode)
	}

	// Trigger aggregate via HTTP
	reqAgg, _ := http.NewRequest(http.MethodPost, h.server.URL+"/api/cocreate/aggregate", nil)
	reqAgg.Header.Set("X-Open-Meetup-User-Id", hostIdent.UserID)
	reqAgg.Header.Set("X-Open-Meetup-Session-Id", hostIdent.SessionID)
	respAgg, err := h.client.Do(reqAgg)
	if err != nil {
		t.Fatalf("POST /api/cocreate/aggregate error: %v", err)
	}
	defer respAgg.Body.Close()
	if respAgg.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 on aggregate, got %d", respAgg.StatusCode)
	}
	var sum CoCreateSummary
	if err := json.NewDecoder(respAgg.Body).Decode(&sum); err != nil {
		t.Fatalf("decode aggregate response: %v", err)
	}
	if sum.Mode != CoCreateModeOfflineFallback || sum.TotalSubmissions != 1 {
		t.Fatalf("unexpected HTTP aggregate result: %+v", sum)
	}

	// Now configure a live mock OpenAI SSE server via POST /api/cocreate/config and test ?stream=1 SSE output
	mockLLM := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		payload := `{"summary":"流式总结完成","highlights":["Rust 本地推理加速"],"tags":[{"tag":"rust","count":1}],"clusters":[{"title":"本地推理","keywords":["rust"],"summary":"高性能推理方案","itemIndices":[0]}]}`
		chunk, _ := json.Marshal(map[string]any{
			"choices": []map[string]any{{"delta": map[string]string{"content": payload}}},
		})
		fmt.Fprintf(w, "data: %s\n\ndata: [DONE]\n\n", string(chunk))
	}))
	defer mockLLM.Close()

	cfgLive, _ := json.Marshal(CoCreateConfig{BaseURL: mockLLM.URL, APIKey: "sk-live-mock", Model: "mock-stream-1"})
	reqCfg2, _ := http.NewRequest(http.MethodPost, h.server.URL+"/api/cocreate/config", bytes.NewReader(cfgLive))
	reqCfg2.Header.Set("Content-Type", "application/json")
	reqCfg2.Header.Set("X-Open-Meetup-User-Id", hostIdent.UserID)
	reqCfg2.Header.Set("X-Open-Meetup-Session-Id", hostIdent.SessionID)
	respCfg2, err := h.client.Do(reqCfg2)
	if err != nil {
		t.Fatalf("POST live config error: %v", err)
	}
	respCfg2.Body.Close()

	reqStream, _ := http.NewRequest(http.MethodPost, h.server.URL+"/api/cocreate/aggregate?stream=1", nil)
	reqStream.Header.Set("X-Open-Meetup-User-Id", hostIdent.UserID)
	reqStream.Header.Set("X-Open-Meetup-Session-Id", hostIdent.SessionID)
	respStream, err := h.client.Do(reqStream)
	if err != nil {
		t.Fatalf("POST /api/cocreate/aggregate?stream=1 error: %v", err)
	}
	defer respStream.Body.Close()
	if respStream.StatusCode != http.StatusOK || !strings.Contains(respStream.Header.Get("Content-Type"), "text/event-stream") {
		t.Fatalf("expected SSE 200 on stream=1, got status=%d ct=%q", respStream.StatusCode, respStream.Header.Get("Content-Type"))
	}
	buf := new(bytes.Buffer)
	_, _ = buf.ReadFrom(respStream.Body)
	streamText := buf.String()
	if !strings.Contains(streamText, "event: chunk") || !strings.Contains(streamText, "event: done") || !strings.Contains(streamText, `"llm_streaming"`) {
		t.Fatalf("unexpected SSE stream body: %s", streamText)
	}
}
