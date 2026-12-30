package meetup

import (
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"sync"

	"github.com/pocketbase/dbx"
	"github.com/pocketbase/pocketbase/core"
)

const (
	MeetupRoomsCollectionName        = "meetup_rooms"
	MeetupPageContentsCollectionName = "meetup_page_contents"
	activeRoomSlotKey                = "active"
	maxRoomStateJSONBytes            = 4 * 1024 * 1024
	maxRoomPageContentBytes          = 32 * 1024 * 1024
	maxRPCJSONBodyBytes              = maxRoomPageContentBytes + 2*1024*1024
)

var errRoomStateTooLarge = errors.New("room state exceeds its byte budget")

// EnsureMeetupCollections idempotently creates the PocketBase SQLite collections
// required by Open Meetup.
func EnsureMeetupCollections(app core.App) error {
	if _, err := app.FindCollectionByNameOrId(MeetupRoomsCollectionName); err != nil {
		col := core.NewBaseCollection(MeetupRoomsCollectionName)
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
		if err := app.Save(col); err != nil {
			return err
		}
	}
	if _, err := app.FindCollectionByNameOrId(MeetupPageContentsCollectionName); err != nil {
		col := core.NewBaseCollection(MeetupPageContentsCollectionName)
		col.Fields.Add(
			&core.TextField{Name: "room_id", Required: true, Max: 128},
			&core.TextField{Name: "page_id", Required: true, Max: 128},
			&core.JSONField{Name: "content", Required: true, MaxSize: maxRoomPageContentBytes},
		)
		col.AddIndex("idx_meetup_page_room_page", true, "room_id, page_id", "")
		if err := app.Save(col); err != nil {
			return err
		}
	}
	return nil
}

type pageContentVersion struct {
	digest    [32]byte
	size      int
	persisted bool
}

// PocketBaseRoomStore persists room metadata separately from immutable page-content strings.
type PocketBaseRoomStore struct {
	app          core.App
	mu           sync.Mutex
	pageVersions map[string]pageContentVersion
}

func NewPocketBaseRoomStore(app core.App) (*PocketBaseRoomStore, error) {
	if err := EnsureMeetupCollections(app); err != nil {
		return nil, err
	}
	return &PocketBaseRoomStore{app: app, pageVersions: make(map[string]pageContentVersion)}, nil
}

func (s *PocketBaseRoomStore) LoadRoom() (*Room, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	record, err := s.app.FindFirstRecordByData(MeetupRoomsCollectionName, "slot", activeRoomSlotKey)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			s.pageVersions = make(map[string]pageContentVersion)
			return nil, nil
		}
		return nil, err
	}
	jsonBytes, err := rawJSON(record.GetRaw("state_json"))
	if err != nil {
		return nil, err
	}
	if len(jsonBytes) == 0 || string(jsonBytes) == "null" {
		s.pageVersions = make(map[string]pageContentVersion)
		return nil, nil
	}

	var room Room
	if err := json.Unmarshal(jsonBytes, &room); err != nil {
		return nil, err
	}
	ensureRoomMaps(&room)
	records, err := s.app.FindRecordsByFilter(MeetupPageContentsCollectionName, "room_id = {:roomID}", "", 0, 0, dbx.Params{"roomID": room.ID})
	if err != nil {
		return nil, err
	}
	persistedPages := make(map[string]bool, len(records))
	for _, record := range records {
		persistedPages[record.GetString("page_id")] = true
		raw, err := rawJSON(record.GetRaw("content"))
		if err != nil {
			return nil, err
		}
		var content PageContent
		if err := json.Unmarshal(raw, &content); err != nil {
			return nil, err
		}
		room.PageContents[record.GetString("page_id")] = content
	}
	versions := make(map[string]pageContentVersion, len(room.PageContents))
	for pageID, content := range room.PageContents {
		raw, err := json.Marshal(content)
		if err != nil {
			return nil, err
		}
		versions[pageVersionKey(room.ID, pageID)] = pageContentVersion{
			digest: pageContentDigest(content), size: len(raw), persisted: persistedPages[pageID],
		}
	}
	s.pageVersions = versions
	return &room, nil
}

func (s *PocketBaseRoomStore) SaveRoom(room *Room) error {
	if room == nil {
		return s.ClearAll()
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	metadata := *room
	metadata.PageContents = nil
	stateBytes, err := json.Marshal(&metadata)
	if err != nil {
		return err
	}
	if len(stateBytes) > maxRoomStateJSONBytes {
		return errRoomStateTooLarge
	}
	versions := make(map[string]pageContentVersion, len(room.PageContents))
	changed := make(map[string][]byte)
	totalPageBytes := 0
	for pageID, content := range room.PageContents {
		key := pageVersionKey(room.ID, pageID)
		digest := pageContentDigest(content)
		version, exists := s.pageVersions[key]
		if !exists || version.digest != digest {
			raw, err := json.Marshal(content)
			if err != nil {
				return err
			}
			version = pageContentVersion{digest: digest, size: len(raw)}
			changed[pageID] = raw
		}
		versions[key] = version
		totalPageBytes += version.size
	}
	if totalPageBytes > maxRoomPageContentBytes {
		return errRoomStateTooLarge
	}

	err = s.app.RunInTransaction(func(txApp core.App) error {
		roomCollection, err := txApp.FindCollectionByNameOrId(MeetupRoomsCollectionName)
		if err != nil {
			return err
		}
		roomRecord, err := txApp.FindFirstRecordByData(roomCollection, "slot", activeRoomSlotKey)
		if err != nil {
			if !errors.Is(err, sql.ErrNoRows) {
				return err
			}
			roomRecord = core.NewRecord(roomCollection)
			roomRecord.Set("slot", activeRoomSlotKey)
		}
		subCount := 0
		for _, participant := range room.Participants {
			subCount += len(participant.Works)
		}
		roomRecord.Set("room_id", room.ID)
		roomRecord.Set("code", room.Code)
		roomRecord.Set("title", room.Title)
		roomRecord.Set("status", string(room.Status))
		roomRecord.Set("phase", string(room.Phase))
		roomRecord.Set("participant_count", len(room.Participants))
		roomRecord.Set("submission_count", subCount)
		roomRecord.Set("saved_at", room.UpdatedAt)
		roomRecord.Set("state_json", string(stateBytes))
		if err := txApp.Save(roomRecord); err != nil {
			return err
		}
		if len(changed) == 0 && samePersistedPageSet(s.pageVersions, versions) {
			return nil
		}

		pageCollection, err := txApp.FindCollectionByNameOrId(MeetupPageContentsCollectionName)
		if err != nil {
			return err
		}
		records, err := txApp.FindRecordsByFilter(pageCollection, "room_id = {:roomID}", "", 0, 0, dbx.Params{"roomID": room.ID})
		if err != nil {
			return err
		}
		existing := make(map[string]*core.Record, len(records))
		for _, record := range records {
			existing[record.GetString("page_id")] = record
		}
		for pageID, content := range room.PageContents {
			if existing[pageID] == nil {
				if _, pending := changed[pageID]; !pending {
					raw, err := json.Marshal(content)
					if err != nil {
						return err
					}
					changed[pageID] = raw
				}
			}
		}
		for pageID, raw := range changed {
			record := existing[pageID]
			if record == nil {
				record = core.NewRecord(pageCollection)
				record.Set("room_id", room.ID)
				record.Set("page_id", pageID)
			}
			record.Set("content", string(raw))
			if err := txApp.Save(record); err != nil {
				return err
			}
			delete(existing, pageID)
		}
		for pageID := range room.PageContents {
			delete(existing, pageID)
		}
		for _, record := range existing {
			if err := txApp.Delete(record); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	for key, version := range versions {
		version.persisted = true
		versions[key] = version
	}
	s.pageVersions = versions
	return nil
}

func samePersistedPageSet(current, desired map[string]pageContentVersion) bool {
	if len(current) != len(desired) {
		return false
	}
	for key, version := range current {
		if _, exists := desired[key]; !exists || !version.persisted {
			return false
		}
	}
	return true
}

func (s *PocketBaseRoomStore) ClearAll() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	err := s.app.RunInTransaction(func(txApp core.App) error {
		record, err := txApp.FindFirstRecordByData(MeetupRoomsCollectionName, "slot", activeRoomSlotKey)
		if err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return nil
			}
			return err
		}
		records, err := txApp.FindRecordsByFilter(MeetupPageContentsCollectionName, "room_id = {:roomID}", "", 0, 0, dbx.Params{"roomID": record.GetString("room_id")})
		if err != nil {
			return err
		}
		for _, page := range records {
			if err := txApp.Delete(page); err != nil {
				return err
			}
		}
		return txApp.Delete(record)
	})
	if err == nil {
		s.pageVersions = make(map[string]pageContentVersion)
	}
	return err
}

func pageVersionKey(roomID, pageID string) string {
	return roomID + "\x00" + pageID
}

func pageContentDigest(content PageContent) [32]byte {
	hash := sha256.New()
	_, _ = hash.Write([]byte(content.Type))
	_, _ = hash.Write([]byte{0})
	_, _ = hash.Write([]byte(content.Content))
	var digest [32]byte
	copy(digest[:], hash.Sum(nil))
	return digest
}

func rawJSON(raw any) ([]byte, error) {
	switch value := raw.(type) {
	case []byte:
		return value, nil
	case string:
		return []byte(value), nil
	default:
		return json.Marshal(value)
	}
}
