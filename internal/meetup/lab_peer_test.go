package meetup

import (
	"encoding/json"
	"testing"
)

func TestFieldLabDistributionRescueAndRetestRecovery(t *testing.T) {
	dataDir := t.TempDir()
	h := newTestHarness(t, dataDir, nil)

	hostSync := h.decodeSync(h.rpc("room:create", "host-1", nil, map[string]any{
		"userName": "Facilitator",
		"title":    "Field Lab Workshop",
		"password": "test-secret-123",
	}))
	hostIdent := &Identity{UserID: hostSync.UserID, SessionID: hostSync.SessionID}

	h.rpc("pages:update", "host-1", hostIdent, map[string]any{
		"pages": []map[string]any{
			{"id": "p1", "kind": "canvas", "theme": 1, "title": "验收任务说明"},
		},
	})
	h.rpc("control:start-live", "host-1", hostIdent, nil)

	// 3 builders + 1 bystander volunteer
	type member struct {
		name  string
		cid   string
		sync  RoomStateSync
		ident *Identity
	}
	names := []string{"MakerA", "MakerB", "MakerC", "HelperD"}
	members := make([]member, len(names))
	for i, name := range names {
		cid := "cli-" + name
		s := h.decodeSync(h.rpc("room:join", cid, nil, map[string]any{"userName": name}))
		members[i] = member{
			name:  name,
			cid:   cid,
			sync:  s,
			ident: &Identity{UserID: s.UserID, SessionID: s.SessionID},
		}
	}

	// Host opens Field Lab round 1 (target = 2 testers per station)
	openRes := h.rpc("lab:open", "host-1", hostIdent, map[string]any{
		"round":  1,
		"brief":  "让邻桌独立完成记账导入并导出 PDF",
		"target": 2,
	})
	if !openRes.Success {
		t.Fatalf("lab:open failed: %+v", openRes.Error)
	}

	// MakerA, MakerB, MakerC enroll stations
	for i := 0; i < 3; i++ {
		res := h.rpc("lab:enroll", members[i].cid, members[i].ident, map[string]any{
			"round":    1,
			"stage":    "collect",
			"station":  "桌位-" + members[i].name,
			"goal":     "用样例发票生成报销单",
			"expected": "输出含日期和 26 元金额",
		})
		if !res.Success {
			t.Fatalf("enroll %s failed: %+v", members[i].name, res.Error)
		}
	}

	// Dispatch missions: 3 stations * 2 testers = 6 jobs, zero self-review
	dispRes := h.rpc("lab:dispatch", "host-1", hostIdent, map[string]any{
		"round": 1,
		"stage": "collect",
	})
	if !dispRes.Success {
		t.Fatalf("lab:dispatch failed: %+v", dispRes.Error)
	}

	// Verify no self-review and each maker got exactly 2 tasks
	for i := 0; i < 3; i++ {
		vRes := h.rpc("lab:view", members[i].cid, members[i].ident, nil)
		var view LabView
		_ = json.Unmarshal(vRes.Data, &view)
		if len(view.Work) != 2 {
			t.Fatalf("%s expected 2 assigned tasks, got %d", members[i].name, len(view.Work))
		}
		for _, w := range view.Work {
			if w.Mission.Number == view.Own.Number {
				t.Fatalf("self-review detected for %s", members[i].name)
			}
		}
	}

	// Simulate MakerC going offline before recording trials; HelperD volunteers; Host triggers rescue!
	h.svc.Rooms.OnClientDisconnected(members[2].cid)
	helpRes := h.rpc("lab:help", members[3].cid, members[3].ident, map[string]any{
		"round": 1,
		"stage": "trial",
	})
	if !helpRes.Success {
		t.Fatalf("lab:help failed: %+v", helpRes.Error)
	}
	rescueRes := h.rpc("lab:rescue", "host-1", hostIdent, map[string]any{
		"round": 1,
		"stage": "trial",
	})
	if !rescueRes.Success {
		t.Fatalf("lab:rescue failed: %+v", rescueRes.Error)
	}
	var hostViewAfterRescue LabView
	_ = json.Unmarshal(rescueRes.Data, &hostViewAfterRescue)
	if hostViewAfterRescue.Report == nil || hostViewAfterRescue.Report.Replacements == 0 {
		t.Fatalf("expected >0 rescue replacements, got %+v", hostViewAfterRescue.Report)
	}

	// HelperD and MakerA/MakerB submit trials; record at least one 'stuck' job on MakerA's station
	var stuckJobID int
	var stuckTesterIdx int
	var makerAOwnerIdx = 0

	for idx, m := range members {
		if idx == 2 {
			continue // MakerC still offline
		}
		vRes := h.rpc("lab:view", m.cid, m.ident, nil)
		var v LabView
		_ = json.Unmarshal(vRes.Data, &v)
		for _, w := range v.Work {
			verdict := "done"
			obs := "30秒内顺利导出"
			if w.Mission.Station == "桌位-MakerA" && stuckJobID == 0 {
				verdict = "stuck"
				obs = "导入按钮在手机端被遮挡"
				stuckJobID = w.ID
				stuckTesterIdx = idx
			}
			r := h.rpc("lab:record", m.cid, m.ident, map[string]any{
				"round":       1,
				"stage":       "trial",
				"job":         w.ID,
				"verdict":     verdict,
				"observation": obs,
			})
			if !r.Success {
				t.Fatalf("lab:record failed for %s job %d: %+v", m.name, w.ID, r.Error)
			}
		}
	}
	if stuckJobID == 0 {
		t.Fatalf("expected to record a stuck job on MakerA")
	}

	// Host advances to repair stage
	if res := h.rpc("lab:reveal", "host-1", hostIdent, map[string]any{"round": 1, "stage": "trial"}); !res.Success {
		t.Fatalf("lab:reveal failed: %+v", res.Error)
	}

	// MakerA logs fix change
	if res := h.rpc("lab:change", members[makerAOwnerIdx].cid, members[makerAOwnerIdx].ident, map[string]any{
		"round":  1,
		"stage":  "repair",
		"job":    stuckJobID,
		"change": "将导入按钮固定在底部工具栏，重测点击即可导出",
	}); !res.Success {
		t.Fatalf("lab:change failed: %+v", res.Error)
	}

	// Restart PocketBase mid-remediation and verify ONLY the original tester can complete the retest!
	h.Close()
	h2 := newTestHarness(t, dataDir, nil)

	// Reconnect host, original tester, and another participant
	_ = h2.decodeSync(h2.rpc("room:reconnect", "host-2", nil, map[string]any{
		"userId": hostIdent.UserID, "sessionId": hostIdent.SessionID,
	}))
	origTester := members[stuckTesterIdx]
	_ = h2.decodeSync(h2.rpc("room:reconnect", origTester.cid+"-2", nil, map[string]any{
		"userId": origTester.ident.UserID, "sessionId": origTester.ident.SessionID,
	}))
	wrongIdx := (stuckTesterIdx + 1) % 2
	wrongTester := members[wrongIdx]
	_ = h2.decodeSync(h2.rpc("room:reconnect", wrongTester.cid+"-2", nil, map[string]any{
		"userId": wrongTester.ident.UserID, "sessionId": wrongTester.ident.SessionID,
	}))

	// Wrong tester MUST be rejected from completing retest
	wrongRetest := h2.rpc("lab:repeat", wrongTester.cid+"-2", wrongTester.ident, map[string]any{
		"round":       1,
		"stage":       "repair",
		"job":         stuckJobID,
		"verdict":     "done",
		"observation": "冒充复验",
	})
	if wrongRetest.Success {
		t.Fatalf("expected non-original tester to be rejected on lab:repeat")
	}

	// Original tester completes retest after restart!
	okRetest := h2.rpc("lab:repeat", origTester.cid+"-2", origTester.ident, map[string]any{
		"round":       1,
		"stage":       "repair",
		"job":         stuckJobID,
		"verdict":     "done",
		"observation": "底部按钮清晰可见，已顺利完成导出",
	})
	if !okRetest.Success {
		t.Fatalf("original tester lab:repeat after restart failed: %+v", okRetest.Error)
	}

	// Host closes round and verifies resolved == 1
	closeRes := h2.rpc("lab:close", "host-2", hostIdent, map[string]any{"round": 1, "stage": "repair"})
	if !closeRes.Success {
		t.Fatalf("lab:close failed: %+v", closeRes.Error)
	}
	var closedView LabView
	_ = json.Unmarshal(closeRes.Data, &closedView)
	resolvedTotal := 0
	for _, r := range closedView.Report.Rows {
		resolvedTotal += r.Resolved
	}
	if resolvedTotal != 1 {
		t.Fatalf("expected 1 resolved retest in final report, got %d", resolvedTotal)
	}
}

func TestPeerInstructionAndLiveCheckIn(t *testing.T) {
	h := newTestHarness(t, "", nil)
	hostSync := h.decodeSync(h.rpc("room:create", "host", nil, map[string]any{
		"userName": "Teacher",
		"title":    "Peer Instruction Demo",
		"password": "test-secret-123",
	}))
	hostIdent := &Identity{UserID: hostSync.UserID, SessionID: hostSync.SessionID}
	h.rpc("pages:update", "host", hostIdent, map[string]any{
		"pages": []map[string]any{
			{"id": "p1", "kind": "canvas", "theme": 1, "title": "主讲页"},
		},
	})
	h.rpc("control:start-live", "host", hostIdent, nil)

	voters := make([]*Identity, 3)
	for i := 0; i < 3; i++ {
		s := h.decodeSync(h.rpc("room:join", "v"+string(rune('1'+i)), nil, map[string]any{
			"userName": "Student" + string(rune('A'+i)),
		}))
		voters[i] = &Identity{UserID: s.UserID, SessionID: s.SessionID}
	}

	// 1. Live Check-In 3-button counters
	ciOpen := h.rpc("check-in:open", "host", hostIdent, map[string]any{})
	if !ciOpen.Success {
		t.Fatalf("check-in:open failed: %+v", ciOpen.Error)
	}
	choices := []string{"ready", "moreTime", "help"}
	for i, v := range voters {
		if res := h.rpc("check-in:answer", "v", v, map[string]any{"round": 1, "choice": choices[i]}); !res.Success {
			t.Fatalf("check-in:answer failed: %+v", res.Error)
		}
		// Duplicate answer must be idempotent and NOT double count
		if res := h.rpc("check-in:answer", "v", v, map[string]any{"round": 1, "choice": "ready"}); !res.Success {
			t.Fatalf("idempotent check-in:answer failed: %+v", res.Error)
		}
	}
	ciClose := h.rpc("check-in:close", "host", hostIdent, map[string]any{"round": 1})
	if !ciClose.Success {
		t.Fatalf("check-in:close failed: %+v", ciClose.Error)
	}
	var rounds []CheckInRound
	_ = json.Unmarshal(ciClose.Data, &rounds)
	if len(rounds) != 1 || rounds[0].Ready != 1 || rounds[0].MoreTime != 1 || rounds[0].Help != 1 || rounds[0].Open {
		t.Fatalf("unexpected check-in counts: %+v", rounds)
	}

	// 2. Peer Instruction two-ballot comparison
	if res := h.rpc("peer:start", "host", hostIdent, map[string]any{
		"id": 1,
		"draft": map[string]any{
			"prompt":  "AI 写了一封客户邮件，下一步怎么做？",
			"options": []string{"自动发送", "先核对事实和收件人", "再生成一版"},
		},
	}); !res.Success {
		t.Fatalf("peer:start failed: %+v", res.Error)
	}

	// Round 1 votes: A, B, C (and verify retry deduplication!)
	for i, v := range voters {
		if res := h.rpc("peer:vote", "v", v, map[string]any{"id": 1, "stage": "first", "option": i}); !res.Success {
			t.Fatalf("round 1 vote failed: %+v", res.Error)
		}
		if res := h.rpc("peer:vote", "v", v, map[string]any{"id": 1, "stage": "first", "option": 1}); !res.Success {
			t.Fatalf("round 1 duplicate vote should ack idempotently: %+v", res.Error)
		}
	}

	// Lock for discussion
	if res := h.rpc("peer:advance", "host", hostIdent, map[string]any{"id": 1, "stage": "first"}); !res.Success {
		t.Fatalf("advance to discuss failed: %+v", res.Error)
	}
	// Votes during discussion must be rejected
	if res := h.rpc("peer:vote", "v", voters[0], map[string]any{"id": 1, "stage": "discuss", "option": 1}); res.Success {
		t.Fatalf("expected vote during discuss stage to fail")
	}

	// Open second ballot; all 3 pick option B (index 1)
	if res := h.rpc("peer:advance", "host", hostIdent, map[string]any{"id": 1, "stage": "discuss"}); !res.Success {
		t.Fatalf("advance to second failed: %+v", res.Error)
	}
	for _, v := range voters {
		if res := h.rpc("peer:vote", "v", v, map[string]any{"id": 1, "stage": "second", "option": 1}); !res.Success {
			t.Fatalf("round 2 vote failed: %+v", res.Error)
		}
	}

	// Reveal comparison
	if res := h.rpc("peer:advance", "host", hostIdent, map[string]any{"id": 1, "stage": "second"}); !res.Success {
		t.Fatalf("advance to reveal failed: %+v", res.Error)
	}

	statsRes := h.rpc("peer:stats", "host", hostIdent, nil)
	if !statsRes.Success {
		t.Fatalf("peer:stats failed: %+v", statsRes.Error)
	}
	var stats struct {
		Next    int `json:"next"`
		History []struct {
			ID         int `json:"id"`
			Comparison *struct {
				First  []int `json:"first"`
				Second []int `json:"second"`
			} `json:"comparison"`
		} `json:"history"`
	}
	_ = json.Unmarshal(statsRes.Data, &stats)
	if len(stats.History) != 1 || stats.History[0].Comparison == nil {
		t.Fatalf("expected revealed comparison in history, got %s", string(statsRes.Data))
	}
	gotFirst := stats.History[0].Comparison.First
	gotSecond := stats.History[0].Comparison.Second
	if gotFirst[0] != 1 || gotFirst[1] != 1 || gotFirst[2] != 1 {
		t.Fatalf("unexpected round 1 counts: %+v", gotFirst)
	}
	if gotSecond[0] != 0 || gotSecond[1] != 3 || gotSecond[2] != 0 {
		t.Fatalf("unexpected round 2 counts: %+v", gotSecond)
	}
}
