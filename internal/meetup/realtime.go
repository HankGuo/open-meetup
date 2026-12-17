package meetup

import (
	"encoding/json"
	"fmt"
	"sync"
)

// SSEMessage represents a named server-sent event payload.
type SSEMessage struct {
	Event string
	Data  []byte
}

type sseClient struct {
	id     string
	ch     chan SSEMessage
	closed bool
	mu     sync.Mutex
	inRoom bool
	userID string
}

func (c *sseClient) send(msg SSEMessage) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return false
	}
	select {
	case c.ch <- msg:
		return true
	default:
		// Never block the broadcaster on a slow/stalled LAN client.
		return false
	}
}

func (c *sseClient) close() {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return
	}
	c.closed = true
	close(c.ch)
}

// RealtimeBroker manages active SSE subscribers and room channel broadcasts.
type RealtimeBroker struct {
	mu      sync.RWMutex
	clients map[string]*sseClient
}

func NewRealtimeBroker() *RealtimeBroker {
	return &RealtimeBroker{
		clients: make(map[string]*sseClient),
	}
}

// Register creates or replaces an SSE client channel.
func (b *RealtimeBroker) Register(clientID string) (<-chan SSEMessage, func()) {
	c := &sseClient{
		id: clientID,
		ch: make(chan SSEMessage, 64),
	}

	b.mu.Lock()
	if old, exists := b.clients[clientID]; exists {
		c.inRoom = old.inRoom
		c.userID = old.userID
		old.close()
	}
	b.clients[clientID] = c
	b.mu.Unlock()

	unregister := func() {
		b.mu.Lock()
		if cur, exists := b.clients[clientID]; exists && cur == c {
			delete(b.clients, clientID)
		}
		b.mu.Unlock()
		c.close()
	}
	return c.ch, unregister
}

func (b *RealtimeBroker) JoinRoom(clientID, userID string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if c, ok := b.clients[clientID]; ok {
		c.inRoom = true
		c.userID = userID
	}
}

func (b *RealtimeBroker) LeaveRoom(clientID string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if c, ok := b.clients[clientID]; ok {
		c.inRoom = false
		c.userID = ""
	}
}

func (b *RealtimeBroker) ClearRoom() {
	b.mu.Lock()
	defer b.mu.Unlock()
	for _, c := range b.clients {
		c.inRoom = false
		c.userID = ""
	}
}

func (b *RealtimeBroker) SendToClient(clientID, event string, payload any) {
	data, err := json.Marshal(payload)
	if err != nil {
		return
	}
	b.mu.RLock()
	c := b.clients[clientID]
	b.mu.RUnlock()
	if c != nil {
		c.send(SSEMessage{Event: event, Data: data})
	}
}

func (b *RealtimeBroker) BroadcastRoom(event string, payload any) {
	data, err := json.Marshal(payload)
	if err != nil {
		return
	}
	msg := SSEMessage{Event: event, Data: data}

	b.mu.RLock()
	targets := make([]*sseClient, 0, len(b.clients))
	for _, c := range b.clients {
		if c.inRoom {
			targets = append(targets, c)
		}
	}
	b.mu.RUnlock()

	for _, c := range targets {
		c.send(msg)
	}
}

func (b *RealtimeBroker) KickClient(clientID string) {
	if clientID == "" {
		return
	}
	b.mu.Lock()
	c := b.clients[clientID]
	if c != nil {
		c.inRoom = false
		c.userID = ""
	}
	b.mu.Unlock()
	if c != nil {
		c.send(SSEMessage{Event: "room:kicked", Data: []byte(`{}`)})
	}
}

func (b *RealtimeBroker) ActiveClientCount() int {
	b.mu.RLock()
	defer b.mu.RUnlock()
	return len(b.clients)
}

func (b *RealtimeBroker) CloseAll() {
	b.mu.Lock()
	all := make([]*sseClient, 0, len(b.clients))
	for id, c := range b.clients {
		all = append(all, c)
		delete(b.clients, id)
	}
	b.mu.Unlock()
	for _, c := range all {
		c.close()
	}
}

func FormatSSE(msg SSEMessage) string {
	return fmt.Sprintf("event: %s\ndata: %s\n\n", msg.Event, string(msg.Data))
}
