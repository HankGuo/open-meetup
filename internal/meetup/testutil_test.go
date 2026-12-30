package meetup

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/pocketbase/pocketbase"
	"github.com/pocketbase/pocketbase/apis"
	"github.com/pocketbase/pocketbase/core"
)

type testHarness struct {
	t       *testing.T
	dataDir string
	cfg     Config
	app     *pocketbase.PocketBase
	svc     *Service
	server  *httptest.Server
	client  *http.Client
}

func newTestHarness(t *testing.T, dataDir string, mutateCfg func(*Config)) *testHarness {
	t.Helper()
	if dataDir == "" {
		dataDir = t.TempDir()
	}
	cfg := DefaultConfigFromEnv()
	cfg.HostPassword = "test-secret-123"
	cfg.IsHostPasswordDefault = false
	cfg.RoomCleanupInterval = 5 * time.Second
	cfg.RPCEventRateLimitMax = 5000
	cfg.TicketCheckRateLimitMax = 5000
	if mutateCfg != nil {
		mutateCfg(&cfg)
	}

	app := pocketbase.NewWithConfig(pocketbase.Config{
		DefaultDataDir:  dataDir,
		HideStartBanner: true,
	})
	if err := app.Bootstrap(); err != nil {
		t.Fatalf("bootstrap pocketbase: %v", err)
	}

	svc, err := NewService(app, cfg, nil)
	if err != nil {
		t.Fatalf("new meetup service: %v", err)
	}
	pbRouter, err := apis.NewRouter(app)
	if err != nil {
		t.Fatalf("new pocketbase router: %v", err)
	}

	se := &core.ServeEvent{
		App:    app,
		Router: pbRouter,
	}
	svc.RegisterRoutes(se)
	svc.StartBackgroundTasks()

	mux, err := pbRouter.BuildMux()
	if err != nil {
		t.Fatalf("build mux: %v", err)
	}

	srv := httptest.NewServer(mux)
	h := &testHarness{
		t:       t,
		dataDir: dataDir,
		cfg:     cfg,
		app:     app,
		svc:     svc,
		server:  srv,
		client:  &http.Client{Timeout: 15 * time.Second},
	}
	t.Cleanup(func() {
		h.Close()
	})
	return h
}

func (h *testHarness) Close() {
	if h.svc != nil {
		h.svc.Shutdown()
		h.svc = nil
	}
	if h.server != nil {
		h.server.CloseClientConnections()
		h.server.Close()
		h.server = nil
	}
	if h.app != nil {
		_ = h.app.ResetBootstrapState()
		h.app = nil
	}
}

type rpcEnvelope struct {
	Success bool            `json:"success"`
	Data    json.RawMessage `json:"data"`
	Error   *ErrorResponse  `json:"error"`
}

func (h *testHarness) rpc(action string, clientID string, ident *Identity, payload any) rpcEnvelope {
	h.t.Helper()
	var body []byte
	var err error
	if payload != nil {
		body, err = json.Marshal(payload)
		if err != nil {
			h.t.Fatalf("marshal payload: %v", err)
		}
	} else {
		body = []byte("{}")
	}

	if (action == "room:create" || action == "room:join" || action == "room:reconnect") && clientID != "" {
		if !h.svc.Broker.HasClient(clientID) {
			h.svc.Broker.Register(clientID)
		}
	}
	req, err := http.NewRequest(http.MethodPost, h.server.URL+"/api/rpc/"+action, bytes.NewReader(body))
	if err != nil {
		h.t.Fatalf("new rpc request: %v", err)
	}
	req.Header.Set("Content-Type", "application/json")
	if clientID != "" {
		req.Header.Set("X-Open-Meetup-Client-Id", clientID)
	}
	if ident != nil {
		req.Header.Set("X-Open-Meetup-User-Id", ident.UserID)
		req.Header.Set("X-Open-Meetup-Session-Id", ident.SessionID)
	}

	resp, err := h.client.Do(req)
	if err != nil {
		h.t.Fatalf("rpc %s failed: %v", action, err)
	}
	defer resp.Body.Close()

	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		h.t.Fatalf("read rpc %s body: %v", action, err)
	}
	var env rpcEnvelope
	if err := json.Unmarshal(raw, &env); err != nil {
		h.t.Fatalf("unmarshal rpc %s (%s): %v", action, string(raw), err)
	}
	return env
}

func (h *testHarness) decodeSync(env rpcEnvelope) RoomStateSync {
	h.t.Helper()
	if !env.Success {
		h.t.Fatalf("expected success, got error: %+v", env.Error)
	}
	var s RoomStateSync
	if err := json.Unmarshal(env.Data, &s); err != nil {
		h.t.Fatalf("decode RoomStateSync: %v", err)
	}
	return s
}

type sseTestConn struct {
	cancel context.CancelFunc
	events chan SSEMessage
	done   chan struct{}
}

func (h *testHarness) connectSSE(clientID string, ident *Identity) *sseTestConn {
	h.t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	u := fmt.Sprintf("%s/api/realtime/events?clientId=%s", h.server.URL, clientID)
	if ident != nil {
		u += fmt.Sprintf("&userId=%s&sessionId=%s", ident.UserID, ident.SessionID)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		cancel()
		h.t.Fatalf("new sse request: %v", err)
	}
	sseClient := &http.Client{}
	resp, err := sseClient.Do(req)
	if err != nil {
		cancel()
		h.t.Fatalf("connect sse: %v", err)
	}
	if resp.StatusCode != http.StatusOK {
		resp.Body.Close()
		cancel()
		h.t.Fatalf("unexpected sse status: %d", resp.StatusCode)
	}

	conn := &sseTestConn{
		cancel: cancel,
		events: make(chan SSEMessage, 64),
		done:   make(chan struct{}),
	}

	go func() {
		defer close(conn.done)
		defer resp.Body.Close()
		scanner := bufio.NewScanner(resp.Body)
		scanner.Buffer(make([]byte, 0, 16*1024), 512*1024)
		var curEvent string
		for scanner.Scan() {
			line := scanner.Text()
			if strings.HasPrefix(line, "event:") {
				curEvent = strings.TrimSpace(strings.TrimPrefix(line, "event:"))
			} else if strings.HasPrefix(line, "data:") {
				data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
				select {
				case conn.events <- SSEMessage{Event: curEvent, Data: []byte(data)}:
				default:
				}
				curEvent = ""
			}
		}
	}()

	// Wait for initial "connected" SSE handshake
	select {
	case ev := <-conn.events:
		if ev.Event != "connected" {
			conn.Close()
			h.t.Fatalf("expected connected event, got %q", ev.Event)
		}
	case <-time.After(5 * time.Second):
		conn.Close()
		h.t.Fatalf("timed out waiting for SSE connected handshake")
	}
	return conn
}

func (c *sseTestConn) Close() {
	c.cancel()
	<-c.done
}

func (c *sseTestConn) WaitEvent(eventName string, timeout time.Duration) (SSEMessage, bool) {
	deadline := time.After(timeout)
	for {
		select {
		case ev := <-c.events:
			if ev.Event == eventName {
				return ev, true
			}
		case <-deadline:
			return SSEMessage{}, false
		}
	}
}
