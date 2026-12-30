package meetup

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/url"
	"path"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
)

// RoomStore persists the single active room across restarts.
type RoomStore interface {
	LoadRoom() (*Room, error)
	SaveRoom(room *Room) error
	ClearAll() error
}

// MemoryRoomStore is an in-memory RoomStore primarily for unit tests.
type MemoryRoomStore struct {
	mu   sync.RWMutex
	room *Room
}

func NewMemoryRoomStore() *MemoryRoomStore {
	return &MemoryRoomStore{}
}

func (m *MemoryRoomStore) LoadRoom() (*Room, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.room == nil {
		return nil, nil
	}
	return cloneRoom(m.room), nil
}

func (m *MemoryRoomStore) SaveRoom(room *Room) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.room = cloneRoom(room)
	return nil
}

func (m *MemoryRoomStore) ClearAll() error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.room = nil
	return nil
}

func cloneRoom(src *Room) *Room {
	if src == nil {
		return nil
	}
	metadata := *src
	metadata.PageContents = nil
	raw, err := json.Marshal(&metadata)
	if err != nil {
		return nil
	}
	var dst Room
	if err := json.Unmarshal(raw, &dst); err != nil {
		return nil
	}
	dst.PageContents = make(map[string]PageContent, len(src.PageContents))
	for pageID, content := range src.PageContents {
		dst.PageContents[pageID] = content
	}
	ensureRoomMaps(&dst)
	return &dst
}

func ensureRoomMaps(r *Room) {
	if r == nil {
		return
	}
	if r.Participants == nil {
		r.Participants = make(map[string]*RoomParticipant)
	}
	if r.Pages == nil {
		r.Pages = []MeetingPageDefinition{}
	}
	if r.PageContents == nil {
		r.PageContents = make(map[string]PageContent)
	}
	if r.UploadOwners == nil {
		r.UploadOwners = make(map[string]string)
	}
	if r.CheckIns == nil {
		r.CheckIns = []CheckInRound{}
	}
	if r.PeerRounds == nil {
		r.PeerRounds = []PeerRound{}
	}
	if r.Lab != nil {
		if r.Lab.Missions == nil {
			r.Lab.Missions = make(map[string]Mission)
		}
		if r.Lab.Helpers == nil {
			r.Lab.Helpers = make(map[string]bool)
		}
		if r.Lab.Jobs == nil {
			r.Lab.Jobs = []LabJob{}
		}
		if r.Lab.Retired == nil {
			r.Lab.Retired = []Coverage{}
		}
	}
}

// RateLimiter provides thread-safe sliding/fixed window rate limiting and password lockout.
type RateLimiter struct {
	mu       sync.Mutex
	windows  map[string]rateWindow
	failures map[string]passwordAttempt
}

type rateWindow struct {
	count   int
	resetAt time.Time
}

type passwordAttempt struct {
	count       int
	windowEnd   time.Time
	lockedUntil time.Time
}

func NewRateLimiter() *RateLimiter {
	return &RateLimiter{
		windows:  make(map[string]rateWindow),
		failures: make(map[string]passwordAttempt),
	}
}

func (rl *RateLimiter) Allow(key string, window time.Duration, max int) bool {
	now := time.Now()
	rl.mu.Lock()
	defer rl.mu.Unlock()

	if len(rl.windows) > 5000 {
		for k, w := range rl.windows {
			if !now.Before(w.resetAt) {
				delete(rl.windows, k)
			}
		}
	}

	w, ok := rl.windows[key]
	if !ok || !now.Before(w.resetAt) {
		rl.windows[key] = rateWindow{count: 1, resetAt: now.Add(window)}
		return true
	}
	if w.count >= max {
		return false
	}
	w.count++
	rl.windows[key] = w
	return true
}

func (rl *RateLimiter) CheckPasswordAttempt(ip string) (bool, time.Duration) {
	now := time.Now()
	rl.mu.Lock()
	defer rl.mu.Unlock()

	st, ok := rl.failures[ip]
	if !ok {
		return true, 0
	}
	if now.Before(st.lockedUntil) {
		return false, st.lockedUntil.Sub(now)
	}
	return true, 0
}

func (rl *RateLimiter) RecordPasswordFailure(ip string, window time.Duration, maxFailures int, lockout time.Duration) {
	now := time.Now()
	rl.mu.Lock()
	defer rl.mu.Unlock()

	st := rl.failures[ip]
	if !now.Before(st.windowEnd) {
		st.count = 0
		st.windowEnd = now.Add(window)
	}
	st.count++
	if st.count >= maxFailures {
		st.lockedUntil = now.Add(lockout)
		st.count = 0
	}
	rl.failures[ip] = st
}

func (rl *RateLimiter) RecordPasswordSuccess(ip string) {
	rl.mu.Lock()
	delete(rl.failures, ip)
	rl.mu.Unlock()
}

type LeaveResult struct {
	OK         bool
	RoomClosed bool
	Reason     RoomCloseReason
	Error      *ErrorResponse
}

type KickResult struct {
	KickedUserID   string        `json:"kickedUserId"`
	TargetClientID string        `json:"-"`
	Snapshot       RoomStateSync `json:"snapshot"`
}

type CleanupResult struct {
	ClosedRooms         []RoomCloseReason
	RemovedParticipants []PublicParticipant
	Errors              []error
}

// RoomManager owns single-active-room state, validation, auth, and persistence.
type RoomManager struct {
	mu               sync.RWMutex
	uploadMu         sync.Mutex
	cfg              Config
	store            RoomStore
	assets           *AssetStorage
	room             *Room
	committedRoom    *Room
	clientToIdentity map[string]Identity
	committedClients map[string]Identity
	storageDegraded  bool
}

func (rm *RoomManager) recordStorageResultLocked(operation string, err error) {
	if errors.Is(err, errRoomStateTooLarge) {
		return
	}
	degraded := err != nil
	if degraded != rm.storageDegraded {
		if degraded {
			log.Printf("open-meetup: %s failed (%T); workshop storage is degraded", operation, err)
		} else {
			log.Print("open-meetup: workshop storage has recovered")
		}
	}
	rm.storageDegraded = degraded
}

func (rm *RoomManager) StorageDegraded() bool {
	rm.mu.RLock()
	defer rm.mu.RUnlock()
	return rm.storageDegraded
}

func storageFailure() RPCResult {
	return Fail("未能确认保存。请查看服务存储状态，刷新确认后再试。", ErrStorageUnavailable)
}

func NewRoomManager(cfg Config, store RoomStore, assets *AssetStorage) (*RoomManager, error) {
	if store == nil {
		store = NewMemoryRoomStore()
	}
	rm := &RoomManager{
		cfg:              cfg,
		store:            store,
		assets:           assets,
		clientToIdentity: make(map[string]Identity),
		committedClients: make(map[string]Identity),
	}
	if err := rm.RecoverOnStartup(time.Now()); err != nil {
		return nil, err
	}
	return rm, nil
}

// RecoverOnStartup restores any active room saved in SQLite prior to restart,
// marking all previously-connected participants offline with a fresh grace window.
func (rm *RoomManager) RecoverOnStartup(now time.Time) error {
	rm.mu.Lock()
	defer rm.mu.Unlock()

	loaded, err := rm.store.LoadRoom()
	if err != nil {
		return err
	}
	if loaded == nil {
		return nil
	}
	ensureRoomMaps(loaded)
	nowMs := now.UnixMilli()

	// Discard stale or non-active rooms.
	if loaded.Status != StatusActive ||
		loaded.UpdatedAt > nowMs+60_000 ||
		time.Duration(nowMs-loaded.UpdatedAt)*time.Millisecond >= MaxRoomIdleDuration {
		roomID := loaded.ID
		if err := rm.store.ClearAll(); err != nil {
			return err
		}
		if rm.assets != nil {
			if err := rm.assets.DeleteRoom(roomID); err != nil {
				return err
			}
		}
		rm.room = nil
		return nil
	}

	graceMs := rm.cfg.DisconnectGrace.Milliseconds()
	for id, p := range loaded.Participants {
		if !p.Online && loaded.UpdatedAt-p.LastSeenAt > graceMs {
			ForgetLabMember(loaded.Lab, id)
			delete(loaded.Participants, id)
			continue
		}
		p.Online = false
		p.ClientID = ""
		p.LastSeenAt = nowMs
	}

	host, hasHost := loaded.Participants[loaded.HostID]
	if !hasHost || host.Role != RoleHost {
		roomID := loaded.ID
		if err := rm.store.ClearAll(); err != nil {
			return err
		}
		if rm.assets != nil {
			if err := rm.assets.DeleteRoom(roomID); err != nil {
				return err
			}
		}
		rm.room = nil
		return nil
	}

	if loaded.Code == "" {
		loaded.Code = generateRoomCode()
	}
	loaded.UpdatedAt = nowMs
	rm.room = loaded
	if err := rm.saveRoomLocked(); err != nil {
		return err
	}
	return nil
}

func (rm *RoomManager) Config() Config {
	return rm.cfg
}

func (rm *RoomManager) GetActiveRoomCount() int {
	rm.mu.RLock()
	defer rm.mu.RUnlock()
	if rm.room != nil {
		return 1
	}
	return 0
}

func (rm *RoomManager) GetActiveRoomSummary() map[string]any {
	rm.mu.RLock()
	defer rm.mu.RUnlock()
	if rm.room == nil {
		return map[string]any{"exists": false}
	}
	return map[string]any{
		"exists":           true,
		"id":               rm.room.ID,
		"code":             rm.room.Code,
		"title":            rm.room.Title,
		"participantLimit": rm.room.ParticipantLimit,
		"status":           rm.room.Status,
		"phase":            rm.room.Phase,
		"currentStep":      rm.room.CurrentStep,
		"totalPages":       len(rm.room.Pages),
		"hostId":           rm.room.HostID,
	}
}

func (rm *RoomManager) ActiveRoomID() string {
	rm.mu.RLock()
	defer rm.mu.RUnlock()
	if rm.room == nil {
		return ""
	}
	return rm.room.ID
}

func (rm *RoomManager) SnapshotRoom() *Room {
	rm.mu.RLock()
	defer rm.mu.RUnlock()
	return cloneRoom(rm.room)
}

func (rm *RoomManager) SnapshotRoomByCode(code string) *Room {
	rm.mu.RLock()
	defer rm.mu.RUnlock()
	if rm.room == nil {
		return nil
	}
	c := strings.TrimSpace(code)
	if strings.EqualFold(c, "current") || strings.EqualFold(c, rm.room.Code) || c == rm.room.ID {
		return cloneRoom(rm.room)
	}
	return nil
}

func (rm *RoomManager) SaveCoCreateSummary(roomID string, summary CoCreateSummary) error {
	rm.mu.Lock()
	defer rm.mu.Unlock()
	if rm.room == nil || rm.room.ID != roomID {
		return nil
	}
	cp := summary
	rm.room.CoCreateSummary = &cp
	rm.room.UpdatedAt = time.Now().UnixMilli()
	return rm.saveRoomLocked()
}

func (rm *RoomManager) CreateRoom(hostUserName, title, password, clientID string, participantLimitRaw any) RPCResult {
	rm.mu.Lock()
	defer rm.mu.Unlock()

	if rm.room != nil {
		return Fail("已存在一个房间，请先结束当前房间", ErrRoomExists)
	}
	userName := sanitizeUserName(hostUserName)
	roomTitle := sanitizeTitle(title)
	if userName == "" {
		return Fail("请填写用户名", ErrBadRequest)
	}
	if roomTitle == "" {
		return Fail("请填写房间标题", ErrBadRequest)
	}
	limit, okLimit := sanitizeParticipantLimit(participantLimitRaw, rm.cfg.DefaultParticipantsPerRoom)
	if !okLimit {
		return Fail(
			fmt.Sprintf("参与人数上限须在 %d 到 %d 之间", RoomParticipantLimitMin, RoomParticipantLimitMax),
			ErrBadRequest,
		)
	}
	if !rm.cfg.VerifyHostPassword(password) {
		return Fail("密码错误", ErrInvalidPassword)
	}

	if err := rm.detachClientLocked(clientID); err != nil {
		return persistenceFailure(err)
	}

	now := time.Now().UnixMilli()
	host := &RoomParticipant{
		UserID:     uuid.NewString(),
		UserName:   userName,
		Role:       RoleHost,
		JoinedAt:   now,
		SessionID:  uuid.NewString(),
		ClientID:   clientID,
		Online:     true,
		LastSeenAt: now,
		Ticket:     generateHostTicket(),
	}

	room := &Room{
		ID:               uuid.NewString(),
		Code:             generateRoomCode(),
		Title:            roomTitle,
		ParticipantLimit: limit,
		HostID:           host.UserID,
		Participants:     map[string]*RoomParticipant{host.UserID: host},
		Status:           StatusActive,
		Phase:            PhaseSetup,
		CurrentStep:      0,
		CreatedAt:        now,
		UpdatedAt:        now,
		Pages:            []MeetingPageDefinition{},
		PageContents:     map[string]PageContent{},
		CheckIns:         []CheckInRound{},
		PeerRounds:       []PeerRound{},
		Outcomes:         WorkshopOutcomes{},
	}

	rm.room = room
	if clientID != "" {
		rm.clientToIdentity[clientID] = Identity{UserID: host.UserID, SessionID: host.SessionID}
	}
	if err := rm.saveRoomLocked(); err != nil {
		return persistenceFailure(err)
	}
	return OK(buildRoomStateSync(room, host))
}

func (rm *RoomManager) JoinRoom(userNameInput, clientID string, ticketPtr *string) RPCResult {
	rm.mu.Lock()
	defer rm.mu.Unlock()

	if rm.room == nil {
		return Fail("房间不存在", ErrRoomNotFound)
	}
	if rm.room.Status == StatusEnded {
		return Fail("房间已关闭", ErrRoomClosed)
	}

	if ticketPtr != nil {
		reqTicket := normalizeTicket(*ticketPtr)
		if reqTicket == "" {
			return Fail("无效的 Ticket", ErrInvalidTicket)
		}
		p := findParticipantByTicket(rm.room, reqTicket)
		if p == nil {
			return Fail("无效的 Ticket", ErrInvalidTicket)
		}
		if p.Online && p.ClientID != "" && clientID != "" && p.ClientID != clientID {
			return Fail("该身份已在其他标签页或设备上使用，请先关闭后再加入", ErrSessionActive)
		}
		if p.ClientID != "" && p.ClientID != clientID {
			delete(rm.clientToIdentity, p.ClientID)
		}
		if err := rm.detachClientLocked(clientID); err != nil {
			return persistenceFailure(err)
		}

		now := time.Now().UnixMilli()
		p.ClientID = clientID
		p.Online = true
		p.LastSeenAt = now
		rm.room.UpdatedAt = now
		if clientID != "" {
			rm.clientToIdentity[clientID] = Identity{UserID: p.UserID, SessionID: p.SessionID}
		}
		if err := rm.saveRoomLocked(); err != nil {
			return persistenceFailure(err)
		}
		return OK(buildRoomStateSync(rm.room, p))
	}

	userName := sanitizeUserName(userNameInput)
	if userName == "" {
		return Fail("用户名无效", ErrBadRequest)
	}
	if isUserNameTaken(rm.room, userName) {
		return Fail("该昵称已被使用，请换一个昵称", ErrBadRequest)
	}
	if audienceCount(rm.room) >= rm.room.ParticipantLimit {
		return Fail("房间已满", ErrRoomFull)
	}

	if err := rm.detachClientLocked(clientID); err != nil {
		return persistenceFailure(err)
	}

	now := time.Now().UnixMilli()
	p := &RoomParticipant{
		UserID:     uuid.NewString(),
		UserName:   userName,
		Role:       RoleParticipant,
		JoinedAt:   now,
		SessionID:  uuid.NewString(),
		ClientID:   clientID,
		Online:     true,
		LastSeenAt: now,
		Ticket:     generateParticipantTicket(rm.room),
	}
	rm.room.Participants[p.UserID] = p
	rm.room.Outcomes.JoinedSessions++
	rm.room.UpdatedAt = now
	if clientID != "" {
		rm.clientToIdentity[clientID] = Identity{UserID: p.UserID, SessionID: p.SessionID}
	}
	if err := rm.saveRoomLocked(); err != nil {
		return persistenceFailure(err)
	}
	return OK(buildRoomStateSync(rm.room, p))
}

func (rm *RoomManager) Reconnect(identity Identity, clientID string) RPCResult {
	rm.mu.Lock()
	defer rm.mu.Unlock()

	if identity.UserID == "" || identity.SessionID == "" {
		return Fail("重连参数无效", ErrBadRequest)
	}
	if rm.room == nil {
		return Fail("房间不存在", ErrRoomNotFound)
	}
	p, ok := rm.room.Participants[identity.UserID]
	if !ok {
		return Fail("用户不在房间中", ErrUserNotFound)
	}
	if p.SessionID != identity.SessionID {
		return Fail("会话已过期", ErrSessionExpired)
	}

	if p.ClientID != "" && p.ClientID != clientID {
		delete(rm.clientToIdentity, p.ClientID)
	}
	if err := rm.detachClientLocked(clientID); err != nil {
		return persistenceFailure(err)
	}

	now := time.Now().UnixMilli()
	p.ClientID = clientID
	p.Online = true
	p.LastSeenAt = now
	rm.room.UpdatedAt = now
	if clientID != "" {
		rm.clientToIdentity[clientID] = Identity{UserID: p.UserID, SessionID: p.SessionID}
	}
	if err := rm.saveRoomLocked(); err != nil {
		return persistenceFailure(err)
	}
	return OK(buildRoomStateSync(rm.room, p))
}

func (rm *RoomManager) LeaveRoom(identity Identity) LeaveResult {
	rm.uploadMu.Lock()
	defer rm.uploadMu.Unlock()
	rm.mu.Lock()
	defer rm.mu.Unlock()

	p := rm.authorizeLocked(identity)
	if p == nil {
		return LeaveResult{OK: false, Error: &ErrorResponse{Message: "未认证", Code: ErrNotAuthenticated}}
	}

	if p.Role == RoleHost {
		if err := rm.closeRoomLocked(); err != nil {
			return LeaveResult{OK: false, Error: storageFailure().Error}
		}
		return LeaveResult{OK: true, RoomClosed: true, Reason: CloseReasonHostLeft}
	}

	removedURLs := collectManagedUploadURLs(p.Works, rm.room.ID)
	ForgetLabMember(rm.room.Lab, p.UserID)
	delete(rm.room.Participants, p.UserID)
	rm.forgetParticipantUploadsLocked(p.UserID)
	if p.ClientID != "" {
		delete(rm.clientToIdentity, p.ClientID)
	}
	rm.room.UpdatedAt = time.Now().UnixMilli()

	pendingUploads := rm.unreferencedUploadAssetsLocked(removedURLs)
	if err := rm.saveRoomLocked(); err != nil {
		return LeaveResult{OK: false, Error: storageFailure().Error}
	}
	deleteUploadAssets(rm.assets, pendingUploads)
	return LeaveResult{OK: true, RoomClosed: false}
}

func (rm *RoomManager) ForceEndRoom(identity Identity) RPCResult {
	rm.uploadMu.Lock()
	defer rm.uploadMu.Unlock()
	rm.mu.Lock()
	defer rm.mu.Unlock()

	p := rm.authorizeLocked(identity)
	if p == nil {
		return Fail("未认证", ErrNotAuthenticated)
	}
	if p.Role != RoleHost {
		return Fail("仅主持人可执行此操作", ErrNotAuthorized)
	}
	if err := rm.closeRoomLocked(); err != nil {
		return persistenceFailure(err)
	}
	return OK(map[string]bool{"closed": true})
}

func (rm *RoomManager) KickParticipant(identity Identity, targetUserID string) (RPCResult, string) {
	rm.mu.Lock()
	defer rm.mu.Unlock()

	host := rm.authorizeLocked(identity)
	if host == nil {
		return Fail("未认证", ErrNotAuthenticated), ""
	}
	if host.Role != RoleHost {
		return Fail("仅主持人可移出参与者", ErrNotAuthorized), ""
	}
	targetID := sanitizePageID(targetUserID)
	if targetID == "" || targetID == host.UserID {
		return Fail("目标参与者无效", ErrBadRequest), ""
	}
	target, ok := rm.room.Participants[targetID]
	if !ok || target.Role != RoleParticipant {
		return Fail("参与者不存在", ErrUserNotFound), ""
	}

	removedURLs := collectManagedUploadURLs(target.Works, rm.room.ID)
	targetClientID := target.ClientID
	ForgetLabMember(rm.room.Lab, targetID)
	delete(rm.room.Participants, targetID)
	rm.forgetParticipantUploadsLocked(targetID)
	if targetClientID != "" {
		delete(rm.clientToIdentity, targetClientID)
	}
	rm.room.UpdatedAt = time.Now().UnixMilli()
	pendingUploads := rm.unreferencedUploadAssetsLocked(removedURLs)
	if err := rm.saveRoomLocked(); err != nil {
		return persistenceFailure(err), ""
	}
	deleteUploadAssets(rm.assets, pendingUploads)

	return OK(KickResult{
		KickedUserID:   targetID,
		TargetClientID: targetClientID,
		Snapshot:       buildRoomStateSync(rm.room, host),
	}), targetClientID
}

func (rm *RoomManager) StartLive(identity Identity) RPCResult {
	rm.mu.Lock()
	defer rm.mu.Unlock()

	p := rm.authorizeLocked(identity)
	if p == nil {
		return Fail("未认证", ErrNotAuthenticated)
	}
	if p.Role != RoleHost {
		return Fail("仅主持人可执行此操作", ErrNotAuthorized)
	}
	if rm.room.Status != StatusActive {
		return Fail("房间未处于活动状态", ErrRoomNotActive)
	}
	if len(rm.room.Pages) == 0 {
		return Fail("至少保留一个页面后再开始", ErrBadRequest)
	}
	rm.room.Phase = PhaseLive
	rm.room.CurrentStep = 0
	rm.room.UpdatedAt = time.Now().UnixMilli()
	if err := rm.saveRoomLocked(); err != nil {
		return persistenceFailure(err)
	}
	return OK(nil)
}

func (rm *RoomManager) ReturnToSetup(identity Identity) RPCResult {
	rm.mu.Lock()
	defer rm.mu.Unlock()

	p := rm.authorizeLocked(identity)
	if p == nil {
		return Fail("未认证", ErrNotAuthenticated)
	}
	if p.Role != RoleHost {
		return Fail("仅主持人可执行此操作", ErrNotAuthorized)
	}
	if rm.room.Status != StatusActive {
		return Fail("房间未处于活动状态", ErrRoomNotActive)
	}
	if LabActive(rm.room.Lab) {
		return Fail("请先结束验收工坊，避免丢失互测进度。", ErrBadRequest)
	}

	rm.room.Phase = PhaseSetup
	if openCI := GetOpenCheckIn(rm.room); openCI != nil {
		openCI.Open = false
	}
	if activePeer := CurrentPeer(rm.room.PeerRounds); activePeer != nil {
		activePeer.Closed = true
	}
	maxStep := max(0, len(rm.room.Pages)-1)
	if rm.room.CurrentStep > maxStep {
		rm.room.CurrentStep = maxStep
	}
	rm.room.UpdatedAt = time.Now().UnixMilli()
	if err := rm.saveRoomLocked(); err != nil {
		return persistenceFailure(err)
	}
	return OK(nil)
}

func (rm *RoomManager) NextStep(identity Identity) RPCResult {
	rm.mu.Lock()
	defer rm.mu.Unlock()

	p := rm.authorizeLocked(identity)
	if p == nil {
		return Fail("未认证", ErrNotAuthenticated)
	}
	if p.Role != RoleHost {
		return Fail("仅主持人可执行此操作", ErrNotAuthorized)
	}
	if rm.room.Phase != PhaseLive {
		return Fail("请先开始播放后再切换页面", ErrBadRequest)
	}
	maxStep := max(0, len(rm.room.Pages)-1)
	if rm.room.CurrentStep < maxStep {
		rm.room.CurrentStep++
		rm.room.UpdatedAt = time.Now().UnixMilli()
		if err := rm.saveRoomLocked(); err != nil {
			return persistenceFailure(err)
		}
	}
	return OK(nil)
}

func (rm *RoomManager) PrevStep(identity Identity) RPCResult {
	rm.mu.Lock()
	defer rm.mu.Unlock()

	p := rm.authorizeLocked(identity)
	if p == nil {
		return Fail("未认证", ErrNotAuthenticated)
	}
	if p.Role != RoleHost {
		return Fail("仅主持人可执行此操作", ErrNotAuthorized)
	}
	if rm.room.Phase != PhaseLive {
		return Fail("请先开始播放后再切换页面", ErrBadRequest)
	}
	if rm.room.CurrentStep > 0 {
		rm.room.CurrentStep--
		rm.room.UpdatedAt = time.Now().UnixMilli()
		if err := rm.saveRoomLocked(); err != nil {
			return persistenceFailure(err)
		}
	}
	return OK(nil)
}

func (rm *RoomManager) UpdatePages(identity Identity, rawPages any) RPCResult {
	rm.mu.Lock()
	defer rm.mu.Unlock()

	p := rm.authorizeLocked(identity)
	if p == nil {
		return Fail("未认证", ErrNotAuthenticated)
	}
	if p.Role != RoleHost {
		return Fail("仅主持人可执行此操作", ErrNotAuthorized)
	}
	if rm.room.Phase != PhaseSetup {
		return Fail("播放阶段不允许调整页面", ErrBadRequest)
	}
	pages, ok := sanitizePagesInput(rawPages)
	if !ok {
		return Fail("页面配置不合法", ErrBadRequest)
	}
	if len(pages) > MaxMeetingPages {
		return Fail(fmt.Sprintf("页面数量不能超过 %d 个", MaxMeetingPages), ErrBadRequest)
	}

	pendingUploads := rm.unreferencedUploadAssetsLocked(rm.applyPagesConfigurationLocked(pages))
	rm.room.UpdatedAt = time.Now().UnixMilli()
	if err := rm.saveRoomLocked(); err != nil {
		return persistenceFailure(err)
	}
	deleteUploadAssets(rm.assets, pendingUploads)
	return OK(buildRoomStateSync(rm.room, p))
}

func (rm *RoomManager) UpdatePageContent(identity Identity, pageIDInput string, content *PageContent) RPCResult {
	rm.mu.Lock()
	defer rm.mu.Unlock()

	p := rm.authorizeLocked(identity)
	if p == nil {
		return Fail("未认证", ErrNotAuthenticated)
	}
	if p.Role != RoleHost {
		return Fail("仅主持人可执行此操作", ErrNotAuthorized)
	}
	if rm.room.Phase != PhaseSetup {
		return Fail("播放阶段不允许编辑页面内容", ErrBadRequest)
	}
	pageID := sanitizePageID(pageIDInput)
	if pageID == "" {
		return Fail("页面 ID 无效", ErrBadRequest)
	}
	exists := false
	for _, pg := range rm.room.Pages {
		if pg.ID == pageID {
			exists = true
			break
		}
	}
	if !exists {
		return Fail("页面不存在", ErrBadRequest)
	}
	removedURLs := pageContentUploadURLs(rm.room.PageContents[pageID], rm.room.ID)
	if content != nil {
		if !isPageContentTypeValid(content.Type) {
			return Fail("内容类型不合法", ErrBadRequest)
		}
		if !rm.isPageContentSizeValid(*content) {
			return Fail("内容体积超出限制，请精简后再保存", ErrBadRequest)
		}
		rm.room.PageContents[pageID] = *content
	} else {
		delete(rm.room.PageContents, pageID)
	}
	pendingUploads := rm.unreferencedUploadAssetsLocked(removedURLs)
	rm.room.UpdatedAt = time.Now().UnixMilli()
	if err := rm.saveRoomLocked(); err != nil {
		return persistenceFailure(err)
	}
	deleteUploadAssets(rm.assets, pendingUploads)
	return OK(buildRoomStateSync(rm.room, p))
}

func (rm *RoomManager) ImportLayoutTemplate(identity Identity, rawTemplate any) RPCResult {
	rm.mu.Lock()
	defer rm.mu.Unlock()

	p := rm.authorizeLocked(identity)
	if p == nil {
		return Fail("未认证", ErrNotAuthenticated)
	}
	if p.Role != RoleHost {
		return Fail("仅主持人可执行此操作", ErrNotAuthorized)
	}
	if rm.room.Phase != PhaseSetup {
		return Fail("播放阶段不允许导入编排模板", ErrBadRequest)
	}
	pages, contents, ok := rm.sanitizeLayoutTemplate(rawTemplate)
	if !ok {
		return Fail("编排模板格式不合法", ErrBadRequest)
	}
	removedURLs := rm.applyPagesConfigurationLocked(pages)
	rm.room.PageContents = contents
	pendingUploads := rm.unreferencedUploadAssetsLocked(removedURLs)
	rm.room.UpdatedAt = time.Now().UnixMilli()
	if err := rm.saveRoomLocked(); err != nil {
		return persistenceFailure(err)
	}
	deleteUploadAssets(rm.assets, pendingUploads)
	return OK(buildRoomStateSync(rm.room, p))
}

func (rm *RoomManager) SubmitWork(identity Identity, pageIDInput, workURLInput, descInput string) RPCResult {
	rm.mu.Lock()
	defer rm.mu.Unlock()

	p := rm.authorizeLocked(identity)
	if p == nil {
		return Fail("未认证", ErrNotAuthenticated)
	}
	if p.Role != RoleParticipant {
		return Fail("仅参与者可提交作品", ErrNotAuthorized)
	}
	if rm.room.Phase != PhaseLive {
		return Fail("仅播放阶段允许提交互动内容", ErrBadRequest)
	}
	pageID := sanitizePageID(pageIDInput)
	if pageID == "" {
		return Fail("页面 ID 无效", ErrBadRequest)
	}
	var targetPage *MeetingPageDefinition
	for i := range rm.room.Pages {
		if rm.room.Pages[i].ID == pageID {
			targetPage = &rm.room.Pages[i]
			break
		}
	}
	if targetPage == nil || targetPage.Kind != "showcase" {
		return Fail("当前页面不支持提交内容", ErrBadRequest)
	}

	desc := sanitizeWorkDescription(descInput)
	if desc == "" {
		return Fail("请填写一句话作品描述（最多 120 字）", ErrBadRequest)
	}
	mode := targetPage.SubmissionMode
	if mode == "" {
		mode = "url"
	}

	var workURL string
	if mode == "image" {
		workURL = NormalizeManagedUploadURLForRoom(workURLInput, rm.room.ID)
	} else {
		workURL = sanitizeHTTPWorkURL(workURLInput)
	}
	if workURL == "" {
		if mode == "image" {
			return Fail("请先上传图片后再提交", ErrBadRequest)
		}
		return Fail("请填写有效的 http/https 作品链接", ErrBadRequest)
	}
	if mode == "image" {
		if rm.assets == nil {
			return Fail("图片存储未就绪", ErrInternal)
		}
		roomID, fileName, found := strings.Cut(strings.TrimPrefix(workURL, UploadURLPrefix+"/"), "/")
		complete, err := rm.assets.HasObject(roomID, fileName)
		if !found || err != nil || !complete {
			return Fail("图片不存在或未上传完成，请重新上传", ErrBadRequest)
		}
		owner := rm.room.UploadOwners[workURL]
		if owner != p.UserID && (owner != "" || p.Works[pageID].URL != workURL) {
			return Fail("只能提交本人上传的图片", ErrNotAuthorized)
		}
	}

	if p.Works == nil {
		p.Works = make(map[string]ParticipantWorkSubmission)
	}
	prev, hadPrev := p.Works[pageID]
	now := time.Now().UnixMilli()
	p.Works[pageID] = ParticipantWorkSubmission{
		URL:         workURL,
		Description: desc,
		UpdatedAt:   now,
	}
	if !p.HasSubmitted {
		p.HasSubmitted = true
		rm.room.Outcomes.SubmittingSessions++
	}
	if mode == "image" {
		rm.room.Outcomes.ImageSubmissions++
	} else {
		rm.room.Outcomes.URLSubmissions++
	}
	var pendingUploads []managedUploadAsset
	if hadPrev && prev.URL != workURL {
		pendingUploads = rm.unreferencedUploadAssetsLocked([]string{prev.URL})
	}
	rm.room.UpdatedAt = now
	if err := rm.saveRoomLocked(); err != nil {
		return persistenceFailure(err)
	}
	deleteUploadAssets(rm.assets, pendingUploads)
	return OK(buildRoomStateSync(rm.room, p))
}

func (rm *RoomManager) UploadImageByTicket(ticketInput, mimeType string, data []byte, pageIDInput string) RPCResult {
	rm.uploadMu.Lock()
	defer rm.uploadMu.Unlock()
	rm.mu.Lock()
	if rm.room == nil {
		rm.mu.Unlock()
		return Fail("房间不存在", ErrRoomNotFound)
	}
	if rm.room.Status != StatusActive {
		rm.mu.Unlock()
		return Fail("房间未处于活动状态", ErrRoomNotActive)
	}
	if rm.room.Phase != PhaseLive {
		rm.mu.Unlock()
		return Fail("仅播放阶段允许上传互动内容", ErrBadRequest)
	}
	ticket := normalizeTicket(ticketInput)
	if ticket == "" {
		rm.mu.Unlock()
		return Fail("无效的 Ticket", ErrInvalidTicket)
	}
	p := findParticipantByTicket(rm.room, ticket)
	if p == nil {
		rm.mu.Unlock()
		return Fail("无效的 Ticket", ErrInvalidTicket)
	}
	if p.Role != RoleParticipant {
		rm.mu.Unlock()
		return Fail("仅参与者可上传图片", ErrNotAuthorized)
	}
	pageID := sanitizePageID(pageIDInput)
	if pageID == "" {
		rm.mu.Unlock()
		return Fail("页面 ID 无效", ErrBadRequest)
	}
	var targetPage *MeetingPageDefinition
	for i := range rm.room.Pages {
		if rm.room.Pages[i].ID == pageID {
			targetPage = &rm.room.Pages[i]
			break
		}
	}
	if targetPage == nil || targetPage.Kind != "showcase" || targetPage.SubmissionMode != "image" {
		rm.mu.Unlock()
		return Fail("当前页面未开启图片提交", ErrBadRequest)
	}
	currentPageID := ""
	if rm.room.CurrentStep >= 0 && rm.room.CurrentStep < len(rm.room.Pages) {
		currentPageID = rm.room.Pages[rm.room.CurrentStep].ID
	}
	if currentPageID != targetPage.ID {
		rm.mu.Unlock()
		return Fail("仅当前互动页允许上传图片", ErrBadRequest)
	}
	participantID := p.UserID
	roomID := rm.room.ID
	rm.mu.Unlock()

	if rm.assets == nil {
		return Fail("存储未就绪", ErrInternal)
	}
	uploadURL, err := PersistImageUpload(rm.assets, rm.cfg, roomID, mimeType, data)
	if err != nil {
		return Fail("请上传有效图片后再提交", ErrBadRequest)
	}
	rm.mu.Lock()
	if !rm.participantUploadValidLocked(roomID, ticket, participantID, pageID) {
		rm.mu.Unlock()
		deleteManagedUploadURL(rm.assets, uploadURL)
		return Fail("参与者或当前页面已变化，请重新上传", ErrBadRequest)
	}
	if rm.room.UploadOwners == nil {
		rm.room.UploadOwners = make(map[string]string)
	}
	rm.room.UploadOwners[uploadURL] = participantID
	if err := rm.saveRoomLocked(); err != nil {
		rm.mu.Unlock()
		deleteManagedUploadURL(rm.assets, uploadURL)
		return persistenceFailure(err)
	}
	rm.mu.Unlock()
	return OK(map[string]string{"url": uploadURL})
}

func (rm *RoomManager) UploadTemplateAsset(ticketInput, mimeType string, data []byte) RPCResult {
	rm.uploadMu.Lock()
	defer rm.uploadMu.Unlock()
	rm.mu.Lock()
	if rm.room == nil {
		rm.mu.Unlock()
		return Fail("房间不存在", ErrRoomNotFound)
	}
	if rm.room.Status != StatusActive {
		rm.mu.Unlock()
		return Fail("房间未处于活动状态", ErrRoomNotActive)
	}
	if rm.room.Phase != PhaseSetup {
		rm.mu.Unlock()
		return Fail("仅编排阶段允许上传模板资源", ErrBadRequest)
	}
	ticket := normalizeTicket(ticketInput)
	p := findParticipantByTicket(rm.room, ticket)
	if p == nil {
		rm.mu.Unlock()
		return Fail("无效的 Ticket", ErrInvalidTicket)
	}
	if p.Role != RoleHost {
		rm.mu.Unlock()
		return Fail("仅主持人可上传模板资源", ErrNotAuthorized)
	}
	roomID := rm.room.ID
	rm.mu.Unlock()

	if rm.assets == nil {
		return Fail("存储未就绪", ErrInternal)
	}
	uploadURL, err := PersistImageUpload(rm.assets, rm.cfg, roomID, mimeType, data)
	if err != nil {
		return Fail("请上传有效图片后再提交", ErrBadRequest)
	}
	rm.mu.Lock()
	if !rm.templateUploadValidLocked(roomID, ticket) {
		rm.mu.Unlock()
		deleteManagedUploadURL(rm.assets, uploadURL)
		return Fail("主持人或编排阶段已变化，请重新上传", ErrBadRequest)
	}
	if rm.room.UploadOwners == nil {
		rm.room.UploadOwners = make(map[string]string)
	}
	rm.room.UploadOwners[uploadURL] = p.UserID
	if err := rm.saveRoomLocked(); err != nil {
		rm.mu.Unlock()
		deleteManagedUploadURL(rm.assets, uploadURL)
		return persistenceFailure(err)
	}
	rm.mu.Unlock()
	return OK(map[string]string{"url": uploadURL})
}

func (rm *RoomManager) participantUploadValidLocked(roomID, ticket, participantID, pageID string) bool {
	if rm.room == nil || rm.room.ID != roomID || rm.room.Status != StatusActive || rm.room.Phase != PhaseLive {
		return false
	}
	participant := findParticipantByTicket(rm.room, ticket)
	if participant == nil || participant.UserID != participantID || participant.Role != RoleParticipant || !participant.Online {
		return false
	}
	return rm.room.CurrentStep >= 0 && rm.room.CurrentStep < len(rm.room.Pages) && rm.room.Pages[rm.room.CurrentStep].ID == pageID
}

func (rm *RoomManager) templateUploadValidLocked(roomID, ticket string) bool {
	if rm.room == nil || rm.room.ID != roomID || rm.room.Status != StatusActive || rm.room.Phase != PhaseSetup {
		return false
	}
	participant := findParticipantByTicket(rm.room, ticket)
	return participant != nil && participant.Role == RoleHost && participant.Online
}

func deleteManagedUploadURL(storage *AssetStorage, uploadURL string) {
	parts := strings.Split(strings.TrimPrefix(uploadURL, UploadURLPrefix+"/"), "/")
	if len(parts) == 2 {
		deleteUploadAssets(storage, []managedUploadAsset{{roomID: parts[0], fileName: parts[1]}})
	}
}

func (rm *RoomManager) RevertUpload(identity Identity, uploadURLInput string) RPCResult {
	rm.mu.Lock()
	defer rm.mu.Unlock()

	p := rm.authorizeLocked(identity)
	if p == nil {
		return Fail("未认证", ErrNotAuthenticated)
	}
	if p.Role != RoleParticipant {
		return Fail("仅参与者可撤销上传", ErrNotAuthorized)
	}
	if rm.room.Status != StatusActive {
		return Fail("房间未处于活动状态", ErrRoomNotActive)
	}
	norm := NormalizeManagedUploadURLForRoom(uploadURLInput, rm.room.ID)
	if norm == "" {
		return Fail("上传地址无效", ErrBadRequest)
	}
	if owner := rm.room.UploadOwners[norm]; owner == "" || owner != p.UserID {
		return Fail("只能撤销本人尚未提交的图片", ErrNotAuthorized)
	}
	for _, content := range rm.room.PageContents {
		for _, referencedURL := range pageContentUploadURLs(content, rm.room.ID) {
			if referencedURL == norm {
				return Fail("页面正在引用该图片，不能撤销", ErrBadRequest)
			}
		}
	}
	for _, work := range p.Works {
		if NormalizeManagedUploadURLForRoom(work.URL, rm.room.ID) == norm {
			return Fail("作品正在引用该图片，请先更新作品", ErrBadRequest)
		}
	}
	delete(rm.room.UploadOwners, norm)
	pendingUploads := rm.unreferencedUploadAssetsLocked([]string{norm})
	rm.room.UpdatedAt = time.Now().UnixMilli()
	if err := rm.saveRoomLocked(); err != nil {
		return persistenceFailure(err)
	}
	deleteUploadAssets(rm.assets, pendingUploads)
	return OK(map[string]bool{"reverted": true})
}

func (rm *RoomManager) LabRequest(identity Identity, action string, payload map[string]any) RPCResult {
	rm.mu.Lock()
	defer rm.mu.Unlock()

	p := rm.authorizeLocked(identity)
	if p == nil {
		return Fail("未认证", ErrNotAuthenticated)
	}
	isHost := p.Role == RoleHost
	if rm.room.Phase != PhaseLive {
		return Fail("请进入播放阶段", ErrBadRequest)
	}
	if payload == nil {
		payload = map[string]any{}
	}
	online := make(map[string]bool, len(rm.room.Participants))
	for id, member := range rm.room.Participants {
		if member.Online {
			online[id] = true
		}
	}

	if action != "view" {
		hostCmd := action == "open" || action == "dispatch" || action == "rescue" || action == "reveal" || action == "close"
		if isHost != hostCmd {
			return Fail("无此权限", ErrNotAuthorized)
		}
		if action == "open" {
			if CurrentPeer(rm.room.PeerRounds) != nil || GetOpenCheckIn(rm.room) != nil {
				return Fail("请先结束投票或进度检查", ErrBadRequest)
			}
			lab := OpenLab(rm.room.Lab, payload)
			if lab == nil {
				return Fail("请确认目标、轮次及上一轮导出。", ErrBadRequest)
			}
			rm.room.Lab = lab
		} else {
			round, okRound := toStrictInt(payload["round"])
			stage, _ := payload["stage"].(string)
			if rm.room.Lab == nil || !okRound || round != rm.room.Lab.Round || LabStage(stage) != rm.room.Lab.Stage {
				return Fail(labStaleMessage, ErrBadRequest)
			}
			var errMsg string
			if isHost {
				errMsg = LabHostAction(rm.room.Lab, action, online)
			} else {
				errMsg = LabParticipantAction(rm.room.Lab, p.UserID, action, payload)
			}
			if errMsg != "" {
				return Fail(errMsg, ErrBadRequest)
			}
		}
		rm.room.UpdatedAt = time.Now().UnixMilli()
		if err := rm.saveRoomLocked(); err != nil {
			return persistenceFailure(err)
		}
	}

	return OK(ProjectLab(rm.room.Lab, p.UserID, isHost, online))
}

func (rm *RoomManager) HostPeer(identity Identity, action string, payload map[string]any) RPCResult {
	rm.mu.Lock()
	defer rm.mu.Unlock()

	p := rm.authorizeLocked(identity)
	if p == nil {
		return Fail("未认证", ErrNotAuthenticated)
	}
	if p.Role != RoleHost {
		return Fail("仅主持人可控制同题再投", ErrNotAuthorized)
	}
	if rm.room.Phase != PhaseLive || GetOpenCheckIn(rm.room) != nil {
		return Fail("请先开始播放并结束进度检查", ErrBadRequest)
	}
	if LabActive(rm.room.Lab) {
		return Fail("请先结束验收工坊", ErrBadRequest)
	}
	if payload == nil {
		payload = map[string]any{}
	}
	if errMsg := AdvancePeer(&rm.room.PeerRounds, action, payload); errMsg != "" {
		return Fail(errMsg, ErrBadRequest)
	}
	rm.room.UpdatedAt = time.Now().UnixMilli()
	if err := rm.saveRoomLocked(); err != nil {
		return persistenceFailure(err)
	}
	return OK(map[string]bool{"done": true})
}

func (rm *RoomManager) PeerStats(identity Identity) RPCResult {
	rm.mu.RLock()
	defer rm.mu.RUnlock()

	p := rm.authorizeLocked(identity)
	if p == nil {
		return Fail("未认证", ErrNotAuthenticated)
	}
	if p.Role != RoleHost {
		return Fail("仅主持人可查看汇总", ErrNotAuthorized)
	}
	active := CurrentPeer(rm.room.PeerRounds)
	var currentTotals *PeerTotals
	if active != nil {
		t := PeerTotalsFor(active)
		currentTotals = &t
	}
	history := make([]PeerView, 0)
	for i := range rm.room.PeerRounds {
		if rm.room.PeerRounds[i].Stage == PeerStageReveal {
			if v := PeerViewFor(&rm.room.PeerRounds[i]); v != nil {
				history = append(history, *v)
			}
		}
	}
	return OK(PeerStats{
		Next:    len(rm.room.PeerRounds) + 1,
		Current: currentTotals,
		History: history,
	})
}

func (rm *RoomManager) AnswerPeer(identity Identity, payload map[string]any) RPCResult {
	rm.mu.Lock()
	defer rm.mu.Unlock()

	p := rm.authorizeLocked(identity)
	if p == nil {
		return Fail("未认证", ErrNotAuthenticated)
	}
	if p.Role != RoleParticipant {
		return Fail("仅参与者可投票", ErrNotAuthorized)
	}
	round := CurrentPeer(rm.room.PeerRounds)
	id, okID := toStrictInt(payload["id"])
	stage, _ := payload["stage"].(string)
	if round == nil ||
		rm.room.Phase != PhaseLive ||
		!okID || id != round.ID ||
		PeerStage(stage) != round.Stage ||
		(round.Stage != PeerStageFirst && round.Stage != PeerStageSecond) {
		return Fail("本轮投票已关闭", ErrBadRequest)
	}
	optIdx, okOpt := toStrictInt(payload["option"])
	if !okOpt || optIdx < 0 || optIdx >= len(round.Options) {
		return Fail("选项无效", ErrBadRequest)
	}
	ballot := fmt.Sprintf("%d:%s", round.ID, round.Stage)
	if p.AnsweredPeer == nil || *p.AnsweredPeer != ballot {
		if round.Stage == PeerStageFirst {
			round.First[optIdx]++
		} else {
			round.Second[optIdx]++
		}
		p.AnsweredPeer = &ballot
		rm.room.UpdatedAt = time.Now().UnixMilli()
		if err := rm.saveRoomLocked(); err != nil {
			return persistenceFailure(err)
		}
	}
	return OK(map[string]string{"ballot": ballot})
}

func (rm *RoomManager) HostCheckIn(identity Identity, action string, roundRaw any) RPCResult {
	rm.mu.Lock()
	defer rm.mu.Unlock()

	p := rm.authorizeLocked(identity)
	if p == nil {
		return Fail("未认证", ErrNotAuthenticated)
	}
	if p.Role != RoleHost {
		return Fail("仅主持人可管理进度检查", ErrNotAuthorized)
	}

	active := GetOpenCheckIn(rm.room)
	switch action {
	case "open":
		if LabActive(rm.room.Lab) {
			return Fail("请先结束验收工坊", ErrBadRequest)
		}
		if CurrentPeer(rm.room.PeerRounds) != nil {
			return Fail("请先结束同题再投", ErrBadRequest)
		}
		if rm.room.Phase != PhaseLive {
			return Fail("仅播放阶段可发起进度检查", ErrBadRequest)
		}
		if active == nil {
			if len(rm.room.CheckIns) >= MaxCheckInRounds {
				return Fail("本场进度检查已达到 20 轮上限", ErrBadRequest)
			}
			rm.room.CheckIns = append(rm.room.CheckIns, CheckInRound{
				Round: len(rm.room.CheckIns) + 1,
				Open:  true,
			})
			rm.room.UpdatedAt = time.Now().UnixMilli()
			if err := rm.saveRoomLocked(); err != nil {
				return persistenceFailure(err)
			}
		}
	case "close":
		roundNum, ok := toStrictInt(roundRaw)
		if !ok || roundNum < 1 {
			return Fail("进度检查轮次无效", ErrBadRequest)
		}
		if roundNum > len(rm.room.CheckIns) {
			return Fail("找不到此轮进度检查", ErrBadRequest)
		}
		target := &rm.room.CheckIns[roundNum-1]
		if target.Open {
			target.Open = false
			rm.room.UpdatedAt = time.Now().UnixMilli()
			if err := rm.saveRoomLocked(); err != nil {
				return persistenceFailure(err)
			}
		}
	case "list":
		// read-only
	default:
		return Fail("未知进度检查操作", ErrBadRequest)
	}

	out := make([]CheckInRound, len(rm.room.CheckIns))
	copy(out, rm.room.CheckIns)
	return OK(out)
}

func (rm *RoomManager) AnswerCheckIn(identity Identity, roundRaw any, choiceRaw any) RPCResult {
	rm.mu.Lock()
	defer rm.mu.Unlock()

	p := rm.authorizeLocked(identity)
	if p == nil {
		return Fail("未认证", ErrNotAuthenticated)
	}
	if p.Role != RoleParticipant {
		return Fail("仅参与者可答复进度检查", ErrNotAuthorized)
	}
	choice, _ := choiceRaw.(string)
	if !IsCheckInChoice(choice) {
		return Fail("请选择一项进度", ErrBadRequest)
	}
	roundNum, ok := toStrictInt(roundRaw)
	if !ok || roundNum < 1 {
		return Fail("进度检查轮次无效", ErrBadRequest)
	}
	if p.AnsweredCheckInRound != nil && *p.AnsweredCheckInRound == roundNum {
		return OK(map[string]int{"round": roundNum})
	}
	active := GetOpenCheckIn(rm.room)
	if rm.room.Phase != PhaseLive || active == nil || roundNum != active.Round {
		return Fail("此轮进度检查已结束", ErrBadRequest)
	}
	switch choice {
	case "ready":
		active.Ready++
	case "moreTime":
		active.MoreTime++
	case "help":
		active.Help++
	}
	r := active.Round
	p.AnsweredCheckInRound = &r
	rm.room.UpdatedAt = time.Now().UnixMilli()
	if err := rm.saveRoomLocked(); err != nil {
		return persistenceFailure(err)
	}
	return OK(map[string]int{"round": active.Round})
}

func (rm *RoomManager) GetOutcomes(identity Identity) RPCResult {
	rm.mu.RLock()
	defer rm.mu.RUnlock()

	p := rm.authorizeLocked(identity)
	if p == nil {
		return Fail("未认证", ErrNotAuthenticated)
	}
	if p.Role != RoleHost {
		return Fail("仅主持人可导出统计", ErrNotAuthorized)
	}
	return OK(rm.room.Outcomes)
}

func (rm *RoomManager) OnClientDisconnected(clientID string) bool {
	if clientID == "" {
		return false
	}
	rm.mu.Lock()
	defer rm.mu.Unlock()

	ident, ok := rm.clientToIdentity[clientID]
	delete(rm.clientToIdentity, clientID)
	if !ok || rm.room == nil {
		return false
	}
	p, exists := rm.room.Participants[ident.UserID]
	if !exists || p.SessionID != ident.SessionID {
		return false
	}
	if p.ClientID != clientID {
		return false
	}
	p.ClientID = ""
	p.Online = false
	p.LastSeenAt = time.Now().UnixMilli()
	rm.room.UpdatedAt = p.LastSeenAt
	if err := rm.saveRoomLocked(); err != nil {
		return false
	}
	return true
}

func (rm *RoomManager) CleanupExpired(now time.Time) CleanupResult {
	rm.uploadMu.Lock()
	defer rm.uploadMu.Unlock()
	rm.mu.Lock()
	defer rm.mu.Unlock()

	var res CleanupResult
	if rm.room == nil {
		return res
	}
	nowMs := now.UnixMilli()
	graceMs := rm.cfg.DisconnectGrace.Milliseconds()

	var expired []*RoomParticipant
	for _, p := range rm.room.Participants {
		if !p.Online && nowMs-p.LastSeenAt > graceMs {
			expired = append(expired, p)
		}
	}
	if len(expired) > 0 {
		var removedURLs []string
		for _, p := range expired {
			removedURLs = append(removedURLs, collectManagedUploadURLs(p.Works, rm.room.ID)...)
			ForgetLabMember(rm.room.Lab, p.UserID)
			delete(rm.room.Participants, p.UserID)
			rm.forgetParticipantUploadsLocked(p.UserID)
			if p.ClientID != "" {
				delete(rm.clientToIdentity, p.ClientID)
			}
		}
		pendingUploads := rm.unreferencedUploadAssetsLocked(removedURLs)
		rm.room.UpdatedAt = nowMs
		if err := rm.saveRoomLocked(); err != nil {
			res.Errors = append(res.Errors, err)
			return res
		}
		for _, p := range expired {
			res.RemovedParticipants = append(res.RemovedParticipants, toPublicParticipant(p))
		}
		deleteUploadAssets(rm.assets, pendingUploads)
	}

	if _, hostAlive := rm.room.Participants[rm.room.HostID]; !hostAlive {
		if err := rm.closeRoomLocked(); err != nil {
			res.Errors = append(res.Errors, err)
		} else {
			res.ClosedRooms = append(res.ClosedRooms, CloseReasonHostTimeout)
		}
	}
	return res
}

func (rm *RoomManager) CheckTicket(ticketInput string) bool {
	rm.mu.RLock()
	defer rm.mu.RUnlock()
	if rm.room == nil {
		return false
	}
	return findParticipantByTicket(rm.room, normalizeTicket(ticketInput)) != nil
}

func (rm *RoomManager) IsHostAuthorized(identity Identity, ticketInput string) bool {
	rm.mu.RLock()
	defer rm.mu.RUnlock()
	if rm.room == nil {
		return false
	}
	if p := rm.authorizeLocked(identity); p != nil && p.Role == RoleHost {
		return true
	}
	if ticket := normalizeTicket(ticketInput); ticket != "" {
		if p := findParticipantByTicket(rm.room, ticket); p != nil && p.Role == RoleHost {
			return true
		}
	}
	return false
}

func (rm *RoomManager) IsAnyAuthorized(identity Identity, ticketInput string) bool {
	rm.mu.RLock()
	defer rm.mu.RUnlock()
	if rm.room == nil {
		return false
	}
	if rm.authorizeLocked(identity) != nil {
		return true
	}
	if ticket := normalizeTicket(ticketInput); ticket != "" {
		if findParticipantByTicket(rm.room, ticket) != nil {
			return true
		}
	}
	return false
}

func (rm *RoomManager) GetPublicSnapshot() *PublicRoomSnapshot {
	rm.mu.RLock()
	defer rm.mu.RUnlock()
	if rm.room == nil {
		return nil
	}
	snap := buildPublicRoomSnapshot(rm.room)
	return &snap
}

func (rm *RoomManager) authorizeLocked(identity Identity) *RoomParticipant {
	if rm.room == nil || identity.UserID == "" || identity.SessionID == "" {
		return nil
	}
	p, ok := rm.room.Participants[identity.UserID]
	if !ok || p.SessionID != identity.SessionID {
		return nil
	}
	return p
}

func (rm *RoomManager) detachClientLocked(clientID string) error {
	if clientID == "" {
		return nil
	}
	oldIdent, ok := rm.clientToIdentity[clientID]
	if !ok {
		return nil
	}
	delete(rm.clientToIdentity, clientID)
	if rm.room == nil {
		return nil
	}
	oldP, exists := rm.room.Participants[oldIdent.UserID]
	if !exists || oldP.SessionID != oldIdent.SessionID {
		return nil
	}
	oldP.ClientID = ""
	oldP.Online = false
	oldP.LastSeenAt = time.Now().UnixMilli()
	rm.room.UpdatedAt = oldP.LastSeenAt
	return rm.saveRoomLocked()
}

func (rm *RoomManager) saveRoomLocked() error {
	if rm.room == nil {
		err := rm.store.ClearAll()
		rm.recordStorageResultLocked("clear room", err)
		if err != nil {
			return err
		}
		rm.committedRoom = nil
		rm.committedClients = make(map[string]Identity)
		return nil
	}
	if err := rm.store.SaveRoom(rm.room); err != nil {
		rm.recordStorageResultLocked("save room", err)
		rm.room = cloneRoom(rm.committedRoom)
		rm.clientToIdentity = make(map[string]Identity, len(rm.committedClients))
		for clientID, identity := range rm.committedClients {
			rm.clientToIdentity[clientID] = identity
		}
		return err
	}
	rm.recordStorageResultLocked("save room", nil)
	rm.committedRoom = cloneRoom(rm.room)
	rm.committedClients = make(map[string]Identity, len(rm.clientToIdentity))
	for clientID, identity := range rm.clientToIdentity {
		rm.committedClients[clientID] = identity
	}
	return nil
}

func persistenceFailure(err error) RPCResult {
	if errors.Is(err, errRoomStateTooLarge) {
		return Fail("房间数据总量超过 32 MiB，请精简画布或拆分场次后再保存", ErrBadRequest)
	}
	return storageFailure()
}

func (rm *RoomManager) closeRoomLocked() error {
	if rm.room == nil {
		return nil
	}
	roomID := rm.room.ID
	previous := rm.room
	err := rm.store.ClearAll()
	rm.recordStorageResultLocked("clear room", err)
	if err != nil {
		rm.room = previous
		return err
	}
	rm.clientToIdentity = make(map[string]Identity)
	rm.committedClients = make(map[string]Identity)
	rm.room = nil
	rm.committedRoom = nil
	if rm.assets != nil && roomID != "" {
		if err := rm.assets.DeleteRoom(roomID); err != nil {
			log.Printf("closed room %s left upload files requiring manual cleanup: %v", roomID, err)
		}
	}
	return nil
}

func (rm *RoomManager) applyPagesConfigurationLocked(pages []MeetingPageDefinition) []string {
	var removedURLs []string
	for _, content := range rm.room.PageContents {
		removedURLs = append(removedURLs, pageContentUploadURLs(content, rm.room.ID)...)
	}
	rm.room.Pages = pages
	validIDs := make(map[string]bool, len(pages))
	showcaseModes := make(map[string]string)
	for _, pg := range pages {
		validIDs[pg.ID] = true
		if pg.Kind == "showcase" {
			mode := pg.SubmissionMode
			if mode == "" {
				mode = "url"
			}
			showcaseModes[pg.ID] = mode
		}
	}

	for pid := range rm.room.PageContents {
		if !validIDs[pid] {
			delete(rm.room.PageContents, pid)
		}
	}

	for _, p := range rm.room.Participants {
		if len(p.Works) == 0 {
			continue
		}
		for pid, sub := range p.Works {
			mode, isShowcase := showcaseModes[pid]
			if !isShowcase || !isValidSubmissionForMode(sub, mode, rm.room.ID) {
				if norm := NormalizeManagedUploadURLForRoom(sub.URL, rm.room.ID); norm != "" {
					removedURLs = append(removedURLs, norm)
				}
				delete(p.Works, pid)
			}
		}
		if len(p.Works) == 0 {
			p.Works = nil
		}
	}
	return removedURLs
}

type managedUploadAsset struct {
	roomID   string
	fileName string
}

func pageContentUploadURLs(content PageContent, roomID string) []string {
	if content.Type == "image" {
		if normalized := NormalizeManagedUploadURLForRoom(content.Content, roomID); normalized != "" {
			return []string{normalized}
		}
		return nil
	}
	if content.Type != "canvas" {
		return nil
	}
	var scene any
	if json.Unmarshal([]byte(content.Content), &scene) != nil {
		return nil
	}
	urls := make([]string, 0)
	var visit func(any)
	visit = func(value any) {
		switch typed := value.(type) {
		case map[string]any:
			for _, child := range typed {
				visit(child)
			}
		case []any:
			for _, child := range typed {
				visit(child)
			}
		case string:
			if normalized := NormalizeManagedUploadURLForRoom(typed, roomID); normalized != "" {
				urls = append(urls, normalized)
			}
		}
	}
	visit(scene)
	return urls
}

func (rm *RoomManager) PruneOrphanUploads() error {
	if rm.assets == nil {
		return nil
	}
	rm.mu.RLock()
	defer rm.mu.RUnlock()
	activeRoomID := ""
	retained := make(map[string]bool)
	if rm.room != nil {
		activeRoomID = rm.room.ID
		for url := range rm.room.UploadOwners {
			if normalized := NormalizeManagedUploadURLForRoom(url, activeRoomID); normalized != "" {
				retained[path.Base(normalized)] = true
			}
		}
		for _, participant := range rm.room.Participants {
			for _, work := range participant.Works {
				if normalized := NormalizeManagedUploadURLForRoom(work.URL, activeRoomID); normalized != "" {
					retained[path.Base(normalized)] = true
				}
			}
		}
		for _, content := range rm.room.PageContents {
			for _, url := range pageContentUploadURLs(content, activeRoomID) {
				retained[path.Base(url)] = true
			}
		}
	}
	return rm.assets.PruneOrphans(activeRoomID, func(fileName string) bool {
		return retained[fileName]
	})
}

func (rm *RoomManager) forgetParticipantUploadsLocked(userID string) {
	for url, owner := range rm.room.UploadOwners {
		if owner == userID {
			delete(rm.room.UploadOwners, url)
		}
	}
}

func (rm *RoomManager) unreferencedUploadAssetsLocked(urls []string) []managedUploadAsset {
	if rm.room == nil || len(urls) == 0 {
		return nil
	}
	referenced := make(map[string]bool)
	for _, p := range rm.room.Participants {
		for _, sub := range p.Works {
			if norm := NormalizeManagedUploadURLForRoom(sub.URL, rm.room.ID); norm != "" {
				referenced[norm] = true
			}
		}
	}
	for _, content := range rm.room.PageContents {
		for _, norm := range pageContentUploadURLs(content, rm.room.ID) {
			referenced[norm] = true
		}
	}
	assets := make([]managedUploadAsset, 0, len(urls))
	seen := make(map[string]bool)
	for _, raw := range urls {
		norm := NormalizeManagedUploadURLForRoom(raw, rm.room.ID)
		if norm == "" || referenced[norm] || seen[norm] {
			continue
		}
		seen[norm] = true
		parts := strings.Split(strings.TrimPrefix(norm, UploadURLPrefix+"/"), "/")
		if len(parts) == 2 {
			assets = append(assets, managedUploadAsset{roomID: parts[0], fileName: parts[1]})
		}
	}
	return assets
}

func deleteUploadAssets(storage *AssetStorage, assets []managedUploadAsset) {
	if storage == nil {
		return
	}
	for _, asset := range assets {
		if err := storage.DeleteObject(asset.roomID, asset.fileName); err != nil {
			log.Printf("upload cleanup failed for room %s: %v", asset.roomID, err)
		}
	}
}

func (rm *RoomManager) isPageContentSizeValid(c PageContent) bool {
	if c.Type == "canvas" {
		return len(c.Content) <= rm.cfg.MaxPageContentCanvasBytes
	}
	return len(c.Content) <= rm.cfg.MaxPageContentTextBytes
}

func (rm *RoomManager) sanitizeLayoutTemplate(raw any) ([]MeetingPageDefinition, map[string]PageContent, bool) {
	m, ok := raw.(map[string]any)
	if !ok || m == nil {
		return nil, nil, false
	}
	version, okV := toStrictInt(m["version"])
	if !okV || version != 1 {
		return nil, nil, false
	}
	pages, okPages := sanitizePagesInput(m["pages"])
	if !okPages || len(pages) > MaxMeetingPages {
		return nil, nil, false
	}
	validIDs := make(map[string]bool, len(pages))
	for _, pg := range pages {
		validIDs[pg.ID] = true
	}

	contents := make(map[string]PageContent)
	if m["pageContents"] == nil {
		return pages, contents, true
	}
	entries, okEntries := m["pageContents"].([]any)
	if !okEntries {
		return nil, nil, false
	}
	for _, item := range entries {
		pair, okPair := item.([]any)
		if !okPair || len(pair) != 2 {
			return nil, nil, false
		}
		pid := sanitizePageID(fmt.Sprint(pair[0]))
		if pid == "" || !validIDs[pid] {
			return nil, nil, false
		}
		cm, okC := pair[1].(map[string]any)
		if !okC || cm == nil {
			return nil, nil, false
		}
		cType, _ := cm["type"].(string)
		cVal, okVal := cm["content"].(string)
		if !isPageContentTypeValid(cType) || !okVal {
			return nil, nil, false
		}
		pc := PageContent{Type: cType, Content: cVal}
		if !rm.isPageContentSizeValid(pc) {
			return nil, nil, false
		}
		contents[pid] = pc
	}
	return pages, contents, true
}

func buildPublicRoomSnapshot(room *Room) PublicRoomSnapshot {
	var openRound *int
	if ci := GetOpenCheckIn(room); ci != nil {
		r := ci.Round
		openRound = &r
	}
	entries := make([]PageContentEntry, 0, len(room.PageContents))
	for pid, content := range room.PageContents {
		cp := content
		entries = append(entries, PageContentEntry{PageID: pid, Content: &cp})
	}
	sort.Slice(entries, func(i, j int) bool { return entries[i].PageID < entries[j].PageID })

	pages := make([]MeetingPageDefinition, len(room.Pages))
	copy(pages, room.Pages)

	return PublicRoomSnapshot{
		RoomID:           room.ID,
		RoomCode:         room.Code,
		Title:            room.Title,
		Status:           room.Status,
		Phase:            room.Phase,
		CurrentStep:      room.CurrentStep,
		HostID:           room.HostID,
		OpenCheckInRound: openRound,
		Peer:             PeerViewFor(CurrentPeer(room.PeerRounds)),
		Lab:              LabBadgeFor(room.Lab),
		Participants:     getPublicParticipants(room),
		Pages:            pages,
		PageContents:     entries,
	}
}

func buildRoomStateSync(room *Room, me *RoomParticipant) RoomStateSync {
	snap := buildPublicRoomSnapshot(room)
	syncData := RoomStateSync{
		RoomID:               room.ID,
		RoomCode:             room.Code,
		Title:                room.Title,
		Participants:         snap.Participants,
		HostID:               room.HostID,
		Status:               room.Status,
		Phase:                room.Phase,
		CurrentStep:          room.CurrentStep,
		Pages:                snap.Pages,
		UserID:               me.UserID,
		UserRole:             me.Role,
		SessionID:            me.SessionID,
		Ticket:               me.Ticket,
		OpenCheckInRound:     snap.OpenCheckInRound,
		AnsweredCheckInRound: me.AnsweredCheckInRound,
		Peer:                 snap.Peer,
		Lab:                  snap.Lab,
		AnsweredPeer:         me.AnsweredPeer,
	}
	if len(snap.PageContents) > 0 {
		syncData.PageContents = snap.PageContents
	}
	return syncData
}

func getPublicParticipants(room *Room) []PublicParticipant {
	out := make([]PublicParticipant, 0, len(room.Participants))
	for _, p := range room.Participants {
		out = append(out, toPublicParticipant(p))
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Role != out[j].Role {
			return out[i].Role == RoleHost
		}
		if out[i].JoinedAt != out[j].JoinedAt {
			return out[i].JoinedAt < out[j].JoinedAt
		}
		return out[i].UserID < out[j].UserID
	})
	return out
}

func toPublicParticipant(p *RoomParticipant) PublicParticipant {
	var works map[string]ParticipantWorkSubmission
	if len(p.Works) > 0 {
		works = make(map[string]ParticipantWorkSubmission, len(p.Works))
		for k, v := range p.Works {
			works[k] = v
		}
	}
	return PublicParticipant{
		UserID:   p.UserID,
		UserName: p.UserName,
		Role:     p.Role,
		JoinedAt: p.JoinedAt,
		Works:    works,
	}
}

func stripControlChars(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
		if r < 32 || r == 0x7f {
			continue
		}
		b.WriteRune(r)
	}
	return b.String()
}

func truncateRunes(s string, maxRunes int) string {
	if utf8.RuneCountInString(s) <= maxRunes {
		return s
	}
	runes := []rune(s)
	return string(runes[:maxRunes])
}

func sanitizeUserName(raw string) string {
	return truncateRunes(strings.TrimSpace(stripControlChars(raw)), 32)
}

func sanitizeTitle(raw string) string {
	return truncateRunes(strings.TrimSpace(stripControlChars(raw)), 64)
}

func sanitizePageID(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	return truncateRunes(trimmed, 120)
}

func sanitizeWorkDescription(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || utf8.RuneCountInString(trimmed) > MaxWorkDescriptionRunes {
		return ""
	}
	return trimmed
}

func sanitizeHTTPWorkURL(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || len(trimmed) > MaxWorkURLLength {
		return ""
	}
	u, err := url.Parse(trimmed)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return ""
	}
	return u.String()
}

func sanitizeParticipantLimit(raw any, fallback int) (int, bool) {
	if raw == nil {
		return fallback, true
	}
	n, ok := toStrictInt(raw)
	if !ok || n < RoomParticipantLimitMin || n > RoomParticipantLimitMax {
		return 0, false
	}
	return n, true
}

func isPageContentTypeValid(t string) bool {
	return t == "canvas" || t == "image" || t == "url" || t == "html" || t == "markdown"
}

func sanitizePagesInput(raw any) ([]MeetingPageDefinition, bool) {
	arr, ok := raw.([]any)
	if !ok {
		return nil, false
	}
	seen := make(map[string]bool, len(arr))
	pages := make([]MeetingPageDefinition, 0, len(arr))
	for _, item := range arr {
		m, okM := item.(map[string]any)
		if !okM || m == nil {
			return nil, false
		}
		idRaw, _ := m["id"].(string)
		kind, _ := m["kind"].(string)
		theme, okTheme := toStrictInt(m["theme"])
		titleRaw, _ := m["title"].(string)

		id := sanitizePageID(idRaw)
		title := truncateRunes(strings.TrimSpace(stripControlChars(titleRaw)), MaxPageTitleRunes)
		if id == "" || title == "" || seen[id] || !okTheme {
			return nil, false
		}
		if (kind == "canvas" && theme != 1) || (kind == "showcase" && theme != 3) || (kind != "canvas" && kind != "showcase") {
			return nil, false
		}
		seen[id] = true

		if kind == "showcase" {
			mode := "url"
			if m["submissionMode"] != nil {
				sm, okSM := m["submissionMode"].(string)
				if !okSM || (sm != "url" && sm != "image") {
					return nil, false
				}
				mode = sm
			}
			ranking := true
			if m["rankingEnabled"] != nil {
				rb, okRB := m["rankingEnabled"].(bool)
				if !okRB {
					return nil, false
				}
				ranking = rb
			}
			pages = append(pages, MeetingPageDefinition{
				ID:             id,
				Kind:           kind,
				Theme:          theme,
				Title:          title,
				SubmissionMode: mode,
				RankingEnabled: &ranking,
			})
		} else {
			pages = append(pages, MeetingPageDefinition{
				ID:    id,
				Kind:  kind,
				Theme: theme,
				Title: title,
			})
		}
	}
	return pages, true
}

func isValidSubmissionForMode(sub ParticipantWorkSubmission, mode, roomID string) bool {
	if sanitizeWorkDescription(sub.Description) == "" {
		return false
	}
	if mode == "image" {
		return NormalizeManagedUploadURLForRoom(sub.URL, roomID) != ""
	}
	return sanitizeHTTPWorkURL(sub.URL) != ""
}

func collectManagedUploadURLs(works map[string]ParticipantWorkSubmission, roomID string) []string {
	var out []string
	for _, sub := range works {
		if norm := NormalizeManagedUploadURLForRoom(sub.URL, roomID); norm != "" {
			out = append(out, norm)
		}
	}
	return out
}

func normalizeTicket(ticket string) string {
	return strings.ToUpper(strings.TrimSpace(ticket))
}

func findParticipantByTicket(room *Room, normalizedTicket string) *RoomParticipant {
	if room == nil || normalizedTicket == "" {
		return nil
	}
	for _, p := range room.Participants {
		if normalizeTicket(p.Ticket) == normalizedTicket {
			return p
		}
	}
	return nil
}

func isUserNameTaken(room *Room, userName string) bool {
	target := strings.ToLower(strings.TrimSpace(userName))
	if target == "" {
		return false
	}
	for _, p := range room.Participants {
		if strings.ToLower(strings.TrimSpace(p.UserName)) == target {
			return true
		}
	}
	return false
}

func audienceCount(room *Room) int {
	cnt := 0
	for _, p := range room.Participants {
		if p.Role == RoleParticipant {
			cnt++
		}
	}
	return cnt
}

func generateHostTicket() string {
	return "HOST-" + randomHexUpper(6)
}

func generateParticipantTicket(room *Room) string {
	for i := 0; i < 20; i++ {
		cand := "TKT-" + randomHexUpper(6)
		if findParticipantByTicket(room, cand) == nil {
			return cand
		}
	}
	return "TKT-" + randomHexUpper(6)
}

func generateRoomCode() string {
	const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
	var buf [6]byte
	_, _ = rand.Read(buf[:])
	out := make([]byte, 6)
	for i, b := range buf {
		out[i] = alphabet[int(b)%len(alphabet)]
	}
	return string(out)
}

func randomHexUpper(numBytes int) string {
	b := make([]byte, numBytes)
	_, _ = rand.Read(b)
	return strings.ToUpper(hex.EncodeToString(b))
}
