package meetup

import "encoding/json"

type PeerStage string

const (
	PeerStageFirst   PeerStage = "first"
	PeerStageDiscuss PeerStage = "discuss"
	PeerStageSecond  PeerStage = "second"
	PeerStageReveal  PeerStage = "reveal"

	MaxPeerRounds    = 12
	MinPeerResponses = 3
)

type PeerDraft struct {
	Prompt  string   `json:"prompt"`
	Options []string `json:"options"`
}

type PeerRound struct {
	ID      int       `json:"id"`
	Prompt  string    `json:"prompt"`
	Options []string  `json:"options"`
	Stage   PeerStage `json:"stage"`
	First   []int     `json:"first"`
	Second  []int     `json:"second"`
	Closed  bool      `json:"closed"`
}

type PeerComparison struct {
	First  []int `json:"first"`
	Second []int `json:"second"`
}

type PeerView struct {
	ID            int             `json:"id"`
	Prompt        string          `json:"prompt"`
	Options       []string        `json:"options"`
	Stage         PeerStage       `json:"stage"`
	HasComparison bool            `json:"-"`
	Comparison    *PeerComparison `json:"-"`
}

func (v PeerView) MarshalJSON() ([]byte, error) {
	if v.HasComparison {
		return json.Marshal(struct {
			ID         int             `json:"id"`
			Prompt     string          `json:"prompt"`
			Options    []string        `json:"options"`
			Stage      PeerStage       `json:"stage"`
			Comparison *PeerComparison `json:"comparison"`
		}{
			ID:         v.ID,
			Prompt:     v.Prompt,
			Options:    v.Options,
			Stage:      v.Stage,
			Comparison: v.Comparison,
		})
	}
	return json.Marshal(struct {
		ID      int       `json:"id"`
		Prompt  string    `json:"prompt"`
		Options []string  `json:"options"`
		Stage   PeerStage `json:"stage"`
	}{
		ID:      v.ID,
		Prompt:  v.Prompt,
		Options: v.Options,
		Stage:   v.Stage,
	})
}

type PeerTotals struct {
	ID     int `json:"id"`
	First  int `json:"first"`
	Second int `json:"second"`
}

type PeerStats struct {
	Next    int         `json:"next"`
	Current *PeerTotals `json:"current"`
	History []PeerView  `json:"history"`
}

func ParsePeerDraft(raw any) *PeerDraft {
	m, ok := raw.(map[string]any)
	if !ok || m == nil {
		return nil
	}
	prompt := cleanUTF16Text(m["prompt"], 140)
	rawOpts, ok := m["options"].([]any)
	if prompt == "" || !ok || len(rawOpts) < 2 || len(rawOpts) > 4 {
		return nil
	}
	options := make([]string, 0, len(rawOpts))
	seen := make(map[string]bool, len(rawOpts))
	for _, item := range rawOpts {
		label := cleanUTF16Text(item, 60)
		if label == "" || seen[label] {
			return nil
		}
		seen[label] = true
		options = append(options, label)
	}
	return &PeerDraft{Prompt: prompt, Options: options}
}

func CurrentPeer(rounds []PeerRound) *PeerRound {
	if len(rounds) == 0 {
		return nil
	}
	last := &rounds[len(rounds)-1]
	if last.Closed {
		return nil
	}
	return last
}

func PeerTotalsFor(round *PeerRound) PeerTotals {
	sum := func(vals []int) int {
		t := 0
		for _, v := range vals {
			t += v
		}
		return t
	}
	return PeerTotals{
		ID:     round.ID,
		First:  sum(round.First),
		Second: sum(round.Second),
	}
}

func PeerViewFor(round *PeerRound) *PeerView {
	if round == nil {
		return nil
	}
	opts := make([]string, len(round.Options))
	copy(opts, round.Options)
	view := &PeerView{
		ID:      round.ID,
		Prompt:  round.Prompt,
		Options: opts,
		Stage:   round.Stage,
	}
	if round.Stage == PeerStageReveal {
		view.HasComparison = true
		counts := PeerTotalsFor(round)
		if counts.First >= MinPeerResponses && counts.Second >= MinPeerResponses {
			f := make([]int, len(round.First))
			s := make([]int, len(round.Second))
			copy(f, round.First)
			copy(s, round.Second)
			view.Comparison = &PeerComparison{First: f, Second: s}
		}
	}
	return view
}

func AdvancePeer(rounds *[]PeerRound, action string, payload map[string]any) string {
	active := CurrentPeer(*rounds)
	if action == "start" {
		id, okID := toStrictInt(payload["id"])
		if active != nil || !okID || id != len(*rounds)+1 {
			return "题次已更新，请重新打开面板。"
		}
		if len(*rounds) >= MaxPeerRounds {
			return "本场已达到 12 题上限。"
		}
		draft := ParsePeerDraft(payload["draft"])
		if draft == nil {
			return "请填写问题和 2 到 4 个不重复的选项。"
		}
		*rounds = append(*rounds, PeerRound{
			ID:      len(*rounds) + 1,
			Prompt:  draft.Prompt,
			Options: draft.Options,
			Stage:   PeerStageFirst,
			First:   make([]int, len(draft.Options)),
			Second:  make([]int, len(draft.Options)),
			Closed:  false,
		})
		return ""
	}

	id, okID := toStrictInt(payload["id"])
	stage, _ := payload["stage"].(string)
	if active == nil || !okID || id != active.ID || PeerStage(stage) != active.Stage {
		return "当前阶段已切换，请查看最新进度。"
	}
	if action == "stop" {
		active.Closed = true
		return ""
	}
	switch active.Stage {
	case PeerStageFirst:
		active.Stage = PeerStageDiscuss
	case PeerStageDiscuss:
		active.Stage = PeerStageSecond
	case PeerStageSecond:
		active.Stage = PeerStageReveal
	case PeerStageReveal:
		return "本题已经公布。"
	default:
		return "当前阶段已切换，请查看最新进度。"
	}
	return ""
}
