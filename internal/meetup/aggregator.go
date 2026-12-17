package meetup

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode"
)

type CoCreateMode string

const (
	CoCreateModeLLMStreaming    CoCreateMode = "llm_streaming"
	CoCreateModeOfflineFallback CoCreateMode = "offline_fallback"
)

type CoCreateConfig struct {
	BaseURL string `json:"baseUrl"`
	APIKey  string `json:"apiKey,omitempty"`
	Model   string `json:"model"`
}

type CoCreateConfigStatus struct {
	Configured bool   `json:"configured"`
	BaseURL    string `json:"baseUrl"`
	Model      string `json:"model"`
	HasAPIKey  bool   `json:"hasApiKey"`
}

type CoCreateSubmissionItem struct {
	PageID      string `json:"pageId"`
	PageTitle   string `json:"pageTitle"`
	UserName    string `json:"userName"`
	URL         string `json:"url"`
	Description string `json:"description"`
	UpdatedAt   int64  `json:"updatedAt"`
}

type CoCreateTag struct {
	Tag   string `json:"tag"`
	Count int    `json:"count"`
}

type CoCreateCluster struct {
	Title    string                   `json:"title"`
	Keywords []string                 `json:"keywords"`
	Summary  string                   `json:"summary"`
	Count    int                      `json:"count"`
	Items    []CoCreateSubmissionItem `json:"items"`
}

type CoCreateSummary struct {
	Mode             CoCreateMode      `json:"mode"`
	Model            string            `json:"model,omitempty"`
	FallbackReason   string            `json:"fallbackReason,omitempty"`
	GeneratedAt      int64             `json:"generatedAt"`
	TotalSubmissions int               `json:"totalSubmissions"`
	Summary          string            `json:"summary"`
	Highlights       []string          `json:"highlights"`
	Tags             []CoCreateTag     `json:"tags"`
	Clusters         []CoCreateCluster `json:"clusters"`
}

// CoCreateAggregator clusters workshop co-creation submissions via an optional
// OpenAI-compatible streaming /v1/chat/completions endpoint and silently degrades
// to deterministic local offline grouping whenever unconfigured, offline, or failing.
type CoCreateAggregator struct {
	mu      sync.RWMutex
	cfg     CoCreateConfig
	timeout time.Duration
	client  *http.Client
}

func NewCoCreateAggregator(cfg CoCreateConfig, timeout time.Duration) *CoCreateAggregator {
	if timeout <= 0 {
		timeout = 20 * time.Second
	}
	return &CoCreateAggregator{
		cfg:     normalizeCoCreateConfig(cfg),
		timeout: timeout,
		client:  &http.Client{Timeout: timeout},
	}
}

func normalizeCoCreateConfig(cfg CoCreateConfig) CoCreateConfig {
	cfg.BaseURL = strings.TrimRight(strings.TrimSpace(cfg.BaseURL), "/")
	cfg.APIKey = strings.TrimSpace(cfg.APIKey)
	cfg.Model = strings.TrimSpace(cfg.Model)
	if cfg.Model == "" {
		cfg.Model = "gpt-4o-mini"
	}
	return cfg
}

func (a *CoCreateAggregator) SetConfig(cfg CoCreateConfig) CoCreateConfigStatus {
	a.mu.Lock()
	a.cfg = normalizeCoCreateConfig(cfg)
	a.mu.Unlock()
	return a.ConfigStatus()
}

func (a *CoCreateAggregator) ConfigStatus() CoCreateConfigStatus {
	a.mu.RLock()
	cfg := a.cfg
	a.mu.RUnlock()
	return CoCreateConfigStatus{
		Configured: cfg.BaseURL != "" && cfg.APIKey != "",
		BaseURL:    cfg.BaseURL,
		Model:      cfg.Model,
		HasAPIKey:  cfg.APIKey != "",
	}
}

func CollectRoomSubmissions(room *Room) []CoCreateSubmissionItem {
	if room == nil {
		return []CoCreateSubmissionItem{}
	}
	pageTitles := make(map[string]string, len(room.Pages))
	pageOrder := make(map[string]int, len(room.Pages))
	for i, p := range room.Pages {
		title := strings.TrimSpace(p.Title)
		if title == "" {
			title = fmt.Sprintf("互动页 %d", i+1)
		}
		pageTitles[p.ID] = title
		pageOrder[p.ID] = i
	}

	items := make([]CoCreateSubmissionItem, 0)
	for _, p := range room.Participants {
		if p.Role != RoleParticipant || len(p.Works) == 0 {
			continue
		}
		for pageID, work := range p.Works {
			if strings.TrimSpace(work.Description) == "" {
				continue
			}
			title := pageTitles[pageID]
			if title == "" {
				title = pageID
			}
			items = append(items, CoCreateSubmissionItem{
				PageID:      pageID,
				PageTitle:   title,
				UserName:    p.UserName,
				URL:         work.URL,
				Description: work.Description,
				UpdatedAt:   work.UpdatedAt,
			})
		}
	}
	sort.Slice(items, func(i, j int) bool {
		oi, okI := pageOrder[items[i].PageID]
		oj, okJ := pageOrder[items[j].PageID]
		if okI && okJ && oi != oj {
			return oi < oj
		}
		if items[i].UpdatedAt != items[j].UpdatedAt {
			return items[i].UpdatedAt < items[j].UpdatedAt
		}
		return items[i].UserName < items[j].UserName
	})
	return items
}

// Aggregate always returns a valid CoCreateSummary and never surfaces upstream LLM failures as errors.
func (a *CoCreateAggregator) Aggregate(
	ctx context.Context,
	room *Room,
	onChunk func(delta string),
) CoCreateSummary {
	items := CollectRoomSubmissions(room)
	if len(items) == 0 {
		return CoCreateSummary{
			Mode:             CoCreateModeOfflineFallback,
			FallbackReason:   "no_submissions",
			GeneratedAt:      time.Now().UnixMilli(),
			TotalSubmissions: 0,
			Summary:          "暂无参与者作品提交，待提交后可生成共创聚类与亮点摘要。",
			Highlights:       []string{},
			Tags:             []CoCreateTag{},
			Clusters:         []CoCreateCluster{},
		}
	}

	a.mu.RLock()
	cfg := a.cfg
	timeout := a.timeout
	client := a.client
	a.mu.RUnlock()

	if cfg.BaseURL == "" || cfg.APIKey == "" {
		return OfflineAggregate(items, "llm_not_configured")
	}

	reqCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	summary, err := a.callStreamingLLM(reqCtx, client, cfg, room.Title, items, onChunk)
	if err != nil {
		return OfflineAggregate(items, fmt.Sprintf("upstream_fallback:%s", sanitizeFallbackReason(err)))
	}
	return summary
}

func resolveChatCompletionsEndpoint(baseURL string) string {
	trimmed := strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if strings.HasSuffix(trimmed, "/chat/completions") {
		return trimmed
	}
	if strings.HasSuffix(trimmed, "/v1") {
		return trimmed + "/chat/completions"
	}
	return trimmed + "/v1/chat/completions"
}

type llmWireSummary struct {
	Summary    string   `json:"summary"`
	Highlights []string `json:"highlights"`
	Tags       []struct {
		Tag   string `json:"tag"`
		Count int    `json:"count"`
	} `json:"tags"`
	Clusters []struct {
		Title       string   `json:"title"`
		Keywords    []string `json:"keywords"`
		Summary     string   `json:"summary"`
		ItemIndices []int    `json:"itemIndices"`
	} `json:"clusters"`
}

func (a *CoCreateAggregator) callStreamingLLM(
	ctx context.Context,
	client *http.Client,
	cfg CoCreateConfig,
	roomTitle string,
	items []CoCreateSubmissionItem,
	onChunk func(delta string),
) (CoCreateSummary, error) {
	var promptBuilder strings.Builder
	promptBuilder.WriteString("Workshop title: ")
	promptBuilder.WriteString(roomTitle)
	promptBuilder.WriteString("\nSubmissions:\n")
	for i, item := range items {
		promptBuilder.WriteString(fmt.Sprintf("[%d] (%s | %s): %s\n", i, item.PageTitle, item.UserName, item.Description))
	}
	promptBuilder.WriteString(`
Return ONLY a valid JSON object matching this schema (no markdown explanation outside JSON):
{
  "summary": "1-2 sentence synthesis of workshop submissions",
  "highlights": ["notable highlight 1", "notable highlight 2"],
  "tags": [{"tag": "keyword", "count": 2}],
  "clusters": [{"title": "Theme name", "keywords": ["k1","k2"], "summary": "brief theme summary", "itemIndices": [0, 1]}]
}`)

	reqBody := map[string]any{
		"model":       cfg.Model,
		"stream":      true,
		"temperature": 0.2,
		"messages": []map[string]string{
			{
				"role":    "system",
				"content": "You are an offline workshop facilitator assistant. Cluster participant submissions, extract concise tags, and highlight standout ideas. Always return strict JSON.",
			},
			{
				"role":    "user",
				"content": promptBuilder.String(),
			},
		},
	}
	encoded, err := json.Marshal(reqBody)
	if err != nil {
		return CoCreateSummary{}, err
	}

	endpoint := resolveChatCompletionsEndpoint(cfg.BaseURL)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(encoded))
	if err != nil {
		return CoCreateSummary{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "text/event-stream")
	req.Header.Set("Authorization", "Bearer "+cfg.APIKey)

	resp, err := client.Do(req)
	if err != nil {
		return CoCreateSummary{}, err
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return CoCreateSummary{}, fmt.Errorf("http_%d", resp.StatusCode)
	}

	var rawContent strings.Builder
	contentType := strings.ToLower(resp.Header.Get("Content-Type"))
	if strings.Contains(contentType, "application/json") && !strings.Contains(contentType, "text/event-stream") {
		// Graceful support for OpenAI-compatible gateways that ignore stream=true and return JSON.
		bodyBytes, readErr := io.ReadAll(io.LimitReader(resp.Body, 2*1024*1024))
		if readErr != nil {
			return CoCreateSummary{}, readErr
		}
		var nonStream struct {
			Choices []struct {
				Message struct {
					Content string `json:"content"`
				} `json:"message"`
			} `json:"choices"`
		}
		if err := json.Unmarshal(bodyBytes, &nonStream); err != nil || len(nonStream.Choices) == 0 {
			return CoCreateSummary{}, fmt.Errorf("invalid_json_response")
		}
		rawContent.WriteString(nonStream.Choices[0].Message.Content)
		if onChunk != nil && rawContent.Len() > 0 {
			onChunk(rawContent.String())
		}
	} else {
		scanner := bufio.NewScanner(io.LimitReader(resp.Body, 4*1024*1024))
		scanner.Buffer(make([]byte, 0, 64*1024), 512*1024)
		for scanner.Scan() {
			line := strings.TrimSpace(scanner.Text())
			if line == "" || strings.HasPrefix(line, ":") {
				continue
			}
			if !strings.HasPrefix(line, "data:") {
				continue
			}
			payload := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
			if payload == "" || payload == "[DONE]" {
				continue
			}
			var chunk struct {
				Choices []struct {
					Delta struct {
						Content string `json:"content"`
					} `json:"delta"`
					Message struct {
						Content string `json:"content"`
					} `json:"message"`
				} `json:"choices"`
			}
			if err := json.Unmarshal([]byte(payload), &chunk); err != nil {
				continue
			}
			for _, choice := range chunk.Choices {
				delta := choice.Delta.Content
				if delta == "" {
					delta = choice.Message.Content
				}
				if delta != "" {
					rawContent.WriteString(delta)
					if onChunk != nil {
						onChunk(delta)
					}
				}
			}
		}
		if err := scanner.Err(); err != nil {
			return CoCreateSummary{}, err
		}
	}

	jsonText := extractJSONObject(rawContent.String())
	if jsonText == "" {
		return CoCreateSummary{}, fmt.Errorf("empty_llm_json")
	}

	var wire llmWireSummary
	if err := json.Unmarshal([]byte(jsonText), &wire); err != nil {
		return CoCreateSummary{}, fmt.Errorf("invalid_llm_json")
	}

	clusters := make([]CoCreateCluster, 0, len(wire.Clusters))
	assigned := make(map[int]bool, len(items))
	for _, c := range wire.Clusters {
		clusterItems := make([]CoCreateSubmissionItem, 0, len(c.ItemIndices))
		for _, idx := range c.ItemIndices {
			if idx >= 0 && idx < len(items) && !assigned[idx] {
				assigned[idx] = true
				clusterItems = append(clusterItems, items[idx])
			}
		}
		if len(clusterItems) == 0 {
			continue
		}
		title := strings.TrimSpace(c.Title)
		if title == "" {
			title = "主题分组"
		}
		kws := c.Keywords
		if kws == nil {
			kws = []string{}
		}
		clusters = append(clusters, CoCreateCluster{
			Title:    title,
			Keywords: kws,
			Summary:  strings.TrimSpace(c.Summary),
			Count:    len(clusterItems),
			Items:    clusterItems,
		})
	}
	// Ensure no participant submission is dropped if the LLM omitted indices.
	var ungrouped []CoCreateSubmissionItem
	for i, item := range items {
		if !assigned[i] {
			ungrouped = append(ungrouped, item)
		}
	}
	if len(ungrouped) > 0 {
		clusters = append(clusters, CoCreateCluster{
			Title:    "其他共创作品",
			Keywords: []string{},
			Summary:  fmt.Sprintf("包含 %d 份补充提交作品。", len(ungrouped)),
			Count:    len(ungrouped),
			Items:    ungrouped,
		})
	}
	if len(clusters) == 0 {
		return CoCreateSummary{}, fmt.Errorf("no_clusters_parsed")
	}

	tags := make([]CoCreateTag, 0, len(wire.Tags))
	for _, t := range wire.Tags {
		tag := strings.TrimSpace(t.Tag)
		if tag == "" {
			continue
		}
		cnt := t.Count
		if cnt < 1 {
			cnt = 1
		}
		tags = append(tags, CoCreateTag{Tag: tag, Count: cnt})
	}
	highlights := make([]string, 0, len(wire.Highlights))
	for _, h := range wire.Highlights {
		if trimmed := strings.TrimSpace(h); trimmed != "" {
			highlights = append(highlights, trimmed)
		}
	}
	summaryText := strings.TrimSpace(wire.Summary)
	if summaryText == "" {
		summaryText = fmt.Sprintf("共收集 %d 份作品，聚为 %d 个共创主题。", len(items), len(clusters))
	}

	return CoCreateSummary{
		Mode:             CoCreateModeLLMStreaming,
		Model:            cfg.Model,
		GeneratedAt:      time.Now().UnixMilli(),
		TotalSubmissions: len(items),
		Summary:          summaryText,
		Highlights:       highlights,
		Tags:             tags,
		Clusters:         clusters,
	}, nil
}

func extractJSONObject(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	start := strings.IndexByte(trimmed, '{')
	end := strings.LastIndexByte(trimmed, '}')
	if start < 0 || end <= start {
		return ""
	}
	return trimmed[start : end+1]
}

func sanitizeFallbackReason(err error) string {
	if err == nil {
		return "unknown"
	}
	msg := err.Error()
	if strings.Contains(msg, "context deadline exceeded") || strings.Contains(msg, "Timeout") {
		return "timeout"
	}
	if strings.Contains(msg, "connection refused") || strings.Contains(msg, "no such host") {
		return "offline_or_unreachable"
	}
	if len(msg) > 48 {
		msg = msg[:48]
	}
	return msg
}

var englishStopWords = map[string]bool{
	"the": true, "and": true, "for": true, "with": true, "from": true, "that": true,
	"this": true, "into": true, "your": true, "have": true, "will": true, "about": true,
	"http": true, "https": true, "www": true, "com": true, "org": true, "net": true,
	"demo": true, "page": true, "app": true, "tool": true, "project": true,
}

var cjkStopWords = map[string]bool{
	"一个": true, "我们": true, "可以": true, "通过": true, "基于": true, "使用": true,
	"支持": true, "实现": true, "进行": true, "提供": true, "用于": true, "这个": true,
	"自己": true, "大家": true, "需要": true, "已经": true, "以及": true, "或者": true,
}

func extractKeywords(text string) []string {
	seen := make(map[string]bool)
	out := make([]string, 0)
	add := func(tok string) {
		tok = strings.TrimSpace(tok)
		if tok == "" || seen[tok] {
			return
		}
		seen[tok] = true
		out = append(out, tok)
	}

	runes := []rune(text)
	n := len(runes)
	i := 0
	for i < n {
		r := runes[i]
		if r == '#' {
			j := i + 1
			for j < n && (unicode.IsLetter(runes[j]) || unicode.IsDigit(runes[j]) || runes[j] == '-' || runes[j] == '_') {
				j++
			}
			if j > i+1 {
				add(strings.ToLower(string(runes[i+1 : j])))
			}
			i = j
			continue
		}
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || unicode.IsDigit(r) {
			j := i
			for j < n && ((runes[j] >= 'a' && runes[j] <= 'z') || (runes[j] >= 'A' && runes[j] <= 'Z') || unicode.IsDigit(runes[j]) || runes[j] == '-' || runes[j] == '_') {
				j++
			}
			word := strings.ToLower(string(runes[i:j]))
			if len(word) >= 2 && !englishStopWords[word] && !isAllDigits(word) {
				add(word)
			}
			i = j
			continue
		}
		if unicode.Is(unicode.Han, r) {
			j := i
			for j < n && unicode.Is(unicode.Han, runes[j]) {
				j++
			}
			seg := runes[i:j]
			if len(seg) >= 2 && len(seg) <= 4 {
				w := string(seg)
				if !cjkStopWords[w] {
					add(w)
				}
			} else if len(seg) > 4 {
				// Emit 2-character bigrams for deterministic local Chinese keyword matching
				for k := 0; k+2 <= len(seg); k++ {
					w := string(seg[k : k+2])
					if !cjkStopWords[w] {
						add(w)
					}
				}
			}
			i = j
			continue
		}
		i++
	}
	return out
}

func isAllDigits(s string) bool {
	for _, r := range s {
		if !unicode.IsDigit(r) {
			return false
		}
	}
	return true
}

// OfflineAggregate performs deterministic local offline keyword frequency extraction
// and submission clustering with zero network calls.
func OfflineAggregate(items []CoCreateSubmissionItem, fallbackReason string) CoCreateSummary {
	freq := make(map[string]int)
	itemTokens := make([][]string, len(items))
	authors := make(map[string]bool)

	for i, item := range items {
		authors[item.UserName] = true
		toks := extractKeywords(item.Description)
		itemTokens[i] = toks
		for _, tok := range toks {
			freq[tok]++
		}
	}

	tags := make([]CoCreateTag, 0, len(freq))
	for tok, cnt := range freq {
		tags = append(tags, CoCreateTag{Tag: tok, Count: cnt})
	}
	sort.Slice(tags, func(i, j int) bool {
		if tags[i].Count != tags[j].Count {
			return tags[i].Count > tags[j].Count
		}
		return tags[i].Tag < tags[j].Tag
	})
	if len(tags) > 10 {
		tags = tags[:10]
	}

	// Group submissions deterministically by highest-frequency discriminative keyword
	// (appears in >= 2 submissions, and < 80% of all submissions when >= 4 items so
	// ubiquitous boilerplate words don't collapse distinct topics into 1 cluster).
	groupMap := make(map[string]*CoCreateCluster)
	groupKeywords := make(map[string]map[string]int)
	maxClusterDocFreq := len(items)
	if len(items) >= 4 {
		maxClusterDocFreq = int(float64(len(items)) * 0.75)
		if maxClusterDocFreq < 2 {
			maxClusterDocFreq = 2
		}
	}

	for i, item := range items {
		bestTag := ""
		bestCount := 1
		for _, tok := range itemTokens[i] {
			cnt := freq[tok]
			if cnt < 2 || cnt > maxClusterDocFreq {
				continue
			}
			if cnt > bestCount || (cnt == bestCount && (bestTag == "" || tok < bestTag)) {
				bestTag = tok
				bestCount = cnt
			}
		}
		if bestTag == "" {
			for _, tok := range itemTokens[i] {
				cnt := freq[tok]
				if cnt > bestCount || (cnt == bestCount && cnt >= 2 && (bestTag == "" || tok < bestTag)) {
					bestTag = tok
					bestCount = cnt
				}
			}
		}

		clusterKey := item.PageTitle
		clusterTitle := item.PageTitle
		if bestTag != "" && bestCount >= 2 {
			clusterKey = "tag:" + bestTag
			clusterTitle = "主题：" + bestTag
		}

		c, exists := groupMap[clusterKey]
		if !exists {
			c = &CoCreateCluster{
				Title:    clusterTitle,
				Keywords: []string{},
				Items:    []CoCreateSubmissionItem{},
			}
			groupMap[clusterKey] = c
			groupKeywords[clusterKey] = make(map[string]int)
		}
		c.Items = append(c.Items, item)
		c.Count = len(c.Items)
		for _, tok := range itemTokens[i] {
			groupKeywords[clusterKey][tok]++
		}
	}

	clusters := make([]CoCreateCluster, 0, len(groupMap))
	for key, c := range groupMap {
		kwCounts := make([]CoCreateTag, 0, len(groupKeywords[key]))
		for kw, cnt := range groupKeywords[key] {
			kwCounts = append(kwCounts, CoCreateTag{Tag: kw, Count: cnt})
		}
		sort.Slice(kwCounts, func(i, j int) bool {
			if kwCounts[i].Count != kwCounts[j].Count {
				return kwCounts[i].Count > kwCounts[j].Count
			}
			return kwCounts[i].Tag < kwCounts[j].Tag
		})
		limit := 4
		if len(kwCounts) < limit {
			limit = len(kwCounts)
		}
		for i := 0; i < limit; i++ {
			c.Keywords = append(c.Keywords, kwCounts[i].Tag)
		}
		if len(c.Keywords) > 0 {
			c.Summary = fmt.Sprintf("包含 %d 份作品，高频关键词：%s。", c.Count, strings.Join(c.Keywords, " / "))
		} else {
			c.Summary = fmt.Sprintf("包含 %d 份作品。", c.Count)
		}
		clusters = append(clusters, *c)
	}
	sort.Slice(clusters, func(i, j int) bool {
		if clusters[i].Count != clusters[j].Count {
			return clusters[i].Count > clusters[j].Count
		}
		return clusters[i].Title < clusters[j].Title
	})

	highlights := make([]string, 0, 5)
	for i := 0; i < len(items) && i < 5; i++ {
		highlights = append(highlights, fmt.Sprintf("%s：%s", items[i].UserName, items[i].Description))
	}

	topTagsText := "无明显重复标签"
	if len(tags) > 0 {
		names := make([]string, 0, 3)
		for i := 0; i < len(tags) && i < 3; i++ {
			names = append(names, fmt.Sprintf("%s(%d)", tags[i].Tag, tags[i].Count))
		}
		topTagsText = strings.Join(names, "、")
	}

	summaryText := fmt.Sprintf(
		"本场共收集 %d 份共创作品（来自 %d 位参与者），本地离线聚类为 %d 个主题，高频焦点：%s。",
		len(items),
		len(authors),
		len(clusters),
		topTagsText,
	)

	return CoCreateSummary{
		Mode:             CoCreateModeOfflineFallback,
		FallbackReason:   fallbackReason,
		GeneratedAt:      time.Now().UnixMilli(),
		TotalSubmissions: len(items),
		Summary:          summaryText,
		Highlights:       highlights,
		Tags:             tags,
		Clusters:         clusters,
	}
}
