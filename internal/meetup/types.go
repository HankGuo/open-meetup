package meetup

import (
	"encoding/json"
	"fmt"
)

type UserRole string

const (
	RoleHost        UserRole = "host"
	RoleParticipant UserRole = "participant"
)

type MeetingStatus string

const (
	StatusActive MeetingStatus = "active"
	StatusEnded  MeetingStatus = "ended"
)

type MeetingPhase string

const (
	PhaseSetup MeetingPhase = "setup"
	PhaseLive  MeetingPhase = "live"
)

type RoomCloseReason string

const (
	CloseReasonHostLeft       RoomCloseReason = "HOST_LEFT"
	CloseReasonHostEnded      RoomCloseReason = "HOST_ENDED"
	CloseReasonHostTimeout    RoomCloseReason = "HOST_TIMEOUT"
	CloseReasonServerShutdown RoomCloseReason = "SERVER_SHUTDOWN"
)

type ErrorCode string

const (
	ErrBadRequest         ErrorCode = "BAD_REQUEST"
	ErrInvalidTicket      ErrorCode = "INVALID_TICKET"
	ErrInvalidPassword    ErrorCode = "INVALID_PASSWORD"
	ErrRoomExists         ErrorCode = "ROOM_EXISTS"
	ErrRoomNotFound       ErrorCode = "ROOM_NOT_FOUND"
	ErrRoomClosed         ErrorCode = "ROOM_CLOSED"
	ErrRoomFull           ErrorCode = "ROOM_FULL"
	ErrNotAuthenticated   ErrorCode = "NOT_AUTHENTICATED"
	ErrNotAuthorized      ErrorCode = "NOT_AUTHORIZED"
	ErrSessionExpired     ErrorCode = "SESSION_EXPIRED"
	ErrRoomNotActive      ErrorCode = "ROOM_NOT_ACTIVE"
	ErrUserNotFound       ErrorCode = "USER_NOT_FOUND"
	ErrSessionActive      ErrorCode = "SESSION_ACTIVE"
	ErrRateLimited        ErrorCode = "RATE_LIMITED"
	ErrInternal           ErrorCode = "INTERNAL_ERROR"
	ErrStorageUnavailable ErrorCode = "STORAGE_UNAVAILABLE"
)

type ErrorResponse struct {
	Message string    `json:"message"`
	Code    ErrorCode `json:"code"`
}

type RPCResult struct {
	Success bool
	Data    any
	Error   *ErrorResponse
}

func (r RPCResult) MarshalJSON() ([]byte, error) {
	if r.Success {
		return json.Marshal(struct {
			Success bool `json:"success"`
			Data    any  `json:"data"`
		}{
			Success: true,
			Data:    r.Data,
		})
	}
	errVal := ErrorResponse{Message: "Internal error", Code: ErrInternal}
	if r.Error != nil {
		errVal = *r.Error
	}
	return json.Marshal(struct {
		Success bool          `json:"success"`
		Error   ErrorResponse `json:"error"`
	}{
		Success: false,
		Error:   errVal,
	})
}

func OK(data any) RPCResult {
	return RPCResult{Success: true, Data: data}
}

func Fail(message string, code ErrorCode) RPCResult {
	return RPCResult{
		Success: false,
		Error: &ErrorResponse{
			Message: message,
			Code:    code,
		},
	}
}

type Identity struct {
	UserID    string `json:"userId"`
	SessionID string `json:"sessionId"`
}

type ParticipantWorkSubmission struct {
	URL         string `json:"url"`
	Description string `json:"description"`
	UpdatedAt   int64  `json:"updatedAt"`
}

type RoomParticipant struct {
	UserID               string                               `json:"userId"`
	UserName             string                               `json:"userName"`
	Role                 UserRole                             `json:"role"`
	JoinedAt             int64                                `json:"joinedAt"`
	SessionID            string                               `json:"sessionId"`
	ClientID             string                               `json:"clientId,omitempty"`
	Online               bool                                 `json:"online"`
	LastSeenAt           int64                                `json:"lastSeenAt"`
	HasSubmitted         bool                                 `json:"hasSubmitted,omitempty"`
	AnsweredCheckInRound *int                                 `json:"answeredCheckInRound,omitempty"`
	AnsweredPeer         *string                              `json:"answeredPeer,omitempty"`
	Ticket               string                               `json:"ticket,omitempty"`
	Works                map[string]ParticipantWorkSubmission `json:"works,omitempty"`
}

type PublicParticipant struct {
	UserID   string                               `json:"userId"`
	UserName string                               `json:"userName"`
	Role     UserRole                             `json:"role"`
	JoinedAt int64                                `json:"joinedAt"`
	Works    map[string]ParticipantWorkSubmission `json:"works,omitempty"`
}

type PageContent struct {
	Type    string `json:"type"`
	Content string `json:"content"`
}

// PageContentEntry marshals/unmarshals as the 2-element tuple [pageId, content|null]
// expected by the React client.
type PageContentEntry struct {
	PageID  string
	Content *PageContent
}

func (e PageContentEntry) MarshalJSON() ([]byte, error) {
	return json.Marshal([2]any{e.PageID, e.Content})
}

func (e *PageContentEntry) UnmarshalJSON(data []byte) error {
	var raw []json.RawMessage
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	if len(raw) != 2 {
		return fmt.Errorf("expected 2-element page content entry, got %d", len(raw))
	}
	if err := json.Unmarshal(raw[0], &e.PageID); err != nil {
		return err
	}
	if string(raw[1]) == "null" {
		e.Content = nil
		return nil
	}
	var c PageContent
	if err := json.Unmarshal(raw[1], &c); err != nil {
		return err
	}
	e.Content = &c
	return nil
}

type MeetingPageDefinition struct {
	ID             string `json:"id"`
	Theme          int    `json:"theme"`
	Kind           string `json:"kind"`
	Title          string `json:"title"`
	SubmissionMode string `json:"submissionMode,omitempty"`
	RankingEnabled *bool  `json:"rankingEnabled,omitempty"`
}

type WorkshopOutcomes struct {
	JoinedSessions     int `json:"joinedSessions"`
	SubmittingSessions int `json:"submittingSessions"`
	URLSubmissions     int `json:"urlSubmissions"`
	ImageSubmissions   int `json:"imageSubmissions"`
}

type CheckInRound struct {
	Round    int  `json:"round"`
	Open     bool `json:"open"`
	Ready    int  `json:"ready"`
	MoreTime int  `json:"moreTime"`
	Help     int  `json:"help"`
}

type Room struct {
	ID               string                      `json:"id"`
	Code             string                      `json:"code"`
	Title            string                      `json:"title"`
	ParticipantLimit int                         `json:"participantLimit"`
	Outcomes         WorkshopOutcomes            `json:"outcomes"`
	CheckIns         []CheckInRound              `json:"checkIns"`
	PeerRounds       []PeerRound                 `json:"peerRounds"`
	Lab              *Lab                        `json:"lab,omitempty"`
	CoCreateSummary  *CoCreateSummary            `json:"coCreateSummary,omitempty"`
	HostID           string                      `json:"hostId"`
	Participants     map[string]*RoomParticipant `json:"participants"`
	Status           MeetingStatus               `json:"status"`
	Phase            MeetingPhase                `json:"phase"`
	CurrentStep      int                         `json:"currentStep"`
	CreatedAt        int64                       `json:"createdAt"`
	UpdatedAt        int64                       `json:"updatedAt"`
	Pages            []MeetingPageDefinition     `json:"pages"`
	PageContents     map[string]PageContent      `json:"pageContents"`
	UploadOwners     map[string]string           `json:"uploadOwners,omitempty"`
}

type RoomStateSync struct {
	RoomID               string                  `json:"roomId,omitempty"`
	RoomCode             string                  `json:"roomCode,omitempty"`
	Title                string                  `json:"title"`
	Participants         []PublicParticipant     `json:"participants"`
	HostID               string                  `json:"hostId"`
	Status               MeetingStatus           `json:"status"`
	Phase                MeetingPhase            `json:"phase"`
	CurrentStep          int                     `json:"currentStep"`
	Pages                []MeetingPageDefinition `json:"pages"`
	UserID               string                  `json:"userId"`
	UserRole             UserRole                `json:"userRole"`
	SessionID            string                  `json:"sessionId"`
	Ticket               string                  `json:"ticket,omitempty"`
	OpenCheckInRound     *int                    `json:"openCheckInRound"`
	AnsweredCheckInRound *int                    `json:"answeredCheckInRound"`
	Peer                 *PeerView               `json:"peer"`
	Lab                  *LabBadge               `json:"lab"`
	AnsweredPeer         *string                 `json:"answeredPeer"`
	PageContents         []PageContentEntry      `json:"pageContents,omitempty"`
}

type StateSyncEvent struct {
	Participants     []PublicParticipant     `json:"participants"`
	Status           MeetingStatus           `json:"status"`
	Phase            MeetingPhase            `json:"phase"`
	CurrentStep      int                     `json:"currentStep"`
	HostID           string                  `json:"hostId"`
	OpenCheckInRound *int                    `json:"openCheckInRound"`
	Peer             *PeerView               `json:"peer"`
	Lab              *LabBadge               `json:"lab"`
	Pages            []MeetingPageDefinition `json:"pages"`
}

type PublicRoomSnapshot struct {
	RoomID           string                  `json:"roomId"`
	RoomCode         string                  `json:"roomCode"`
	Title            string                  `json:"title"`
	Status           MeetingStatus           `json:"status"`
	Phase            MeetingPhase            `json:"phase"`
	CurrentStep      int                     `json:"currentStep"`
	HostID           string                  `json:"hostId"`
	OpenCheckInRound *int                    `json:"openCheckInRound"`
	Peer             *PeerView               `json:"peer"`
	Lab              *LabBadge               `json:"lab"`
	Participants     []PublicParticipant     `json:"participants"`
	Pages            []MeetingPageDefinition `json:"pages"`
	PageContents     []PageContentEntry      `json:"pageContents"`
}
