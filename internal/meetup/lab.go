package meetup

import (
	"crypto/rand"
	"math/big"
	"sort"
	"strings"
	"unicode/utf16"
)

type LabStage string

const (
	LabStageCollect LabStage = "collect"
	LabStageTrial   LabStage = "trial"
	LabStageRepair  LabStage = "repair"
	LabStageClosed  LabStage = "closed"
)

type LabBadge struct {
	Round int      `json:"round"`
	Stage LabStage `json:"stage"`
}

type Mission struct {
	Number   int    `json:"number"`
	Station  string `json:"station"`
	Goal     string `json:"goal"`
	Expected string `json:"expected"`
}

type VerdictRecord struct {
	Verdict     string `json:"verdict"`
	Observation string `json:"observation"`
}

type Receipt struct {
	ID         int            `json:"id"`
	TesterLeft bool           `json:"testerLeft,omitempty"`
	Trial      *VerdictRecord `json:"trial,omitempty"`
	Change     string         `json:"change,omitempty"`
	Retest     *VerdictRecord `json:"retest,omitempty"`
}

type LabJob struct {
	ID     int            `json:"id"`
	Owner  string         `json:"owner"`
	Tester string         `json:"tester"`
	Trial  *VerdictRecord `json:"trial,omitempty"`
	Change string         `json:"change,omitempty"`
	Retest *VerdictRecord `json:"retest,omitempty"`
}

type Coverage struct {
	Number    int  `json:"number"`
	Withdrawn bool `json:"withdrawn"`
	Assigned  int  `json:"assigned"`
	Received  int  `json:"received"`
	Blocked   int  `json:"blocked"`
	Changed   int  `json:"changed"`
	Repeated  int  `json:"repeated"`
	Resolved  int  `json:"resolved"`
	Stranded  int  `json:"stranded"`
}

type LabReport struct {
	Rows         []Coverage `json:"rows"`
	Online       int        `json:"online"`
	Helpers      int        `json:"helpers"`
	Replacements int        `json:"replacements"`
}

type LabWorkItem struct {
	ID         int            `json:"id"`
	TesterLeft bool           `json:"testerLeft,omitempty"`
	Trial      *VerdictRecord `json:"trial,omitempty"`
	Change     string         `json:"change,omitempty"`
	Retest     *VerdictRecord `json:"retest,omitempty"`
	Mission    Mission        `json:"mission"`
}

type LabView struct {
	Round  int           `json:"round"`
	Stage  LabStage      `json:"stage"`
	Brief  string        `json:"brief"`
	Target int           `json:"target"`
	Report *LabReport    `json:"report,omitempty"`
	Own    *Mission      `json:"own,omitempty"`
	Inbox  []Receipt     `json:"inbox,omitempty"`
	Work   []LabWorkItem `json:"work,omitempty"`
	Helper *bool         `json:"helper,omitempty"`
}

type Lab struct {
	Round        int                `json:"round"`
	Stage        LabStage           `json:"stage"`
	Brief        string             `json:"brief"`
	Target       int                `json:"target"`
	Missions     map[string]Mission `json:"missions"`
	Helpers      map[string]bool    `json:"helpers"`
	Jobs         []LabJob           `json:"jobs"`
	Retired      []Coverage         `json:"retired"`
	NextJob      int                `json:"nextJob"`
	NextStation  int                `json:"nextStation"`
	Replacements int                `json:"replacements"`
	Final        []Coverage         `json:"final,omitempty"`
}

const labStaleMessage = "阶段或任务已更新，请按最新面板操作。"

func cleanUTF16Text(val any, maxLen int) string {
	s, ok := val.(string)
	if !ok {
		return ""
	}
	if len(utf16.Encode([]rune(s))) > maxLen {
		return ""
	}
	return strings.Join(strings.Fields(strings.TrimSpace(s)), " ")
}

func toStrictInt(v any) (int, bool) {
	switch n := v.(type) {
	case int:
		return n, true
	case int64:
		return int(n), true
	case float64:
		if float64(int(n)) == n {
			return int(n), true
		}
		return 0, false
	default:
		return 0, false
	}
}

func OpenLab(previous *Lab, data map[string]any) *Lab {
	brief := cleanUTF16Text(data["brief"], 140)
	round, okRound := toStrictInt(data["round"])
	target, okTarget := toStrictInt(data["target"])
	replace, _ := data["replace"].(bool)

	prevRound := 0
	if previous != nil {
		prevRound = previous.Round
	}
	if brief == "" ||
		(previous != nil && previous.Stage != LabStageClosed) ||
		!okRound || round != prevRound+1 ||
		(previous != nil && !replace) ||
		!okTarget || (target != 1 && target != 2 && target != 3) {
		return nil
	}
	return &Lab{
		Round:       round,
		Stage:       LabStageCollect,
		Brief:       brief,
		Target:      target,
		Missions:    map[string]Mission{},
		Helpers:     map[string]bool{},
		Jobs:        []LabJob{},
		Retired:     []Coverage{},
		NextJob:     1,
		NextStation: 1,
	}
}

func LabBadgeFor(lab *Lab) *LabBadge {
	if lab == nil {
		return nil
	}
	return &LabBadge{Round: lab.Round, Stage: lab.Stage}
}

func LabActive(lab *Lab) bool {
	return lab != nil && lab.Stage != LabStageClosed
}

func LabCoverage(lab *Lab, online map[string]bool) []Coverage {
	if len(lab.Final) > 0 || lab.Stage == LabStageClosed && lab.Final != nil {
		out := make([]Coverage, len(lab.Final))
		copy(out, lab.Final)
		return out
	}
	rows := make(map[string]*Coverage, len(lab.Missions))
	for id, m := range lab.Missions {
		rows[id] = &Coverage{Number: m.Number}
	}
	for _, job := range lab.Jobs {
		r, ok := rows[job.Owner]
		if !ok {
			continue
		}
		r.Assigned++
		if job.Trial == nil {
			if !online[job.Tester] {
				r.Stranded++
			}
			continue
		}
		r.Received++
		if job.Trial.Verdict == "stuck" {
			r.Blocked++
		}
		if job.Change != "" {
			r.Changed++
		}
		if job.Retest != nil {
			r.Repeated++
			if job.Retest.Verdict == "done" {
				r.Resolved++
			}
		}
	}
	out := make([]Coverage, 0, len(rows)+len(lab.Retired))
	for _, r := range rows {
		out = append(out, *r)
	}
	out = append(out, lab.Retired...)
	sort.Slice(out, func(i, j int) bool { return out[i].Number < out[j].Number })
	return out
}

func cloneVerdict(v *VerdictRecord) *VerdictRecord {
	if v == nil {
		return nil
	}
	cp := *v
	return &cp
}

func jobToReceipt(job LabJob) Receipt {
	return Receipt{
		ID:         job.ID,
		TesterLeft: job.Tester == "",
		Trial:      cloneVerdict(job.Trial),
		Change:     job.Change,
		Retest:     cloneVerdict(job.Retest),
	}
}

func ProjectLab(lab *Lab, actor string, isHost bool, online map[string]bool) *LabView {
	if lab == nil {
		return nil
	}
	view := &LabView{
		Round:  lab.Round,
		Stage:  lab.Stage,
		Brief:  lab.Brief,
		Target: lab.Target,
	}
	if isHost {
		onlineMissions := 0
		for id := range lab.Missions {
			if online[id] {
				onlineMissions++
			}
		}
		onlineHelpers := 0
		for id := range lab.Helpers {
			if online[id] {
				onlineHelpers++
			}
		}
		view.Report = &LabReport{
			Rows:         LabCoverage(lab, online),
			Online:       onlineMissions,
			Helpers:      onlineHelpers,
			Replacements: lab.Replacements,
		}
		return view
	}

	if own, ok := lab.Missions[actor]; ok {
		cp := own
		view.Own = &cp
	}
	isHelper := lab.Helpers[actor]
	view.Helper = &isHelper
	view.Work = []LabWorkItem{}
	view.Inbox = []Receipt{}
	for _, job := range lab.Jobs {
		if job.Tester == actor {
			if m, ok := lab.Missions[job.Owner]; ok {
				r := jobToReceipt(job)
				view.Work = append(view.Work, LabWorkItem{
					ID:         r.ID,
					TesterLeft: r.TesterLeft,
					Trial:      r.Trial,
					Change:     r.Change,
					Retest:     r.Retest,
					Mission:    m,
				})
			}
		}
		if job.Owner == actor && job.Trial != nil && (lab.Stage == LabStageRepair || lab.Stage == LabStageClosed) {
			view.Inbox = append(view.Inbox, jobToReceipt(job))
		}
	}
	return view
}

func cryptoRandInt(max int) int {
	if max <= 1 {
		return 0
	}
	n, err := rand.Int(rand.Reader, big.NewInt(int64(max)))
	if err != nil {
		return 0
	}
	return int(n.Int64())
}

func dispatchLab(lab *Lab, online map[string]bool) string {
	ids := make([]string, 0, len(lab.Missions))
	for id := range lab.Missions {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	if len(ids) <= lab.Target {
		return "每份作品需要不同的体验者，报名数必须大于目标人数。"
	}
	for _, id := range ids {
		if !online[id] {
			return "有报名者离线，请等候其重连或退出后发放。"
		}
	}
	for i := len(ids) - 1; i > 0; i-- {
		j := cryptoRandInt(i + 1)
		ids[i], ids[j] = ids[j], ids[i]
	}
	for i, owner := range ids {
		for offset := 1; offset <= lab.Target; offset++ {
			lab.Jobs = append(lab.Jobs, LabJob{
				ID:     lab.NextJob,
				Owner:  owner,
				Tester: ids[(i+offset)%len(ids)],
			})
			lab.NextJob++
		}
	}
	lab.Stage = LabStageTrial
	return ""
}

func rescueLab(lab *Lab, online map[string]bool) int {
	load := make(map[string]int)
	paired := make(map[string]map[string]bool)
	counts := make(map[string]int)

	// Deterministic candidate order: online helpers first, then online mission owners
	candidates := make([]string, 0, len(lab.Helpers)+len(lab.Missions))
	helperIDs := make([]string, 0, len(lab.Helpers))
	for id := range lab.Helpers {
		helperIDs = append(helperIDs, id)
	}
	sort.Strings(helperIDs)
	for _, id := range helperIDs {
		if online[id] {
			if _, exists := load[id]; !exists {
				load[id] = 0
				candidates = append(candidates, id)
			}
		}
	}
	missionIDs := make([]string, 0, len(lab.Missions))
	for id := range lab.Missions {
		missionIDs = append(missionIDs, id)
	}
	sort.Strings(missionIDs)
	for _, id := range missionIDs {
		paired[id] = map[string]bool{id: true}
		if online[id] {
			if _, exists := load[id]; !exists {
				load[id] = 0
				candidates = append(candidates, id)
			}
		}
	}

	for _, j := range lab.Jobs {
		if paired[j.Owner] != nil && j.Tester != "" {
			paired[j.Owner][j.Tester] = true
		}
		if _, ok := load[j.Tester]; ok {
			load[j.Tester]++
		}
		if j.Trial != nil || online[j.Tester] {
			counts[j.Owner]++
		}
	}

	waitingIdx := make([]int, 0)
	for idx := range lab.Jobs {
		j := &lab.Jobs[idx]
		if j.Trial == nil && !online[j.Tester] {
			waitingIdx = append(waitingIdx, idx)
		}
	}
	sort.SliceStable(waitingIdx, func(a, b int) bool {
		return counts[lab.Jobs[waitingIdx[a]].Owner] < counts[lab.Jobs[waitingIdx[b]].Owner]
	})

	changes := 0
	for _, idx := range waitingIdx {
		j := &lab.Jobs[idx]
		used := paired[j.Owner]
		if used == nil {
			continue
		}
		selected := ""
		best := lab.Target + 1
		for _, id := range candidates {
			cnt := load[id]
			if cnt < best && !used[id] {
				selected = id
				best = cnt
			}
		}
		if selected == "" {
			continue
		}
		used[selected] = true
		load[selected] = best + 1
		j.Tester = selected
		j.ID = lab.NextJob
		lab.NextJob++
		changes++
	}
	lab.Replacements += changes
	return changes
}

func LabHostAction(lab *Lab, action string, online map[string]bool) string {
	if action == "close" && LabActive(lab) {
		lab.Final = LabCoverage(lab, online)
		lab.Stage = LabStageClosed
		return ""
	}
	if lab.Stage == LabStageCollect && action == "dispatch" {
		return dispatchLab(lab, online)
	}
	if lab.Stage == LabStageTrial {
		if action == "rescue" {
			if rescueLab(lab, online) > 0 {
				return ""
			}
			return "暂无可补位的体验者，请邀请旁听者加入。"
		}
		if action == "reveal" {
			lab.Stage = LabStageRepair
			return ""
		}
	}
	return labStaleMessage
}

func LabParticipantAction(lab *Lab, actor string, action string, data map[string]any) string {
	if action == "enroll" && lab.Stage == LabStageCollect {
		station := cleanUTF16Text(data["station"], 50)
		goal := cleanUTF16Text(data["goal"], 140)
		expected := cleanUTF16Text(data["expected"], 140)
		if station == "" || goal == "" || expected == "" {
			return "请完整填写展位、体验任务和预期结果。"
		}
		for id, m := range lab.Missions {
			if id != actor && strings.EqualFold(m.Station, station) {
				return "展位名称已存在，请换一个。"
			}
		}
		num := lab.NextStation
		if existing, ok := lab.Missions[actor]; ok {
			num = existing.Number
		} else {
			lab.NextStation++
		}
		lab.Missions[actor] = Mission{
			Number:   num,
			Station:  station,
			Goal:     goal,
			Expected: expected,
		}
		return ""
	}
	if action == "withdraw" && lab.Stage == LabStageCollect {
		delete(lab.Missions, actor)
		return ""
	}
	if action == "help" && lab.Stage == LabStageTrial {
		if _, enrolled := lab.Missions[actor]; !enrolled {
			lab.Helpers[actor] = true
			return ""
		}
	}

	jobID, ok := toStrictInt(data["job"])
	if !ok {
		return labStaleMessage
	}
	var job *LabJob
	for i := range lab.Jobs {
		if lab.Jobs[i].ID == jobID {
			job = &lab.Jobs[i]
			break
		}
	}
	if job == nil {
		return labStaleMessage
	}

	if action == "change" &&
		lab.Stage == LabStageRepair &&
		job.Tester != "" &&
		job.Owner == actor &&
		job.Trial != nil &&
		job.Trial.Verdict == "stuck" &&
		job.Change == "" {
		note := cleanUTF16Text(data["change"], 240)
		if note == "" {
			return "请写明实际改动和复验方法。"
		}
		job.Change = note
		return ""
	}

	if job.Tester != actor {
		return labStaleMessage
	}
	observation := cleanUTF16Text(data["observation"], 240)
	verdict, _ := data["verdict"].(string)
	if observation == "" || (verdict != "done" && verdict != "stuck") {
		return "请记录观察到的结果和关键操作。"
	}
	if action == "record" && lab.Stage == LabStageTrial && job.Trial == nil {
		job.Trial = &VerdictRecord{Verdict: verdict, Observation: observation}
		return ""
	}
	if action == "repeat" && lab.Stage == LabStageRepair && job.Change != "" && job.Retest == nil {
		job.Retest = &VerdictRecord{Verdict: verdict, Observation: observation}
		return ""
	}
	return labStaleMessage
}

func ForgetLabMember(lab *Lab, actor string) {
	if lab == nil {
		return
	}
	delete(lab.Helpers, actor)
	if own, ok := lab.Missions[actor]; ok {
		if lab.Stage == LabStageTrial || lab.Stage == LabStageRepair {
			covs := LabCoverage(lab, map[string]bool{})
			for _, r := range covs {
				if r.Number == own.Number {
					r.Withdrawn = true
					r.Stranded = 0
					lab.Retired = append(lab.Retired, r)
					break
				}
			}
		}
		delete(lab.Missions, actor)
		filtered := lab.Jobs[:0]
		for _, j := range lab.Jobs {
			if j.Owner != actor {
				filtered = append(filtered, j)
			}
		}
		lab.Jobs = filtered
	}
	for i := range lab.Jobs {
		if lab.Jobs[i].Tester == actor {
			lab.Jobs[i].Tester = ""
			if lab.Jobs[i].Trial != nil {
				lab.Jobs[i].Trial = &VerdictRecord{
					Verdict:     lab.Jobs[i].Trial.Verdict,
					Observation: "体验者已离场，内容已移除。",
				}
			}
			if lab.Jobs[i].Retest != nil {
				lab.Jobs[i].Retest = &VerdictRecord{
					Verdict:     lab.Jobs[i].Retest.Verdict,
					Observation: "体验者已离场，内容已移除。",
				}
			}
		}
	}
}
