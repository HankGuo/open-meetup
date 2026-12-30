package meetup

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"log"
	"math"
	"net"
	"net/http"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/pocketbase/pocketbase/apis"
	"github.com/pocketbase/pocketbase/core"
)

// Service wires PocketBase SQLite storage, RoomManager, SSE RealtimeBroker,
// AssetStorage, CoCreateAggregator, Report export, and embedded SPA routes.
type Service struct {
	App         core.App
	Config      Config
	Rooms       *RoomManager
	Broker      *RealtimeBroker
	Assets      *AssetStorage
	Aggregator  *CoCreateAggregator
	RateLimiter *RateLimiter
	FrontendFS  fs.FS

	bgMu     sync.Mutex
	bgCancel context.CancelFunc
	bgDone   chan struct{}
}

func NewService(app core.App, cfg Config, frontendFS fs.FS) (*Service, error) {
	store, err := NewPocketBaseRoomStore(app)
	if err != nil {
		return nil, err
	}
	assets := NewAssetStorage(filepath.Join(app.DataDir(), "meetup_uploads"))
	rooms, err := NewRoomManager(cfg, store, assets)
	if err != nil {
		return nil, err
	}
	if err := rooms.PruneOrphanUploads(); err != nil {
		log.Printf("upload orphan cleanup requires attention: %v", err)
	}
	agg := NewCoCreateAggregator(CoCreateConfig{
		BaseURL: cfg.LLMBaseURL,
		APIKey:  cfg.LLMAPIKey,
		Model:   cfg.LLMModel,
	}, cfg.LLMTimeout)

	return &Service{
		App:         app,
		Config:      cfg,
		Rooms:       rooms,
		Broker:      NewRealtimeBroker(),
		Assets:      assets,
		Aggregator:  agg,
		RateLimiter: NewRateLimiter(),
		FrontendFS:  frontendFS,
	}, nil
}

// Attach binds all Open Meetup routes and lifecycle hooks onto a PocketBase app.
func Attach(app core.App, cfg *Config, frontendFS fs.FS) {
	var svc *Service

	app.OnServe().BindFunc(func(se *core.ServeEvent) error {
		// Skip PocketBase's first-run interactive superuser installer popup in LAN workshop mode.
		se.InstallerFunc = nil

		resolvedCfg := DefaultConfigFromEnv()
		if cfg != nil {
			resolvedCfg = *cfg
		}
		if se.Server != nil {
			if err := validateServeSecurity(resolvedCfg, se.Server.Addr); err != nil {
				return err
			}
		}

		var err error
		svc, err = NewService(se.App, resolvedCfg, frontendFS)
		if err != nil {
			return err
		}
		svc.RegisterRoutes(se)
		svc.StartBackgroundTasks()

		if se.Server != nil && se.Server.Addr != "" {
			printStartupBanner(se.Server.Addr, resolvedCfg, svc.Aggregator.ConfigStatus(), svc.Rooms.GetActiveRoomCount())
		}
		return se.Next()
	})

	app.OnTerminate().BindFunc(func(te *core.TerminateEvent) error {
		if svc != nil {
			svc.Shutdown()
		}
		return te.Next()
	})
}

func (s *Service) StartBackgroundTasks() {
	s.bgMu.Lock()
	defer s.bgMu.Unlock()
	if s.bgCancel != nil {
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	s.bgCancel = cancel
	s.bgDone = done

	interval := s.Config.RoomCleanupInterval
	if interval <= 0 {
		interval = 30 * time.Second
	}
	go func() {
		defer close(done)
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				cleanup := s.Rooms.CleanupExpired(time.Now())
				for _, err := range cleanup.Errors {
					log.Printf("room cleanup persistence error: %v", err)
				}
				if len(cleanup.RemovedParticipants) > 0 && len(cleanup.ClosedRooms) == 0 {
					s.broadcastRoomState()
				}
				if len(cleanup.ClosedRooms) > 0 {
					for _, reason := range cleanup.ClosedRooms {
						s.Broker.BroadcastRoom("room:closed", map[string]any{"reason": reason})
					}
					s.Broker.ClearRoom()
				}
			}
		}
	}()
}

func (s *Service) Shutdown() {
	s.bgMu.Lock()
	cancel := s.bgCancel
	done := s.bgDone
	s.bgCancel = nil
	s.bgDone = nil
	s.bgMu.Unlock()

	if cancel != nil {
		cancel()
	}
	if done != nil {
		<-done
	}
	s.Broker.CloseAll()
}

func (s *Service) RegisterRoutes(se *core.ServeEvent) {
	se.Router.BindFunc(func(e *core.RequestEvent) error {
		path := e.Request.URL.Path
		if path == "/_/" || strings.HasPrefix(path, "/_/") {
			return e.NotFoundError("Not found", nil)
		}
		if strings.HasPrefix(path, "/api/") {
			if !isMeetupAPIPath(path) {
				return e.NotFoundError("Not found", nil)
			}
			if !requestOriginAllowed(e.Request) {
				return e.JSON(http.StatusForbidden, map[string]any{"error": "Cross-origin requests are not allowed"})
			}
			if requiresJSONBody(e.Request) && !isJSONContentType(e.Request.Header.Get("Content-Type")) {
				return e.JSON(http.StatusUnsupportedMediaType, map[string]any{"error": "Content-Type must be application/json"})
			}
		}
		h := e.Response.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "SAMEORIGIN")
		h.Set("Referrer-Policy", "strict-origin-when-cross-origin")
		return e.Next()
	})

	// Health & Room Discovery
	se.Router.GET("/health", s.handleHealth)
	se.Router.GET("/api/room/current", s.handleCurrentRoom)
	se.Router.POST("/api/room/ticket-check", s.handleTicketCheck)

	// Image & Template Asset Uploads
	se.Router.POST("/api/uploads/image", s.handleUploadImage)
	se.Router.POST("/api/uploads/template-asset", s.handleUploadTemplateAsset)
	se.Router.GET("/uploads/{roomId}/{fileName}", s.handleServeUpload)

	// Realtime SSE & RPC Action Dispatch
	se.Router.GET("/api/realtime/events", s.handleRealtimeSSE)
	se.Router.POST("/api/rpc/{action}", s.handleRPC)

	// Task 4.2: Pluggable Async CoCreateAggregator (BYOK LLM Streaming + Silent Offline Fallback)
	se.Router.GET("/api/cocreate/config", s.handleCoCreateConfigGet)
	se.Router.POST("/api/cocreate/config", s.handleCoCreateConfigPost)
	se.Router.POST("/api/cocreate/aggregate", s.handleCoCreateAggregate)
	se.Router.GET("/api/cocreate/summary", s.handleCoCreateSummary)

	// Task 4.3: One-Click Co-Creation Outcome Report Export (Markdown + Self-Contained HTML)
	se.Router.GET("/api/rooms/{code}/report.md", s.handleReportMarkdown)
	se.Router.GET("/api/rooms/{code}/report.html", s.handleReportHTML)

	// Embedded React SPA
	if s.FrontendFS != nil {
		staticHandler := apis.Static(s.FrontendFS, true)
		se.Router.GET("/{path...}", func(e *core.RequestEvent) error {
			p := e.Request.URL.Path
			if strings.HasPrefix(p, "/api/") || strings.HasPrefix(p, "/uploads/") || p == "/health" {
				return e.NotFoundError("Not found", nil)
			}
			e.Response.Header().Set("Cache-Control", staticCacheControl(p))
			return staticHandler(e)
		})
	}
}

func staticCacheControl(requestPath string) string {
	if strings.HasPrefix(requestPath, "/assets/") {
		return "public, max-age=31536000, immutable"
	}
	return "no-cache"
}

func (s *Service) handleHealth(e *core.RequestEvent) error {
	return e.JSON(http.StatusOK, map[string]any{
		"status":               "ok",
		"storageDegraded":      s.Rooms.StorageDegraded(),
		"engine":               "pocketbase-go",
		"activeRooms":          s.Rooms.GetActiveRoomCount(),
		"activeClients":        s.Broker.ActiveClientCount(),
		"disconnectGraceMs":    s.Config.DisconnectGrace.Milliseconds(),
		"socketPingIntervalMs": 10000,
		"socketPingTimeoutMs":  10000,
		"llmConfigured":        s.Aggregator.ConfigStatus().Configured,
		"lanUrls":              lanURLsForRequest(e.Request),
	})
}

func lanURLsForRequest(r *http.Request) []string {
	_, port, err := net.SplitHostPort(r.Host)
	if err != nil || port == "" {
		port = "80"
	}
	scheme := "http"
	if r.TLS != nil {
		scheme = "https"
	}
	ips := getLanIPv4Addresses()
	urls := make([]string, 0, len(ips))
	for _, ip := range ips {
		urls = append(urls, fmt.Sprintf("%s://%s:%s", scheme, ip, port))
	}
	return urls
}

func (s *Service) handleCurrentRoom(e *core.RequestEvent) error {
	return e.JSON(http.StatusOK, s.Rooms.GetActiveRoomSummary())
}

func (s *Service) handleTicketCheck(e *core.RequestEvent) error {
	ip := e.RealIP()
	if !s.RateLimiter.Allow("ticket:"+ip, s.Config.TicketCheckRateLimitWindow, s.Config.TicketCheckRateLimitMax) {
		return e.JSON(http.StatusTooManyRequests, map[string]any{
			"valid": false,
			"error": "Too many requests. Please retry later.",
		})
	}
	var body struct {
		Ticket string `json:"ticket"`
	}
	if err := json.NewDecoder(io.LimitReader(e.Request.Body, 64*1024)).Decode(&body); err != nil {
		return e.JSON(http.StatusBadRequest, map[string]any{
			"valid": false,
			"error": "Ticket is required.",
		})
	}
	if strings.TrimSpace(body.Ticket) == "" {
		return e.JSON(http.StatusBadRequest, map[string]any{
			"valid": false,
			"error": "Ticket is required.",
		})
	}
	if !s.Rooms.CheckTicket(body.Ticket) {
		return e.JSON(http.StatusOK, map[string]any{
			"valid": false,
			"error": "Ticket invalid or room unavailable.",
		})
	}
	return e.JSON(http.StatusOK, map[string]any{"valid": true})
}

func (s *Service) handleUploadImage(e *core.RequestEvent) error {
	ticket := normalizeTicket(e.Request.Header.Get("X-Open-Meetup-Ticket"))
	if ticket == "" {
		return e.JSON(http.StatusBadRequest, map[string]any{"error": "Ticket is required."})
	}
	pageID := strings.TrimSpace(e.Request.Header.Get("X-Open-Meetup-Page-Id"))
	if pageID == "" {
		return e.JSON(http.StatusBadRequest, map[string]any{"error": "Page ID is required."})
	}
	key := fmt.Sprintf("img:%s:%s", e.RealIP(), ticket)
	if !s.RateLimiter.Allow(key, s.Config.ImageUploadRateLimitWindow, s.Config.ImageUploadRateLimitMax) {
		return e.JSON(http.StatusTooManyRequests, map[string]any{"error": "Too many image uploads. Please retry later."})
	}
	mimeType := NormalizeImageMimeType(e.Request.Header.Get("Content-Type"))
	if !strings.HasPrefix(mimeType, "image/") {
		return e.JSON(http.StatusBadRequest, map[string]any{"error": "Only image upload is supported."})
	}
	data, err := io.ReadAll(io.LimitReader(e.Request.Body, s.Config.MaxImageUploadBytes+1))
	if err != nil {
		return e.JSON(http.StatusBadRequest, map[string]any{"error": "Failed to read image payload."})
	}
	if len(data) == 0 {
		return e.JSON(http.StatusBadRequest, map[string]any{"error": "Image payload is empty."})
	}
	if int64(len(data)) > s.Config.MaxImageUploadBytes {
		return e.JSON(http.StatusRequestEntityTooLarge, map[string]any{"error": "Image exceeds maximum size."})
	}

	res := s.Rooms.UploadImageByTicket(ticket, mimeType, data, pageID)
	if !res.Success {
		status := http.StatusBadRequest
		if res.Error != nil && res.Error.Code == ErrNotAuthorized {
			status = http.StatusForbidden
		}
		return e.JSON(status, map[string]any{"error": res.Error.Message, "code": res.Error.Code})
	}
	return e.JSON(http.StatusOK, res.Data)
}

func (s *Service) handleUploadTemplateAsset(e *core.RequestEvent) error {
	ticket := normalizeTicket(e.Request.Header.Get("X-Open-Meetup-Ticket"))
	if ticket == "" {
		return e.JSON(http.StatusBadRequest, map[string]any{"error": "Ticket is required."})
	}
	key := fmt.Sprintf("tpl:%s:%s", e.RealIP(), ticket)
	if !s.RateLimiter.Allow(key, s.Config.ImageUploadRateLimitWindow, s.Config.ImageUploadRateLimitMax) {
		return e.JSON(http.StatusTooManyRequests, map[string]any{"error": "Too many template asset uploads. Please retry later."})
	}
	mimeType := NormalizeImageMimeType(e.Request.Header.Get("Content-Type"))
	if !strings.HasPrefix(mimeType, "image/") {
		return e.JSON(http.StatusBadRequest, map[string]any{"error": "Only image upload is supported."})
	}
	data, err := io.ReadAll(io.LimitReader(e.Request.Body, s.Config.MaxImageUploadBytes+1))
	if err != nil || len(data) == 0 {
		return e.JSON(http.StatusBadRequest, map[string]any{"error": "Image payload is empty."})
	}
	if int64(len(data)) > s.Config.MaxImageUploadBytes {
		return e.JSON(http.StatusRequestEntityTooLarge, map[string]any{"error": "Image exceeds maximum size."})
	}

	res := s.Rooms.UploadTemplateAsset(ticket, mimeType, data)
	if !res.Success {
		status := http.StatusBadRequest
		if res.Error != nil && res.Error.Code == ErrNotAuthorized {
			status = http.StatusForbidden
		}
		return e.JSON(status, map[string]any{"error": res.Error.Message, "code": res.Error.Code})
	}
	return e.JSON(http.StatusOK, res.Data)
}

func (s *Service) handleServeUpload(e *core.RequestEvent) error {
	roomID := SanitizeUploadRoomID(e.Request.PathValue("roomId"))
	fileName := SanitizeUploadFileName(e.Request.PathValue("fileName"))
	if roomID == "" || fileName == "" || s.Rooms.ActiveRoomID() != roomID {
		return e.JSON(http.StatusNotFound, map[string]any{"error": "Asset not found"})
	}
	asset, err := s.Assets.GetObject(roomID, fileName)
	if err != nil {
		return e.JSON(http.StatusInternalServerError, map[string]any{"error": "Failed to load asset"})
	}
	if asset == nil {
		return e.JSON(http.StatusNotFound, map[string]any{"error": "Asset not found"})
	}
	h := e.Response.Header()
	h.Set("Content-Security-Policy", "sandbox")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Cache-Control", "private, no-store")
	if asset.ContentType == "image/svg+xml" {
		h.Set("Content-Disposition", "attachment")
	}
	return e.Blob(http.StatusOK, asset.ContentType, asset.Data)
}

func (s *Service) handleRealtimeSSE(e *core.RequestEvent) error {
	clientID := strings.TrimSpace(e.Request.URL.Query().Get("clientId"))
	if clientID == "" || len(clientID) > 128 {
		clientID = uuid.NewString()
	}

	// Disable server write deadline for this long-lived SSE stream.
	rc := http.NewResponseController(e.Response)
	_ = rc.SetWriteDeadline(time.Time{})

	h := e.Response.Header()
	h.Set("Content-Type", "text/event-stream")
	h.Set("Cache-Control", "no-cache, no-transform")
	h.Set("Connection", "keep-alive")
	h.Set("X-Accel-Buffering", "no")
	e.Response.WriteHeader(http.StatusOK)

	ch, unregister := s.Broker.Register(clientID)
	defer func() {
		if unregister() {
			s.Rooms.OnClientDisconnected(clientID)
		}
	}()

	initPayload, _ := json.Marshal(map[string]string{"clientId": clientID})
	_, _ = fmt.Fprintf(e.Response, "event: connected\ndata: %s\n\n", string(initPayload))
	_ = rc.Flush()

	heartbeat := time.NewTicker(15 * time.Second)
	defer heartbeat.Stop()

	ctx := e.Request.Context()
	for {
		select {
		case <-ctx.Done():
			return nil
		case msg, ok := <-ch:
			if !ok {
				return nil
			}
			if _, err := io.WriteString(e.Response, FormatSSE(msg)); err != nil {
				return nil
			}
			if err := rc.Flush(); err != nil {
				return nil
			}
		case <-heartbeat.C:
			if _, err := io.WriteString(e.Response, ": ping\n\n"); err != nil {
				return nil
			}
			if err := rc.Flush(); err != nil {
				return nil
			}
		}
	}
}

func (s *Service) handleRPC(e *core.RequestEvent) error {
	action := strings.TrimSpace(e.Request.PathValue("action"))
	clientID := strings.TrimSpace(e.Request.Header.Get("X-Open-Meetup-Client-Id"))
	identity := Identity{
		UserID:    strings.TrimSpace(e.Request.Header.Get("X-Open-Meetup-User-Id")),
		SessionID: strings.TrimSpace(e.Request.Header.Get("X-Open-Meetup-Session-Id")),
	}

	rateKey := clientID
	if rateKey == "" {
		rateKey = e.RealIP()
	}
	if !s.RateLimiter.Allow("rpc:"+rateKey, s.Config.RPCEventRateLimitWindow, s.Config.RPCEventRateLimitMax) {
		if clientID != "" {
			s.Broker.SendToClient(clientID, "rate:limited", map[string]int64{
				"windowMs": s.Config.RPCEventRateLimitWindow.Milliseconds(),
			})
		}
		return e.JSON(http.StatusOK, Fail("操作过于频繁，请稍后再试", ErrRateLimited))
	}

	maxBody := int64(s.Config.MaxPageContentCanvasBytes + 2*1024*1024)
	if maxBody < 2*1024*1024 {
		maxBody = 2 * 1024 * 1024
	}
	if maxBody > maxRPCJSONBodyBytes {
		maxBody = maxRPCJSONBodyBytes
	}
	if e.Request.ContentLength > maxBody {
		return e.JSON(http.StatusRequestEntityTooLarge, Fail("请求数据超过大小限制", ErrBadRequest))
	}
	rawBody, err := io.ReadAll(io.LimitReader(e.Request.Body, maxBody+1))
	if err != nil {
		return e.JSON(http.StatusOK, Fail("无法读取请求数据", ErrBadRequest))
	}
	if e.Request.ContentLength >= 0 && int64(len(rawBody)) != e.Request.ContentLength {
		return e.JSON(http.StatusBadRequest, Fail("请求数据不完整，请重试", ErrBadRequest))
	}
	if int64(len(rawBody)) > maxBody {
		return e.JSON(http.StatusRequestEntityTooLarge, Fail("请求数据超过大小限制", ErrBadRequest))
	}
	payload := map[string]any{}
	if len(strings.TrimSpace(string(rawBody))) > 0 {
		if err := json.Unmarshal(rawBody, &payload); err != nil {
			return e.JSON(http.StatusOK, Fail("请求格式不合法", ErrBadRequest))
		}
	}

	if (action == "room:create" || action == "room:join" || action == "room:reconnect") && (clientID == "" || !s.Broker.HasClient(clientID)) {
		return e.JSON(http.StatusBadRequest, Fail("请先建立实时连接后再加入", ErrBadRequest))
	}
	result := s.dispatchRPC(e.RealIP(), clientID, identity, action, payload)
	return e.JSON(http.StatusOK, result)
}

func (s *Service) bindClientRoom(clientID, userID string) bool {
	if s.Broker.JoinRoom(clientID, userID) {
		return true
	}
	s.Rooms.OnClientDisconnected(clientID)
	return false
}

func (s *Service) dispatchRPC(clientIP, clientID string, identity Identity, action string, payload map[string]any) RPCResult {
	switch action {
	case "room:create":
		allowed, retryAfter := s.RateLimiter.CheckPasswordAttempt(clientIP)
		if !allowed {
			mins := int(math.Ceil(retryAfter.Minutes()))
			if mins < 1 {
				mins = 1
			}
			return Fail(fmt.Sprintf("口令尝试过于频繁，请约 %d 分钟后再试", mins), ErrRateLimited)
		}
		userName, _ := payload["userName"].(string)
		title, _ := payload["title"].(string)
		password, _ := payload["password"].(string)
		res := s.Rooms.CreateRoom(userName, title, password, clientID, payload["participantLimit"])
		if !res.Success {
			if res.Error != nil && res.Error.Code == ErrInvalidPassword {
				s.RateLimiter.RecordPasswordFailure(
					clientIP,
					s.Config.CreatePasswordFailureWindow,
					s.Config.CreatePasswordMaxFailures,
					s.Config.CreatePasswordLockout,
				)
			}
			return res
		}
		s.RateLimiter.RecordPasswordSuccess(clientIP)
		if syncData, ok := res.Data.(RoomStateSync); ok && clientID != "" {
			if !s.bindClientRoom(clientID, syncData.UserID) {
				return Fail("实时连接已断开，请重新连接后刷新房间状态", ErrBadRequest)
			}
		}
		return res

	case "room:join":
		userName, _ := payload["userName"].(string)
		var ticketPtr *string
		if rawT, exists := payload["ticket"]; exists && rawT != nil {
			tStr, _ := rawT.(string)
			ticketPtr = &tStr
		}
		res := s.Rooms.JoinRoom(userName, clientID, ticketPtr)
		if res.Success {
			if syncData, ok := res.Data.(RoomStateSync); ok && clientID != "" {
				if !s.bindClientRoom(clientID, syncData.UserID) {
					return Fail("实时连接已断开，请重新连接后刷新房间状态", ErrBadRequest)
				}
			}
			s.broadcastRoomState()
		}
		return res

	case "room:reconnect":
		uid, _ := payload["userId"].(string)
		sid, _ := payload["sessionId"].(string)
		res := s.Rooms.Reconnect(Identity{UserID: uid, SessionID: sid}, clientID)
		if res.Success {
			if syncData, ok := res.Data.(RoomStateSync); ok && clientID != "" {
				if !s.bindClientRoom(clientID, syncData.UserID) {
					return Fail("实时连接已断开，请重新连接后刷新房间状态", ErrBadRequest)
				}
			}
			s.broadcastRoomState()
		}
		return res

	case "room:leave":
		leaveRes := s.Rooms.LeaveRoom(identity)
		if !leaveRes.OK {
			return RPCResult{Success: false, Error: leaveRes.Error}
		}
		if clientID != "" {
			s.Broker.LeaveRoom(clientID)
		}
		if leaveRes.RoomClosed {
			s.Broker.BroadcastRoom("room:closed", map[string]any{"reason": leaveRes.Reason})
			s.Broker.ClearRoom()
		} else {
			s.broadcastRoomState()
		}
		data := map[string]any{"roomClosed": leaveRes.RoomClosed}
		if leaveRes.RoomClosed {
			data["reason"] = leaveRes.Reason
		}
		return OK(data)

	case "room:end":
		res := s.Rooms.ForceEndRoom(identity)
		if res.Success {
			if clientID != "" {
				s.Broker.LeaveRoom(clientID)
			}
			s.Broker.BroadcastRoom("room:closed", map[string]any{"reason": CloseReasonHostEnded})
			s.Broker.ClearRoom()
		}
		return res

	case "room:kick":
		targetID, _ := payload["userId"].(string)
		res, targetClientID := s.Rooms.KickParticipant(identity, targetID)
		if res.Success {
			if targetClientID != "" {
				s.Broker.KickClient(targetClientID)
			}
			s.broadcastRoomState()
		}
		return res

	case "room:outcomes":
		return s.Rooms.GetOutcomes(identity)

	case "control:start-live":
		res := s.Rooms.StartLive(identity)
		if res.Success {
			s.broadcastRoomState()
		}
		return res

	case "control:return-setup":
		res := s.Rooms.ReturnToSetup(identity)
		if res.Success {
			s.broadcastRoomState()
		}
		return res

	case "control:next":
		res := s.Rooms.NextStep(identity)
		if res.Success {
			s.broadcastRoomState()
		}
		return res

	case "control:prev":
		res := s.Rooms.PrevStep(identity)
		if res.Success {
			s.broadcastRoomState()
		}
		return res

	case "pages:update":
		res := s.Rooms.UpdatePages(identity, payload["pages"])
		if res.Success {
			s.broadcastRoomState()
			s.broadcastContentReset()
		}
		return res

	case "page:update":
		pageID, _ := payload["pageId"].(string)
		var content *PageContent
		if rawC, exists := payload["content"]; exists && rawC != nil {
			if cm, ok := rawC.(map[string]any); ok {
				cType, _ := cm["type"].(string)
				cVal, _ := cm["content"].(string)
				content = &PageContent{Type: cType, Content: cVal}
			}
		}
		res := s.Rooms.UpdatePageContent(identity, pageID, content)
		if res.Success {
			s.broadcastRoomState()
			s.Broker.BroadcastRoom("content:update", map[string]any{
				"entries": []PageContentEntry{{PageID: pageID, Content: content}},
			})
		}
		return res

	case "layout:import":
		res := s.Rooms.ImportLayoutTemplate(identity, payload["template"])
		if res.Success {
			s.broadcastRoomState()
			s.broadcastContentReset()
		}
		return res

	case "work:submit":
		pageID, _ := payload["pageId"].(string)
		workURL, _ := payload["url"].(string)
		desc, _ := payload["description"].(string)
		res := s.Rooms.SubmitWork(identity, pageID, workURL, desc)
		if res.Success {
			s.broadcastRoomState()
		}
		return res

	case "upload:revert":
		uploadURL, _ := payload["url"].(string)
		return s.Rooms.RevertUpload(identity, uploadURL)

	case "check-in:list", "check-in:open", "check-in:close":
		sub := strings.TrimPrefix(action, "check-in:")
		res := s.Rooms.HostCheckIn(identity, sub, payload["round"])
		if res.Success && sub != "list" {
			s.broadcastRoomState()
		}
		return res

	case "check-in:answer":
		return s.Rooms.AnswerCheckIn(identity, payload["round"], payload["choice"])

	case "peer:vote":
		return s.Rooms.AnswerPeer(identity, payload)

	case "peer:stats":
		return s.Rooms.PeerStats(identity)

	case "peer:start", "peer:advance", "peer:stop":
		sub := strings.TrimPrefix(action, "peer:")
		res := s.Rooms.HostPeer(identity, sub, payload)
		if res.Success {
			s.broadcastRoomState()
		}
		return res

	default:
		if strings.HasPrefix(action, "lab:") {
			sub := strings.TrimPrefix(action, "lab:")
			switch sub {
			case "view", "open", "enroll", "withdraw", "dispatch", "help", "record", "rescue", "reveal", "change", "repeat", "close":
				res := s.Rooms.LabRequest(identity, sub, payload)
				if res.Success && (sub == "open" || sub == "dispatch" || sub == "reveal" || sub == "close") {
					s.broadcastRoomState()
				}
				return res
			}
		}
		return Fail("未知操作", ErrBadRequest)
	}
}

func (s *Service) broadcastRoomState() {
	snap := s.Rooms.GetPublicSnapshot()
	if snap == nil {
		return
	}
	s.Broker.BroadcastRoom("state:sync", StateSyncEvent{
		Participants:     snap.Participants,
		Status:           snap.Status,
		Phase:            snap.Phase,
		CurrentStep:      snap.CurrentStep,
		HostID:           snap.HostID,
		OpenCheckInRound: snap.OpenCheckInRound,
		Peer:             snap.Peer,
		Lab:              snap.Lab,
		Pages:            snap.Pages,
	})
}

func (s *Service) broadcastContentReset() {
	snap := s.Rooms.GetPublicSnapshot()
	if snap == nil {
		return
	}
	s.Broker.BroadcastRoom("content:reset", map[string]any{
		"pageContents": snap.PageContents,
	})
}

func (s *Service) extractAuth(r *http.Request) (Identity, string) {
	identity := Identity{
		UserID:    strings.TrimSpace(r.Header.Get("X-Open-Meetup-User-Id")),
		SessionID: strings.TrimSpace(r.Header.Get("X-Open-Meetup-Session-Id")),
	}
	ticket := strings.TrimSpace(r.Header.Get("X-Open-Meetup-Ticket"))
	return identity, ticket
}

func (s *Service) handleCoCreateConfigGet(e *core.RequestEvent) error {
	identity, ticket := s.extractAuth(e.Request)
	if !s.Rooms.IsHostAuthorized(identity, ticket) {
		return e.JSON(http.StatusForbidden, map[string]any{"error": "仅主持人可查看 AI 聚合配置"})
	}
	return e.JSON(http.StatusOK, s.Aggregator.ConfigStatus())
}

func (s *Service) handleCoCreateConfigPost(e *core.RequestEvent) error {
	identity, ticket := s.extractAuth(e.Request)
	if !s.Rooms.IsHostAuthorized(identity, ticket) {
		return e.JSON(http.StatusForbidden, map[string]any{"error": "仅主持人可修改 AI 聚合配置"})
	}
	var body CoCreateConfig
	if err := json.NewDecoder(io.LimitReader(e.Request.Body, 32*1024)).Decode(&body); err != nil {
		return e.JSON(http.StatusBadRequest, map[string]any{"error": "配置格式无效"})
	}
	status := s.Aggregator.SetConfig(body)
	return e.JSON(http.StatusOK, status)
}

func (s *Service) handleCoCreateSummary(e *core.RequestEvent) error {
	identity, ticket := s.extractAuth(e.Request)
	if !s.Rooms.IsAnyAuthorized(identity, ticket) {
		return e.JSON(http.StatusUnauthorized, map[string]any{"error": "未认证"})
	}
	room := s.Rooms.SnapshotRoom()
	if room == nil {
		return e.JSON(http.StatusNotFound, map[string]any{"error": "当前无活动房间"})
	}
	if room.CoCreateSummary != nil {
		return e.JSON(http.StatusOK, room.CoCreateSummary)
	}
	summary := OfflineAggregate(CollectRoomSubmissions(room), "local_preview")
	return e.JSON(http.StatusOK, summary)
}

func (s *Service) handleCoCreateAggregate(e *core.RequestEvent) error {
	identity, ticket := s.extractAuth(e.Request)
	if !s.Rooms.IsHostAuthorized(identity, ticket) {
		return e.JSON(http.StatusForbidden, map[string]any{"error": "仅主持人可触发共创聚类"})
	}
	room := s.Rooms.SnapshotRoom()
	if room == nil {
		return e.JSON(http.StatusNotFound, map[string]any{"error": "当前无活动房间"})
	}

	streamMode := e.Request.URL.Query().Get("stream") == "1"
	if !streamMode {
		summary := s.Aggregator.Aggregate(e.Request.Context(), room, nil)
		if err := s.Rooms.SaveCoCreateSummary(room.ID, summary); err != nil {
			return e.JSON(http.StatusServiceUnavailable, map[string]string{"error": storageFailure().Error.Message})
		}
		s.Broker.BroadcastRoom("cocreate:summary", summary)
		return e.JSON(http.StatusOK, summary)
	}

	rc := http.NewResponseController(e.Response)
	_ = rc.SetWriteDeadline(time.Time{})

	h := e.Response.Header()
	h.Set("Content-Type", "text/event-stream")
	h.Set("Cache-Control", "no-cache, no-transform")
	h.Set("Connection", "keep-alive")
	e.Response.WriteHeader(http.StatusOK)

	summary := s.Aggregator.Aggregate(e.Request.Context(), room, func(delta string) {
		chunk, _ := json.Marshal(map[string]string{"delta": delta})
		_, _ = fmt.Fprintf(e.Response, "event: chunk\ndata: %s\n\n", string(chunk))
		_ = rc.Flush()
	})
	if err := s.Rooms.SaveCoCreateSummary(room.ID, summary); err != nil {
		raw, _ := json.Marshal(storageFailure().Error)
		_, _ = fmt.Fprintf(e.Response, "event: failed\ndata: %s\n\n", raw)
		_ = rc.Flush()
		return nil
	}
	s.Broker.BroadcastRoom("cocreate:summary", summary)

	doneBytes, _ := json.Marshal(summary)
	_, _ = fmt.Fprintf(e.Response, "event: done\ndata: %s\n\n", string(doneBytes))
	_ = rc.Flush()
	return nil
}

func (s *Service) handleReportMarkdown(e *core.RequestEvent) error {
	identity, ticket := s.extractAuth(e.Request)
	if !s.Rooms.IsHostAuthorized(identity, ticket) {
		return e.JSON(http.StatusForbidden, map[string]any{"error": "仅主持人可导出共创成果报告"})
	}
	code := e.Request.PathValue("code")
	room := s.Rooms.SnapshotRoomByCode(code)
	if room == nil {
		return e.JSON(http.StatusNotFound, map[string]any{"error": "未找到对应房间"})
	}

	md := RenderReportMarkdown(room, time.Now())
	fileName := fmt.Sprintf("open-meetup-%s-report.md", strings.ToLower(room.Code))
	e.Response.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, fileName))
	e.Response.Header().Set("Cache-Control", "no-store")
	return e.Blob(http.StatusOK, "text/markdown; charset=utf-8", []byte(md))
}

func (s *Service) handleReportHTML(e *core.RequestEvent) error {
	identity, ticket := s.extractAuth(e.Request)
	if !s.Rooms.IsHostAuthorized(identity, ticket) {
		return e.JSON(http.StatusForbidden, map[string]any{"error": "仅主持人可导出共创成果报告"})
	}
	code := e.Request.PathValue("code")
	room := s.Rooms.SnapshotRoomByCode(code)
	if room == nil {
		return e.JSON(http.StatusNotFound, map[string]any{"error": "未找到对应房间"})
	}

	htmlDoc, err := RenderReportHTML(room, time.Now())
	if err != nil {
		return e.JSON(http.StatusInternalServerError, map[string]any{"error": "生成 HTML 报告失败"})
	}
	fileName := fmt.Sprintf("open-meetup-%s-report.html", strings.ToLower(room.Code))
	e.Response.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, fileName))
	e.Response.Header().Set("Cache-Control", "no-store")
	return e.Blob(http.StatusOK, "text/html; charset=utf-8", []byte(htmlDoc))
}

func printStartupBanner(addr string, cfg Config, llm CoCreateConfigStatus, recoveredRooms int) {
	_, port, err := net.SplitHostPort(addr)
	if err != nil || port == "" {
		port = "8090"
	}
	lanIPs := getLanIPv4Addresses()
	var lanLines []string
	for _, ip := range lanIPs {
		lanLines = append(lanLines, fmt.Sprintf("   LAN:   http://%s:%s", ip, port))
	}
	if len(lanLines) == 0 {
		lanLines = append(lanLines, "   LAN:   (no non-loopback IPv4 detected)")
	}
	pwdHint := "configured via HOST_PASSWORD"
	if cfg.IsHostPasswordDefault {
		pwdHint = cfg.HostPassword + " (default dev password)"
	}
	llmHint := "offline local clustering (LAN-first default)"
	if llm.Configured {
		llmHint = fmt.Sprintf("BYOK streaming enabled (%s @ %s, silent offline fallback)", llm.Model, llm.BaseURL)
	}
	recoveryHint := "no active room restored"
	if recoveredRooms > 0 {
		recoveryHint = "recovered 1 active room from SQLite"
	}

	fmt.Printf(`
🚀 Open Meetup (PocketBase Go Single Binary) running on:
   Local: http://localhost:%s
%s
   Host Password: %s
   CoCreate AI:   %s
   SQLite State:  %s

`, port, strings.Join(lanLines, "\n"), pwdHint, llmHint, recoveryHint)
}

func getLanIPv4Addresses() []string {
	var results []string
	ifaces, err := net.Interfaces()
	if err != nil {
		return results
	}
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, err := iface.Addrs()
		if err != nil {
			continue
		}
		for _, a := range addrs {
			ipNet, ok := a.(*net.IPNet)
			if !ok || ipNet.IP == nil || ipNet.IP.IsLoopback() {
				continue
			}
			if ip4 := ipNet.IP.To4(); ip4 != nil {
				results = append(results, ip4.String())
			}
		}
	}
	return results
}
