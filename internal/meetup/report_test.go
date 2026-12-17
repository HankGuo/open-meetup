package meetup

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
)

func TestCoCreateReportExportMarkdownAndSelfContainedHTML(t *testing.T) {
	h := newTestHarness(t, "", nil)

	hostSync := h.decodeSync(h.rpc("room:create", "host", nil, map[string]any{
		"userName": "HostLead",
		"title":    "成都 AI 共创夜",
		"password": "test-secret-123",
	}))
	hostIdent := &Identity{UserID: hostSync.UserID, SessionID: hostSync.SessionID}

	h.rpc("pages:update", "host", hostIdent, map[string]any{
		"pages": []map[string]any{
			{"id": "show1", "kind": "showcase", "theme": 3, "title": "共创成果展示", "submissionMode": "url", "rankingEnabled": true},
		},
	})
	h.rpc("control:start-live", "host", hostIdent, nil)

	// 3 participants join, submit works (including an XSS attempt to verify HTML escaping!), vote peer instruction, and run Field Lab
	pIdents := make([]*Identity, 3)
	descs := []string{
		"离线 Agent 排障助手 #agent",
		"局域网文档聚类工具 #agent <script>alert('xss')</script>",
		"工作坊一键复盘模板 #retro",
	}
	for i := 0; i < 3; i++ {
		name := []string{"张小明", "李华", "王芳"}[i]
		s := h.decodeSync(h.rpc("room:join", "p"+string(rune('1'+i)), nil, map[string]any{"userName": name}))
		pIdents[i] = &Identity{UserID: s.UserID, SessionID: s.SessionID}
		if res := h.rpc("work:submit", "p", pIdents[i], map[string]any{
			"pageId":      "show1",
			"url":         "https://example.com/work-" + string(rune('1'+i)),
			"description": descs[i],
		}); !res.Success {
			t.Fatalf("work:submit %d failed: %+v", i, res.Error)
		}
	}

	// Run Peer Instruction round to reveal
	h.rpc("peer:start", "host", hostIdent, map[string]any{
		"id": 1,
		"draft": map[string]any{
			"prompt":  "线下活动最关键的指标是什么？",
			"options": []string{"零云端依赖", "可带走的改进单"},
		},
	})
	for i, pid := range pIdents {
		h.rpc("peer:vote", "p", pid, map[string]any{"id": 1, "stage": "first", "option": i % 2})
	}
	h.rpc("peer:advance", "host", hostIdent, map[string]any{"id": 1, "stage": "first"})
	h.rpc("peer:advance", "host", hostIdent, map[string]any{"id": 1, "stage": "discuss"})
	for _, pid := range pIdents {
		h.rpc("peer:vote", "p", pid, map[string]any{"id": 1, "stage": "second", "option": 1})
	}
	h.rpc("peer:advance", "host", hostIdent, map[string]any{"id": 1, "stage": "second"})
	h.rpc("peer:stop", "host", hostIdent, map[string]any{"id": 1, "stage": "reveal"})

	// Run a quick Field Lab round
	h.rpc("lab:open", "host", hostIdent, map[string]any{"round": 1, "brief": "互测可用性", "target": 1})
	for i, pid := range pIdents {
		h.rpc("lab:enroll", "p", pid, map[string]any{
			"round": 1, "stage": "collect",
			"station": "A" + string(rune('1'+i)), "goal": "运行演示", "expected": "输出报告",
		})
	}
	h.rpc("lab:dispatch", "host", hostIdent, map[string]any{"round": 1, "stage": "collect"})
	for _, pid := range pIdents {
		vRes := h.rpc("lab:view", "p", pid, nil)
		var v LabView
		_ = json.Unmarshal(vRes.Data, &v)
		for _, w := range v.Work {
			h.rpc("lab:record", "p", pid, map[string]any{
				"round": 1, "stage": "trial", "job": w.ID, "verdict": "done", "observation": "顺畅通过",
			})
		}
	}
	h.rpc("lab:close", "host", hostIdent, map[string]any{"round": 1, "stage": "trial"})

	// 1. Unauthorized non-host must receive 403
	reqUnauth, _ := http.NewRequest(http.MethodGet, h.server.URL+"/api/rooms/"+hostSync.RoomCode+"/report.md", nil)
	reqUnauth.Header.Set("X-Open-Meetup-User-Id", pIdents[0].UserID)
	reqUnauth.Header.Set("X-Open-Meetup-Session-Id", pIdents[0].SessionID)
	respUnauth, _ := h.client.Do(reqUnauth)
	respUnauth.Body.Close()
	if respUnauth.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for participant report export, got %d", respUnauth.StatusCode)
	}

	// 2. Markdown report export
	reqMD, _ := http.NewRequest(http.MethodGet, h.server.URL+"/api/rooms/"+hostSync.RoomCode+"/report.md", nil)
	reqMD.Header.Set("X-Open-Meetup-User-Id", hostIdent.UserID)
	reqMD.Header.Set("X-Open-Meetup-Session-Id", hostIdent.SessionID)
	respMD, err := h.client.Do(reqMD)
	if err != nil {
		t.Fatalf("GET report.md error: %v", err)
	}
	defer respMD.Body.Close()
	if respMD.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 for report.md, got %d", respMD.StatusCode)
	}
	mdBytes, _ := io.ReadAll(respMD.Body)
	md := string(mdBytes)
	for _, want := range []string{
		"成都 AI 共创夜",
		hostSync.RoomCode,
		"张小明",
		"离线 Agent 排障助手",
		"现场验收工坊（Field Lab）改进台账",
		"同题再投（Peer Instruction）两轮对照",
		"线下活动最关键的指标是什么",
	} {
		if !strings.Contains(md, want) {
			t.Fatalf("Markdown report missing expected section/text %q", want)
		}
	}

	// 3. Self-contained single-file HTML report export (also verify 'current' alias works)
	reqHTML, _ := http.NewRequest(http.MethodGet, h.server.URL+"/api/rooms/current/report.html", nil)
	reqHTML.Header.Set("X-Open-Meetup-Ticket", hostSync.Ticket)
	respHTML, err := h.client.Do(reqHTML)
	if err != nil {
		t.Fatalf("GET report.html error: %v", err)
	}
	defer respHTML.Body.Close()
	if respHTML.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 for report.html, got %d", respHTML.StatusCode)
	}
	htmlBytes, _ := io.ReadAll(respHTML.Body)
	htmlDoc := string(htmlBytes)

	if !strings.HasPrefix(htmlDoc, "<!DOCTYPE html>") {
		t.Fatalf("expected valid HTML5 document")
	}
	// Assert zero external CDN/script/stylesheet references
	for _, forbidden := range []string{
		"<script",
		"fonts.googleapis.com",
		"cdn.jsdelivr.net",
		"unpkg.com",
		"cdnjs.cloudflare.com",
		"<link rel=\"stylesheet\" href=\"http",
	} {
		if strings.Contains(strings.ToLower(htmlDoc), strings.ToLower(forbidden)) {
			t.Fatalf("HTML report MUST be self-contained & XSS-safe; found forbidden substring %q", forbidden)
		}
	}
	// Verify XSS payload was HTML-escaped
	if !strings.Contains(htmlDoc, "&lt;script&gt;alert(&#39;xss&#39;)&lt;/script&gt;") {
		t.Fatalf("expected participant HTML/script input to be escaped in HTML report")
	}
}
