package meetup

import (
	"bytes"
	"fmt"
	"html/template"
	"sort"
	"strings"
	"time"
)

type ReportPeerOptionRow struct {
	Key    string
	Label  string
	Before int
	After  int
	PctA   float64
	PctB   float64
	Delta  float64
}

type ReportPeerRound struct {
	ID         int
	Prompt     string
	Stage      PeerStage
	Suppressed bool
	N1         int
	N2         int
	Rows       []ReportPeerOptionRow
}

type ReportLabLedgerEntry struct {
	StationNumber int
	Station       string
	OwnerName     string
	Goal          string
	Expected      string
	JobID         int
	TesterLeft    bool
	TrialVerdict  string
	TrialNote     string
	ChangeNote    string
	RetestVerdict string
	RetestNote    string
	StatusLabel   string
}

type ReportData struct {
	RoomID          string
	RoomCode        string
	Title           string
	Phase           MeetingPhase
	Status          MeetingStatus
	CreatedAt       string
	ExportedAt      string
	HostName        string
	ParticipantCnt  int
	Contributors    []string
	Outcomes        WorkshopOutcomes
	SubmissionRate  string
	Summary         CoCreateSummary
	CheckIns        []CheckInRound
	PeerRounds      []ReportPeerRound
	LabPresent      bool
	LabRound        int
	LabStage        LabStage
	LabBrief        string
	LabTarget       int
	LabCoverage     []Coverage
	LabReplacements int
	LabLedger       []ReportLabLedgerEntry
}

// BuildReportData creates a complete, read-only Co-Creation Outcome Report snapshot.
func BuildReportData(room *Room, now time.Time) ReportData {
	if now.IsZero() {
		now = time.Now()
	}

	hostName := ""
	contributors := make([]string, 0)
	participantNames := make(map[string]string, len(room.Participants))
	audienceCount := 0
	for _, p := range room.Participants {
		participantNames[p.UserID] = p.UserName
		if p.Role == RoleHost {
			hostName = p.UserName
		} else {
			audienceCount++
			contributors = append(contributors, p.UserName)
		}
	}
	sort.Strings(contributors)

	var summary CoCreateSummary
	if room.CoCreateSummary != nil && room.CoCreateSummary.TotalSubmissions == len(CollectRoomSubmissions(room)) {
		summary = *room.CoCreateSummary
	} else {
		summary = OfflineAggregate(CollectRoomSubmissions(room), "report_local_snapshot")
	}

	subRate := "—"
	if room.Outcomes.JoinedSessions > 0 {
		subRate = fmt.Sprintf("%.1f%%", float64(room.Outcomes.SubmittingSessions)*100.0/float64(room.Outcomes.JoinedSessions))
	}

	checkIns := make([]CheckInRound, len(room.CheckIns))
	copy(checkIns, room.CheckIns)

	peerReports := make([]ReportPeerRound, 0, len(room.PeerRounds))
	for i := range room.PeerRounds {
		r := &room.PeerRounds[i]
		if r.Stage != PeerStageReveal {
			continue
		}
		tots := PeerTotalsFor(r)
		suppressed := tots.First < MinPeerResponses || tots.Second < MinPeerResponses
		entry := ReportPeerRound{
			ID:         r.ID,
			Prompt:     r.Prompt,
			Stage:      r.Stage,
			Suppressed: suppressed,
			N1:         tots.First,
			N2:         tots.Second,
		}
		if !suppressed {
			const keys = "ABCD"
			for idx, label := range r.Options {
				pctA := float64(r.First[idx]) * 100.0 / float64(tots.First)
				pctB := float64(r.Second[idx]) * 100.0 / float64(tots.Second)
				key := fmt.Sprintf("%d", idx+1)
				if idx < len(keys) {
					key = string(keys[idx])
				}
				entry.Rows = append(entry.Rows, ReportPeerOptionRow{
					Key:    key,
					Label:  label,
					Before: r.First[idx],
					After:  r.Second[idx],
					PctA:   pctA,
					PctB:   pctB,
					Delta:  pctB - pctA,
				})
			}
		}
		peerReports = append(peerReports, entry)
	}

	data := ReportData{
		RoomID:         room.ID,
		RoomCode:       room.Code,
		Title:          room.Title,
		Phase:          room.Phase,
		Status:         room.Status,
		CreatedAt:      time.UnixMilli(room.CreatedAt).Format("2006-01-02 15:04:05"),
		ExportedAt:     now.Format("2006-01-02 15:04:05"),
		HostName:       hostName,
		ParticipantCnt: audienceCount,
		Contributors:   contributors,
		Outcomes:       room.Outcomes,
		SubmissionRate: subRate,
		Summary:        summary,
		CheckIns:       checkIns,
		PeerRounds:     peerReports,
	}

	if room.Lab != nil {
		online := make(map[string]bool, len(room.Participants))
		for id, p := range room.Participants {
			if p.Online {
				online[id] = true
			}
		}
		data.LabPresent = true
		data.LabRound = room.Lab.Round
		data.LabStage = room.Lab.Stage
		data.LabBrief = room.Lab.Brief
		data.LabTarget = room.Lab.Target
		data.LabCoverage = LabCoverage(room.Lab, online)
		data.LabReplacements = room.Lab.Replacements

		ledger := make([]ReportLabLedgerEntry, 0, len(room.Lab.Jobs))
		for _, job := range room.Lab.Jobs {
			m, ok := room.Lab.Missions[job.Owner]
			if !ok {
				continue
			}
			trialVerdict := "未提交"
			trialNote := ""
			if job.Trial != nil {
				if job.Trial.Verdict == "done" {
					trialVerdict = "独立完成"
				} else {
					trialVerdict = "卡住"
				}
				trialNote = job.Trial.Observation
			}
			retestVerdict := "—"
			retestNote := ""
			if job.Retest != nil {
				if job.Retest.Verdict == "done" {
					retestVerdict = "复验通过"
				} else {
					retestVerdict = "仍卡住"
				}
				retestNote = job.Retest.Observation
			}
			statusLabel := "待初测"
			if job.Trial != nil {
				if job.Trial.Verdict == "done" {
					statusLabel = "初测通过"
				} else if job.Retest != nil && job.Retest.Verdict == "done" {
					statusLabel = "已改并复验通过"
				} else if job.Retest != nil {
					statusLabel = "复验仍卡住"
				} else if job.Change != "" {
					statusLabel = "已改待复验"
				} else {
					statusLabel = "未证实解决"
				}
			}
			ledger = append(ledger, ReportLabLedgerEntry{
				StationNumber: m.Number,
				Station:       m.Station,
				OwnerName:     participantNames[job.Owner],
				Goal:          m.Goal,
				Expected:      m.Expected,
				JobID:         job.ID,
				TesterLeft:    job.Tester == "",
				TrialVerdict:  trialVerdict,
				TrialNote:     trialNote,
				ChangeNote:    job.Change,
				RetestVerdict: retestVerdict,
				RetestNote:    retestNote,
				StatusLabel:   statusLabel,
			})
		}
		sort.Slice(ledger, func(i, j int) bool {
			if ledger[i].StationNumber != ledger[j].StationNumber {
				return ledger[i].StationNumber < ledger[j].StationNumber
			}
			return ledger[i].JobID < ledger[j].JobID
		})
		data.LabLedger = ledger
	}

	return data
}

func RenderReportMarkdown(room *Room, now time.Time) string {
	d := BuildReportData(room, now)
	var b strings.Builder

	fmt.Fprintf(&b, "# %s — 工作坊共创成果报告\n\n", escapeMDInline(d.Title))
	fmt.Fprintf(&b, "- **房间编号**: `%s` (`%s`)\n", d.RoomCode, d.RoomID)
	fmt.Fprintf(&b, "- **主持人**: %s\n", fallbackText(escapeMDInline(d.HostName), "—"))
	fmt.Fprintf(&b, "- **创建时间**: %s\n", d.CreatedAt)
	fmt.Fprintf(&b, "- **导出时间**: %s\n", d.ExportedAt)
	fmt.Fprintf(&b, "- **房间阶段**: `%s` / `%s`\n", d.Phase, d.Status)
	fmt.Fprintf(&b, "- **聚合模式**: `%s`", d.Summary.Mode)
	if d.Summary.Model != "" {
		fmt.Fprintf(&b, " (model: `%s`)", d.Summary.Model)
	}
	b.WriteString("\n\n")

	b.WriteString("## 1. 活动参与概览\n\n")
	b.WriteString("| 指标 | 数值 |\n| --- | --- |\n")
	fmt.Fprintf(&b, "| 当前在场参与者 | %d |\n", d.ParticipantCnt)
	fmt.Fprintf(&b, "| 累计参与会话数 | %d |\n", d.Outcomes.JoinedSessions)
	fmt.Fprintf(&b, "| 提交过作品的会话数 | %d (%s) |\n", d.Outcomes.SubmittingSessions, d.SubmissionRate)
	fmt.Fprintf(&b, "| 链接提交次数（含更新） | %d |\n", d.Outcomes.URLSubmissions)
	fmt.Fprintf(&b, "| 图片提交次数（含更新） | %d |\n\n", d.Outcomes.ImageSubmissions)

	b.WriteString("## 2. 参与者共创作品与主题聚类\n\n")
	fmt.Fprintf(&b, "> %s\n\n", escapeMDInline(d.Summary.Summary))

	if len(d.Summary.Tags) > 0 {
		b.WriteString("**高频标签**: ")
		tagParts := make([]string, 0, len(d.Summary.Tags))
		for _, t := range d.Summary.Tags {
			tagParts = append(tagParts, fmt.Sprintf("`#%s` (%d)", escapeMDInline(t.Tag), t.Count))
		}
		b.WriteString(strings.Join(tagParts, " · "))
		b.WriteString("\n\n")
	}

	if len(d.Summary.Highlights) > 0 {
		b.WriteString("### 共创亮点\n\n")
		for _, h := range d.Summary.Highlights {
			fmt.Fprintf(&b, "- %s\n", escapeMDInline(h))
		}
		b.WriteString("\n")
	}

	if len(d.Summary.Clusters) == 0 {
		b.WriteString("_本场暂无已提交的共创作品。_\n\n")
	} else {
		for idx, c := range d.Summary.Clusters {
			fmt.Fprintf(&b, "### 主题 %d：%s（%d 份）\n\n", idx+1, escapeMDInline(c.Title), c.Count)
			if c.Summary != "" {
				fmt.Fprintf(&b, "%s\n\n", escapeMDInline(c.Summary))
			}
			for _, item := range c.Items {
				fmt.Fprintf(&b, "- **%s**（%s）：%s", escapeMDInline(item.UserName), escapeMDInline(item.PageTitle), escapeMDInline(item.Description))
				if item.URL != "" {
					fmt.Fprintf(&b, " — `%s`", item.URL)
				}
				b.WriteString("\n")
			}
			b.WriteString("\n")
		}
	}

	b.WriteString("## 3. 现场验收工坊（Field Lab）改进台账\n\n")
	if !d.LabPresent {
		b.WriteString("_本场未开启现场验收工坊。_\n\n")
	} else {
		fmt.Fprintf(&b, "- **轮次 / 阶段**: 第 %d 轮 / `%s`\n", d.LabRound, d.LabStage)
		fmt.Fprintf(&b, "- **本轮挑战**: %s\n", escapeMDInline(d.LabBrief))
		fmt.Fprintf(&b, "- **每展位目标体验人数**: %d · **离线补位次数**: %d\n\n", d.LabTarget, d.LabReplacements)

		if len(d.LabCoverage) > 0 {
			b.WriteString("### 展位覆盖汇总\n\n")
			b.WriteString("| 展位号 | 已退出 | 目标初测 | 收到初测 | 首测卡住 | 作者已改 | 完成复验 | 复验通过 | 未证实解决 |\n")
			b.WriteString("| --- | --- | --- | --- | --- | --- | --- | --- | --- |\n")
			for _, row := range d.LabCoverage {
				withdrawn := "否"
				if row.Withdrawn {
					withdrawn = "是"
				}
				fmt.Fprintf(&b, "| P%02d | %s | %d | %d | %d | %d | %d | %d | %d |\n",
					row.Number, withdrawn, d.LabTarget, row.Received, row.Blocked, row.Changed, row.Repeated, row.Resolved, row.Blocked-row.Resolved)
			}
			b.WriteString("\n")
		}

		if len(d.LabLedger) > 0 {
			b.WriteString("### 改进台账明细\n\n")
			b.WriteString("| 展位 | 作者 | 任务 | 初测 | 作者改动 | 原体验者复验 | 状态 |\n")
			b.WriteString("| --- | --- | --- | --- | --- | --- | --- |\n")
			for _, e := range d.LabLedger {
				trialCell := e.TrialVerdict
				if e.TrialNote != "" {
					trialCell += "：" + e.TrialNote
				}
				retestCell := e.RetestVerdict
				if e.RetestNote != "" {
					retestCell += "：" + e.RetestNote
				}
				fmt.Fprintf(&b, "| P%02d %s | %s | %s | %s | %s | %s | %s |\n",
					e.StationNumber,
					escapeMDCell(e.Station),
					fallbackText(escapeMDCell(e.OwnerName), "—"),
					escapeMDCell(e.Goal),
					escapeMDCell(trialCell),
					fallbackText(escapeMDCell(e.ChangeNote), "—"),
					escapeMDCell(retestCell),
					e.StatusLabel,
				)
			}
			b.WriteString("\n")
		}
	}

	b.WriteString("## 4. 同题再投（Peer Instruction）两轮对照\n\n")
	if len(d.PeerRounds) == 0 {
		b.WriteString("_本场暂无已公布结果的同题再投题目。_\n\n")
	} else {
		for _, pr := range d.PeerRounds {
			fmt.Fprintf(&b, "### 第 %d 题：%s\n\n", pr.ID, escapeMDInline(pr.Prompt))
			if pr.Suppressed {
				fmt.Fprintf(&b, "_至少一轮不足 %d 票（初投 %d 票，复投 %d 票），按匿名保护规则隐藏分布。_\n\n", MinPeerResponses, pr.N1, pr.N2)
				continue
			}
			fmt.Fprintf(&b, "初投总票数：%d · 复投总票数：%d\n\n", pr.N1, pr.N2)
			b.WriteString("| 选项 | 内容 | 初投 | 复投 | 变化（百分点） |\n| --- | --- | --- | --- | --- |\n")
			for _, row := range pr.Rows {
				fmt.Fprintf(&b, "| %s | %s | %d (%.1f%%) | %d (%.1f%%) | %+.1f pp |\n",
					row.Key, escapeMDCell(row.Label), row.Before, row.PctA, row.After, row.PctB, row.Delta)
			}
			b.WriteString("\n")
		}
	}

	if len(d.CheckIns) > 0 {
		b.WriteString("## 5. 现场进度检查汇总\n\n")
		b.WriteString("| 轮次 | 状态 | 总答复 | 可以继续 | 还需要时间 | 需要帮助 |\n| --- | --- | --- | --- | --- | --- |\n")
		for _, c := range d.CheckIns {
			state := "已结束"
			if c.Open {
				state = "进行中"
			}
			fmt.Fprintf(&b, "| 第 %d 轮 | %s | %d | %d | %d | %d |\n",
				c.Round, state, c.Ready+c.MoreTime+c.Help, c.Ready, c.MoreTime, c.Help)
		}
		b.WriteString("\n")
	}

	b.WriteString("## 致谢与署名\n\n")
	if len(d.Contributors) > 0 {
		fmt.Fprintf(&b, "- **参与共创者（%d 人）**: %s\n", len(d.Contributors), escapeMDInline(strings.Join(d.Contributors, "、")))
	}
	b.WriteString("- **生成引擎**: Open Meetup (PocketBase Go Single-Binary · LAN-first)\n")

	return b.String()
}

var htmlReportTemplate = template.Must(template.New("report").Funcs(template.FuncMap{
	"formatPct": func(v float64) string { return fmt.Sprintf("%.1f%%", v) },
	"formatDelta": func(v float64) string {
		return fmt.Sprintf("%+.1f pp", v)
	},
	"clampPct": func(v float64) string {
		if v < 0 {
			v = 0
		}
		if v > 100 {
			v = 100
		}
		return fmt.Sprintf("%.1f%%", v)
	},
	"stationTag": func(n int) string { return fmt.Sprintf("P%02d", n) },
	"sub":        func(a, b int) int { return a - b },
	"add":        func(a, b int) int { return a + b },
	"checkInSum": func(c CheckInRound) int { return c.Ready + c.MoreTime + c.Help },
	"join":       strings.Join,
}).Parse(`<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{{.Title}} — Open Meetup 共创成果报告</title>
<style>
  :root {
    --bg: #f6f8fb;
    --card: #ffffff;
    --ink: #0f172a;
    --muted: #475569;
    --line: #e2e8f0;
    --accent: #0f766e;
    --accent-soft: #ccfbf1;
    --amber: #b45309;
    --amber-soft: #fef3c7;
    --blue: #1d4ed8;
    --blue-soft: #dbeafe;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 32px 16px 56px;
    background: var(--bg);
    color: var(--ink);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
    line-height: 1.6;
  }
  .container { max-width: 960px; margin: 0 auto; }
  header.hero {
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: 16px;
    padding: 28px 32px;
    margin-bottom: 20px;
  }
  .eyebrow {
    display: inline-block;
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--accent);
    background: var(--accent-soft);
    padding: 4px 10px;
    border-radius: 999px;
  }
  h1 { margin: 12px 0 8px; font-size: 28px; line-height: 1.25; }
  .meta-grid {
    display: flex;
    flex-wrap: wrap;
    gap: 12px 24px;
    margin-top: 14px;
    font-size: 13px;
    color: var(--muted);
  }
  .meta-grid code {
    background: #f1f5f9;
    padding: 2px 6px;
    border-radius: 6px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    color: var(--ink);
  }
  section.card {
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: 16px;
    padding: 24px 28px;
    margin-bottom: 20px;
  }
  h2 { margin: 0 0 14px; font-size: 19px; border-bottom: 1px solid var(--line); padding-bottom: 10px; }
  h3 { margin: 18px 0 10px; font-size: 15px; }
  .kpi-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
    gap: 12px;
  }
  .kpi {
    border: 1px solid var(--line);
    border-radius: 12px;
    padding: 14px 16px;
    background: #fbfdff;
  }
  .kpi strong { display: block; font-size: 24px; color: var(--ink); }
  .kpi span { font-size: 12px; color: var(--muted); }
  .callout {
    border-left: 4px solid var(--accent);
    background: #f0fdfa;
    padding: 12px 16px;
    border-radius: 0 10px 10px 0;
    margin: 0 0 16px;
    font-size: 14px;
  }
  .tags { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 16px; }
  .tag {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    background: var(--blue-soft);
    color: var(--blue);
    border-radius: 999px;
    padding: 3px 11px;
    font-size: 12px;
    font-weight: 600;
  }
  .cluster {
    border: 1px solid var(--line);
    border-radius: 12px;
    padding: 16px 18px;
    margin-bottom: 14px;
    background: #fcfdfd;
  }
  .cluster-head {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 12px;
    margin-bottom: 6px;
  }
  .cluster-head h3 { margin: 0; font-size: 16px; }
  .badge {
    font-size: 12px;
    padding: 2px 9px;
    border-radius: 999px;
    background: #f1f5f9;
    color: var(--muted);
    font-weight: 600;
  }
  ul.items { margin: 10px 0 0; padding-left: 18px; }
  ul.items li { margin: 6px 0; font-size: 14px; }
  .item-meta { color: var(--muted); font-size: 12px; margin-left: 4px; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; margin-top: 10px; }
  th, td { border: 1px solid var(--line); padding: 8px 10px; text-align: left; vertical-align: top; }
  th { background: #f8fafc; font-weight: 600; color: var(--muted); }
  .bar-track {
    width: 100%;
    height: 10px;
    background: #e2e8f0;
    border-radius: 999px;
    overflow: hidden;
    margin-top: 4px;
  }
  .bar-fill-a { height: 100%; background: #94a3b8; }
  .bar-fill-b { height: 100%; background: var(--accent); }
  .peer-card {
    border: 1px solid var(--line);
    border-radius: 12px;
    padding: 16px;
    margin-bottom: 14px;
  }
  .muted { color: var(--muted); font-size: 13px; }
  footer {
    text-align: center;
    color: var(--muted);
    font-size: 12px;
    margin-top: 24px;
  }
  @media print {
    body { background: #fff; padding: 0; }
    section.card, header.hero { break-inside: avoid; border-color: #cbd5e1; }
  }
</style>
</head>
<body>
<div class="container">
  <header class="hero">
    <span class="eyebrow">OPEN MEETUP · CO-CREATION REPORT</span>
    <h1>{{.Title}}</h1>
    <div class="meta-grid">
      <span>房间号：<code>{{.RoomCode}}</code></span>
      <span>主持人：<strong>{{if .HostName}}{{.HostName}}{{else}}—{{end}}</strong></span>
      <span>创建时间：{{.CreatedAt}}</span>
      <span>导出时间：{{.ExportedAt}}</span>
      <span>聚合模式：<code>{{.Summary.Mode}}</code>{{if .Summary.Model}} (<code>{{.Summary.Model}}</code>){{end}}</span>
    </div>
  </header>

  <section class="card">
    <h2>1. 活动参与概览</h2>
    <div class="kpi-grid">
      <div class="kpi"><strong>{{.ParticipantCnt}}</strong><span>当前在场参与者</span></div>
      <div class="kpi"><strong>{{.Outcomes.JoinedSessions}}</strong><span>累计参与会话</span></div>
      <div class="kpi"><strong>{{.Outcomes.SubmittingSessions}}</strong><span>提交作品会话（{{.SubmissionRate}}）</span></div>
      <div class="kpi"><strong>{{.Outcomes.URLSubmissions}}</strong><span>链接提交次数</span></div>
      <div class="kpi"><strong>{{.Outcomes.ImageSubmissions}}</strong><span>图片提交次数</span></div>
    </div>
  </section>

  <section class="card">
    <h2>2. 共创作品与主题聚类（共 {{.Summary.TotalSubmissions}} 份）</h2>
    <div class="callout">{{.Summary.Summary}}</div>
    {{if .Summary.Tags}}
    <div class="tags">
      {{range .Summary.Tags}}<span class="tag">#{{.Tag}} · {{.Count}}</span>{{end}}
    </div>
    {{end}}
    {{if .Summary.Highlights}}
    <h3>共创亮点</h3>
    <ul class="items">
      {{range .Summary.Highlights}}<li>{{.}}</li>{{end}}
    </ul>
    {{end}}
    {{if .Summary.Clusters}}
      {{range $i, $c := .Summary.Clusters}}
      <div class="cluster">
        <div class="cluster-head">
          <h3>主题 {{add $i 1}}：{{$c.Title}}</h3>
          <span class="badge">{{$c.Count}} 份作品</span>
        </div>
        {{if $c.Summary}}<p class="muted" style="margin:4px 0 8px;">{{$c.Summary}}</p>{{end}}
        <ul class="items">
          {{range $c.Items}}
          <li>
            <strong>{{.UserName}}</strong><span class="item-meta">（{{.PageTitle}}）</span>：{{.Description}}
            {{if .URL}}<div class="item-meta"><code>{{.URL}}</code></div>{{end}}
          </li>
          {{end}}
        </ul>
      </div>
      {{end}}
    {{else}}
      <p class="muted">本场暂无已提交的共创作品。</p>
    {{end}}
  </section>

  <section class="card">
    <h2>3. 现场验收工坊（Field Lab）改进台账</h2>
    {{if not .LabPresent}}
      <p class="muted">本场未开启现场验收工坊。</p>
    {{else}}
      <p class="muted">第 {{.LabRound}} 轮 · 阶段 <code>{{.LabStage}}</code> · 挑战：<strong>{{.LabBrief}}</strong> · 每展位目标 {{.LabTarget}} 人 · 补位 {{.LabReplacements}} 次</p>
      {{if .LabCoverage}}
      <h3>展位覆盖汇总</h3>
      <table>
        <thead>
          <tr><th>展位</th><th>已退出</th><th>目标初测</th><th>收到初测</th><th>首测卡住</th><th>作者已改</th><th>完成复验</th><th>复验通过</th><th>未证实解决</th></tr>
        </thead>
        <tbody>
          {{range .LabCoverage}}
          <tr>
            <td>{{stationTag .Number}}</td>
            <td>{{if .Withdrawn}}是{{else}}否{{end}}</td>
            <td>{{$.LabTarget}}</td>
            <td>{{.Received}}</td>
            <td>{{.Blocked}}</td>
            <td>{{.Changed}}</td>
            <td>{{.Repeated}}</td>
            <td>{{.Resolved}}</td>
            <td>{{sub .Blocked .Resolved}}</td>
          </tr>
          {{end}}
        </tbody>
      </table>
      {{end}}
      {{if .LabLedger}}
      <h3>改进台账明细</h3>
      <table>
        <thead>
          <tr><th>展位</th><th>作者</th><th>体验任务</th><th>初测记录</th><th>作者改动</th><th>原体验者复验</th><th>状态</th></tr>
        </thead>
        <tbody>
          {{range .LabLedger}}
          <tr>
            <td>{{stationTag .StationNumber}} · {{.Station}}</td>
            <td>{{if .OwnerName}}{{.OwnerName}}{{else}}—{{end}}</td>
            <td>{{.Goal}}</td>
            <td><strong>{{.TrialVerdict}}</strong>{{if .TrialNote}}<br>{{.TrialNote}}{{end}}</td>
            <td>{{if .ChangeNote}}{{.ChangeNote}}{{else}}—{{end}}</td>
            <td><strong>{{.RetestVerdict}}</strong>{{if .RetestNote}}<br>{{.RetestNote}}{{end}}</td>
            <td><span class="badge">{{.StatusLabel}}</span></td>
          </tr>
          {{end}}
        </tbody>
      </table>
      {{end}}
    {{end}}
  </section>

  <section class="card">
    <h2>4. 同题再投（Peer Instruction）两轮对照</h2>
    {{if not .PeerRounds}}
      <p class="muted">本场暂无已公布结果的同题再投题目。</p>
    {{else}}
      {{range .PeerRounds}}
      <div class="peer-card">
        <div class="cluster-head">
          <h3>第 {{.ID}} 题：{{.Prompt}}</h3>
          <span class="badge">初投 {{.N1}} 票 · 复投 {{.N2}} 票</span>
        </div>
        {{if .Suppressed}}
          <p class="muted">至少一轮不足 3 票，按匿名保护规则隐藏分布。</p>
        {{else}}
          <table>
            <thead>
              <tr><th>选项</th><th>内容</th><th>初投</th><th>复投</th><th>变化</th></tr>
            </thead>
            <tbody>
              {{range .Rows}}
              <tr>
                <td><strong>{{.Key}}</strong></td>
                <td>{{.Label}}</td>
                <td>
                  {{.Before}} 票（{{formatPct .PctA}}）
                  <div class="bar-track"><div class="bar-fill-a" style="width:{{clampPct .PctA}}"></div></div>
                </td>
                <td>
                  {{.After}} 票（{{formatPct .PctB}}）
                  <div class="bar-track"><div class="bar-fill-b" style="width:{{clampPct .PctB}}"></div></div>
                </td>
                <td><strong>{{formatDelta .Delta}}</strong></td>
              </tr>
              {{end}}
            </tbody>
          </table>
        {{end}}
      </div>
      {{end}}
    {{end}}
  </section>

  {{if .CheckIns}}
  <section class="card">
    <h2>5. 现场进度检查汇总</h2>
    <table>
      <thead>
        <tr><th>轮次</th><th>状态</th><th>总答复</th><th>可以继续</th><th>还需要时间</th><th>需要帮助</th></tr>
      </thead>
      <tbody>
        {{range .CheckIns}}
        <tr>
          <td>第 {{.Round}} 轮</td>
          <td>{{if .Open}}进行中{{else}}已结束{{end}}</td>
          <td>{{checkInSum .}}</td>
          <td>{{.Ready}}</td>
          <td>{{.MoreTime}}</td>
          <td>{{.Help}}</td>
        </tr>
        {{end}}
      </tbody>
    </table>
  </section>
  {{end}}

  <section class="card">
    <h2>致谢与署名</h2>
    {{if .Contributors}}
      <p style="margin:0 0 8px;"><strong>参与共创者（{{len .Contributors}} 人）</strong>：{{join .Contributors "、"}}</p>
    {{else}}
      <p class="muted" style="margin:0 0 8px;">暂无参与者署名记录。</p>
    {{end}}
    <p class="muted" style="margin:0;">本报告由 Open Meetup 单二进制局域网服务离线生成，不含任何外部 CDN 资源，可直接本地归档或打印分享。</p>
  </section>

  <footer>Open Meetup · PocketBase Go Single-Binary · LAN-first Co-Creation</footer>
</div>
</body>
</html>
`))

func RenderReportHTML(room *Room, now time.Time) (string, error) {
	d := BuildReportData(room, now)
	var buf bytes.Buffer
	if err := htmlReportTemplate.Execute(&buf, d); err != nil {
		return "", err
	}
	return buf.String(), nil
}

func escapeMDInline(s string) string {
	s = strings.ReplaceAll(s, "\r\n", " ")
	s = strings.ReplaceAll(s, "\n", " ")
	return strings.TrimSpace(s)
}

func escapeMDCell(s string) string {
	s = escapeMDInline(s)
	return strings.ReplaceAll(s, "|", "\\|")
}

func fallbackText(val, fb string) string {
	if strings.TrimSpace(val) == "" {
		return fb
	}
	return val
}
