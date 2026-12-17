package meetup

import (
	"database/sql"
	"encoding/json"
	"errors"
	"sync"

	"github.com/pocketbase/pocketbase/core"
)

const (
	MeetupRoomsCollectionName = "meetup_rooms"
	activeRoomSlotKey         = "active"
	maxRoomStateJSONBytes     = 32 * 1024 * 1024
)

// EnsureMeetupCollections idempotently creates the PocketBase SQLite collections
// required by Open Meetup.
func EnsureMeetupCollections(app core.App) error {
	_, err := app.FindCollectionByNameOrId(MeetupRoomsCollectionName)
	if err == nil {
		return nil
	}

	col := core.NewBaseCollection(MeetupRoomsCollectionName)
	// Keep default nil API rules so only server-side Go code & superusers can access raw room state.
	col.Fields.Add(
		&core.TextField{Name: "slot", Required: true, Max: 32},
		&core.TextField{Name: "room_id", Max: 128},
		&core.TextField{Name: "code", Max: 32},
		&core.TextField{Name: "title", Max: 128},
		&core.TextField{Name: "status", Max: 32},
		&core.TextField{Name: "phase", Max: 32},
		&core.NumberField{Name: "participant_count", OnlyInt: true},
		&core.NumberField{Name: "submission_count", OnlyInt: true},
		&core.NumberField{Name: "saved_at", OnlyInt: true},
		&core.JSONField{Name: "state_json", MaxSize: maxRoomStateJSONBytes},
	)
	col.AddIndex("idx_meetup_rooms_slot", true, "slot", "")
	return app.Save(col)
}

// PocketBaseRoomStore persists the active room state in PocketBase's embedded SQLite DB.
type PocketBaseRoomStore struct {
	app core.App
	mu  sync.Mutex
}

func NewPocketBaseRoomStore(app core.App) (*PocketBaseRoomStore, error) {
	if err := EnsureMeetupCollections(app); err != nil {
		return nil, err
	}
	return &PocketBaseRoomStore{app: app}, nil
}

func (s *PocketBaseRoomStore) LoadRoom() (*Room, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	record, err := s.app.FindFirstRecordByData(MeetupRoomsCollectionName, "slot", activeRoomSlotKey)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, nil
		}
		return nil, err
	}

	raw := record.GetRaw("state_json")
	var jsonBytes []byte
	switch v := raw.(type) {
	case []byte:
		jsonBytes = v
	case string:
		jsonBytes = []byte(v)
	default:
		b, mErr := json.Marshal(v)
		if mErr != nil {
			return nil, mErr
		}
		jsonBytes = b
	}
	if len(jsonBytes) == 0 || string(jsonBytes) == "null" {
		return nil, nil
	}

	var room Room
	if err := json.Unmarshal(jsonBytes, &room); err != nil {
		return nil, err
	}
	ensureRoomMaps(&room)
	return &room, nil
}

func (s *PocketBaseRoomStore) SaveRoom(room *Room) error {
	if room == nil {
		return s.ClearAll()
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	col, err := s.app.FindCollectionByNameOrId(MeetupRoomsCollectionName)
	if err != nil {
		return err
	}

	record, err := s.app.FindFirstRecordByData(col, "slot", activeRoomSlotKey)
	if err != nil {
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		record = core.NewRecord(col)
		record.Set("slot", activeRoomSlotKey)
	}

	stateBytes, err := json.Marshal(room)
	if err != nil {
		return err
	}

	subCount := 0
	for _, p := range room.Participants {
		subCount += len(p.Works)
	}

	record.Set("room_id", room.ID)
	record.Set("code", room.Code)
	record.Set("title", room.Title)
	record.Set("status", string(room.Status))
	record.Set("phase", string(room.Phase))
	record.Set("participant_count", len(room.Participants))
	record.Set("submission_count", subCount)
	record.Set("saved_at", room.UpdatedAt)
	record.Set("state_json", string(stateBytes))

	return s.app.Save(record)
}

func (s *PocketBaseRoomStore) ClearAll() error {
	s.mu.Lock()
	defer s.mu.Unlock()

	record, err := s.app.FindFirstRecordByData(MeetupRoomsCollectionName, "slot", activeRoomSlotKey)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		return err
	}
	return s.app.Delete(record)
}
