# PocketBase Go Single-Binary Architecture (Wave 4)

Open Meetup now compiles into a **single self-contained Go executable** powered by [PocketBase](https://pocketbase.io/) Framework mode (`github.com/pocketbase/pocketbase`) with the built React SPA (`client/dist`) embedded via `go:embed`.

- **Zero runtime dependencies**: No Node.js, no Redis, no Docker required at the venue — copy one binary and run `./open-meetup serve`.
- **Embedded SQLite persistence & restart recovery**: Active room state (participants, tickets, pages, canvas contents, submissions, Field Lab missions/retests, Peer Instruction rounds, and check-ins) persists atomically to PocketBase's embedded SQLite collection (`meetup_rooms`) and recovers automatically across server restarts.
- **Native REST + SSE realtime transport**: Replaces Socket.IO with lightweight `/api/realtime/events` Server-Sent Events (SSE) and `/api/rpc/{action}` JSON RPC endpoints.
- **LAN-first optional BYOK CoCreate Aggregator**: Supports streaming OpenAI-compatible `/v1/chat/completions` clustering (`OPEN_MEETUP_LLM_BASE_URL`, `OPEN_MEETUP_LLM_API_KEY`, `OPEN_MEETUP_LLM_MODEL`, or runtime host UI settings) and silently degrades to deterministic local offline keyword/theme clustering (`mode: "offline_fallback"`) with zero errors when unconfigured or offline.
- **One-click Co-Creation Outcome Reports**: Export complete workshop reports as Markdown (`GET /api/rooms/{code}/report.md`) or 100% self-contained single-file HTML (`GET /api/rooms/{code}/report.html`, zero external CDN links).

## Build the Single Binary

```bash
# 1. Build the React frontend bundle (embedded into the Go binary via go:embed)
npm install --workspace client --ignore-scripts
npm run build --workspace client

# 2. Compile the single executable
go build -o open-meetup .
```

## Run Locally / On Venue LAN

```bash
# Default data dir: ./pb_data, default HTTP listen address: 127.0.0.1:8090
./open-meetup serve --http=0.0.0.0:8080 --host-password=my-workshop-secret
```

### Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `HOST_PASSWORD` | `12345678` | Host room creation password (can also pass `--host-password`) |
| `OPEN_MEETUP_DATA_DIR` | `./pb_data` | PocketBase SQLite data & uploaded assets directory (or `--dir=...`) |
| `MAX_PARTICIPANTS_PER_ROOM` | `50` | Default participant limit (`1`–`500`) |
| `DISCONNECT_GRACE_MS` | `300000` | Reconnect grace window before offline seats expire |
| `OPEN_MEETUP_LLM_BASE_URL` | *(empty)* | Optional OpenAI-compatible API base URL (e.g. `https://api.openai.com/v1`) |
| `OPEN_MEETUP_LLM_API_KEY` | *(empty)* | Optional BYOK API key (kept in memory only; never persisted to SQLite) |
| `OPEN_MEETUP_LLM_MODEL` | `gpt-4o-mini` | Optional model identifier for streaming co-creation clustering |
| `OPEN_MEETUP_LLM_TIMEOUT_MS` | `20000` | Upstream LLM timeout before silent offline fallback |

## New API Endpoints

### Realtime & RPC
- `GET /api/realtime/events?clientId=<id>[&userId=...&sessionId=...]` — SSE stream pushing `connected`, `state:sync`, `content:update`, `content:reset`, `room:closed`, `room:kicked`, `rate:limited`, `cocreate:summary`.
- `POST /api/rpc/{action}` — Executes room/control/pages/work/check-in/peer/lab actions with `X-Open-Meetup-Client-Id`, `X-Open-Meetup-User-Id`, `X-Open-Meetup-Session-Id` headers.

### CoCreate Aggregator (BYOK + Offline Fallback)
- `GET /api/cocreate/config` *(host)* — Inspect BYOK LLM configuration status (never returns full API key).
- `POST /api/cocreate/config` *(host)* — Update runtime `{ baseUrl, apiKey, model }` in memory (clear `apiKey` to return to offline-only mode).
- `POST /api/cocreate/aggregate[?stream=1]` *(host)* — Runs clustering (streaming SSE `chunk` + `done` events when `?stream=1`, or JSON response). Never fails on offline/upstream error — silently returns `mode: "offline_fallback"`.
- `GET /api/cocreate/summary` *(authenticated)* — Returns the latest cached or offline-computed summary.

### Co-Creation Outcome Report Export
- `GET /api/rooms/{code}/report.md` *(host; accepts room code, room ID, or `current`)* — Download complete Markdown workshop report.
- `GET /api/rooms/{code}/report.html` *(host; accepts room code, room ID, or `current`)* — Download 100% self-contained single-file HTML report (zero external CDN resources, print-ready, XSS-escaped).

## Verification & 50-Client Stress Test

```bash
# Go unit, integration, restart-recovery, streaming LLM mock, report, and 50-client concurrent load tests
go test -race ./...

# End-to-end 50-client live binary smoke test
go build -o /tmp/open-meetup-test .
node scripts/smoke-50-clients.cjs --binary /tmp/open-meetup-test --count 50
rm -f /tmp/open-meetup-test
```
