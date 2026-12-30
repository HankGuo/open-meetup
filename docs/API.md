# API and realtime protocol

This document describes the production Go service. The legacy Node + Socket.IO implementation under `server/` is a compatibility target and uses different transport code.

All production requests are same-origin. No internet API is required.

## HTTP endpoints

### `GET /health`

```json
{
  "status": "ok",
  "engine": "pocketbase-go",
  "activeRooms": 1,
  "activeClients": 4,
  "disconnectGraceMs": 300000,
  "socketPingIntervalMs": 10000,
  "socketPingTimeoutMs": 10000,
  "llmConfigured": false,
  "storageDegraded": false,
  "lanUrls": ["http://192.168.1.20:8080"]
}
```

The two socket timing fields are retained for client compatibility. Realtime transport uses SSE heartbeats rather than Socket.IO packets.

### `GET /api/room/current`

Returns `{ "exists": false }` or a room summary:

```json
{
  "exists": true,
  "id": "room-uuid",
  "code": "AB12CD34",
  "title": "Neighbourhood design review",
  "participantLimit": 50,
  "status": "active",
  "phase": "live",
  "currentStep": 0,
  "totalPages": 2,
  "hostId": "user-uuid"
}
```

### `POST /api/room/ticket-check`

Checks a ticket without placing it in the URL or access log.

```json
{ "ticket": "TKT-ABC12345" }
```

Responses:

- `200`: `{ "valid": true }` for a current host or participant ticket.
- `200`: `{ "valid": false, "error": "Ticket invalid or room unavailable." }` for an unknown ticket.
- `400`: missing ticket or malformed JSON.
- `429`: ticket-check rate limit exceeded. The client preserves the stored ticket in this case.

### `POST /api/uploads/image`

Participant image upload during the live phase.

Headers:

```text
Content-Type: image/png
X-Open-Meetup-Ticket: TKT-ABC12345
X-Open-Meetup-Page-Id: showcase-page-id
```

The body is raw image bytes. A successful response is:

```json
{ "url": "/uploads/<roomId>/<fileName>" }
```

### `POST /api/uploads/template-asset`

Host-only image upload during setup. It uses the ticket and content-type headers above, without a page ID.

### `GET /uploads/{roomId}/{fileName}`

Serves an asset belonging to the active room. Responses include `Content-Security-Policy: sandbox`, `X-Content-Type-Options: nosniff` and `Cache-Control: private, no-store`. SVG is rejected by default and is forced to download when explicitly enabled.

### Co-creation summary and reports

| Endpoint                                | Authorization    | Result                                                     |
| --------------------------------------- | ---------------- | ---------------------------------------------------------- |
| `GET /api/cocreate/config`              | Host             | Sanitized local/LAN model configuration                    |
| `POST /api/cocreate/config`             | Host             | Update in-memory configuration                             |
| `POST /api/cocreate/aggregate`          | Host             | Deterministic local summary or configured LAN model result |
| `POST /api/cocreate/aggregate?stream=1` | Host             | SSE `chunk` and `done` events                              |
| `GET /api/cocreate/summary`             | Any current seat | Cached summary or local preview                            |
| `GET /api/rooms/{code}/report.md`       | Host             | Markdown report download                                   |
| `GET /api/rooms/{code}/report.html`     | Host             | Self-contained HTML report download                        |

Report and configuration endpoints accept the identity headers below or `X-Open-Meetup-Ticket` with a host ticket. `{code}` accepts a room code, room ID or `current` when that room is active.

## JSON RPC

### Request

`POST /api/rpc/{action}`

Headers:

```text
Content-Type: application/json
X-Open-Meetup-Client-Id: browser-generated-client-uuid
X-Open-Meetup-User-Id: user-uuid
X-Open-Meetup-Session-Id: session-uuid
```

Identity headers are needed for authenticated actions after create/join. The client ID binds the RPC action to its SSE connection.

Responses use the same envelope for successes and domain failures:

```ts
type RPCResult<T> = { success: true; data: T } | { success: false; error: { message: string; code: string } };
```

Common error codes include `BAD_REQUEST`, `NOT_AUTHENTICATED`, `NOT_AUTHORIZED`, `SESSION_ACTIVE`, `SESSION_EXPIRED`, `ROOM_NOT_FOUND`, `ROOM_FULL`, `RATE_LIMITED` and `STORAGE_UNAVAILABLE`. A storage failure means the mutation was not acknowledged; refresh the authoritative state before retrying.

### Room lifecycle

| Action           | Payload                                            | Role / behavior                                           |
| ---------------- | -------------------------------------------------- | --------------------------------------------------------- |
| `room:create`    | `{ userName, title, password, participantLimit? }` | Create the single active room                             |
| `room:join`      | `{ userName, ticket? }`                            | Join with a unique nickname or restore a ticket           |
| `room:reconnect` | `{ userId, sessionId }`                            | Restore an existing session                               |
| `room:leave`     | `{}`                                               | Participant leaves; host departure closes the room        |
| `room:end`       | `{}`                                               | Host ends the room and clears active state                |
| `room:kick`      | `{ userId }`                                       | Host removes a participant and their unreferenced uploads |
| `room:outcomes`  | `{}`                                               | Host receives aggregate participation counters            |

A ticket bound to another live client is rejected with `SESSION_ACTIVE`. Reconnecting does not create a second participation session.

### Host navigation and composition

- `control:start-live`, `control:return-setup`, `control:next`, `control:prev`: `{}`.
- `pages:update`: `{ pages: MeetingPageDefinition[] }`.
- `page:update`: `{ pageId, content: { type, content } | null }`.
- `layout:import`: `{ template }`.

Page structure and content editing are setup-only. Returning to setup closes the current check-in and peer round, and refuses to discard an active Field Lab.

### Participant work

- `work:submit`: `{ pageId, url, description }`. URL mode accepts HTTP(S); image mode accepts a managed upload URL for the current room.
- `upload:revert`: `{ url }`. Removes the caller's own unreferenced, unsubmitted managed upload. Host assets and files referenced by works, image pages or Excalidraw scenes are protected.

### Check-in

| Action            | Role        | Payload                   |
| ----------------- | ----------- | ------------------------- |
| `check-in:open`   | Host, live  | `{}`                      |
| `check-in:list`   | Host        | `{}`                      |
| `check-in:close`  | Host        | `{ round }`               |
| `check-in:answer` | Participant | `{ round, choice: "ready" | "moreTime" | "help" }` |

One session can answer once per round. Public state exposes only `openCheckInRound`; the participant's own answer is returned in their private synchronization response. At most 20 aggregate rounds are retained with the room and included in SQLite recovery.

### Peer instruction

- `peer:start`: host supplies `{ id, draft: { prompt, options } }`.
- `peer:advance`: host supplies the current `{ id, stage }` to move first → discuss → second → reveal.
- `peer:stop`: host closes the active question.
- `peer:vote`: participant supplies `{ id, stage, option }` for the current ballot; `option` is the zero-based option index.
- `peer:stats`: returns the host's aggregate current/history projection.

Group distributions are hidden until the reveal threshold is met. Reconnecting does not duplicate a ballot.

### Field Lab

Public state contains only `lab: null | { round, stage }`. Private projections use the `LabView` contract in `internal/meetup/lab.go`; do not forward one participant's response to another client.

- Any current seat: `lab:view`.
- Host: `lab:open`, `lab:dispatch`, optional `lab:rescue`, `lab:reveal`, `lab:close`.
- Participant: `lab:enroll` or `lab:withdraw` while collecting; non-enrolled participants can offer `lab:help` during trial.
- Assigned tester: `lab:record` for first trial and `lab:repeat` for verification.
- Owner: `lab:change` with the fix and retest method.

Stages are `collect → trial → repair → closed`. Writes require the exact current round and stage, are first-write-only and derive identity from the authenticated session. Only the original tester can complete verification.

## Server-Sent Events

Connect with:

```text
GET /api/realtime/events?clientId=<uuid>
```

The stream starts with `connected` and a server-confirmed client ID. Identity is bound by the authenticated RPC, never by URL credentials. A heartbeat comment is sent every 15 seconds. `room:create`, `room:join` and `room:reconnect` require an active stream and return HTTP `400` when that binding is absent or lost.

| Event              | Payload                                                                              |
| ------------------ | ------------------------------------------------------------------------------------ |
| `state:sync`       | Participants, phase, current step, pages, check-in/peer/lab badges; no page contents |
| `content:update`   | `{ entries: Array<[pageId, PageContent                                               | null]> }` |
| `content:reset`    | `{ pageContents: Array<[pageId, PageContent]> }`                                     |
| `room:closed`      | `{ reason }`                                                                         |
| `room:kicked`      | `{}` to the removed client                                                           |
| `rate:limited`     | `{ windowMs }`                                                                       |
| `cocreate:summary` | Latest aggregate summary                                                             |

A stalled client cannot block broadcast to other participants. A full queue closes the affected stream, transitions its seat offline and lets the browser reconnect for an authoritative snapshot. Replacement of a client ID closes only the older stream while preserving its room binding; a stale cleanup or overflow cannot remove the replacement.

## Security and persistence constraints

- Production APIs use an explicit allowlist. PocketBase's admin UI and generic collection APIs are disabled.
- Cross-origin writes return `403`. Non-JSON RPC writes return `415`; oversized bodies return `413`, and truncated declared bodies return `400`.
- Listening beyond loopback requires an explicit non-default host password. Host passwords are compared in constant time and repeated failures are locked out per IP.
- Authorization is enforced by the Go `RoomManager`, not by hidden UI controls. Tickets in live use cannot be silently taken over by another tab.
- Uploads are checked by magic bytes, declared MIME, size, room quota and normalized path. Files are written to a temporary file and atomically renamed.
- Participant image ownership is fail-closed. A participant cannot submit another person's pending image, revert a host asset or revert an image already referenced by a work/page. Page-image and Excalidraw-file references are protected.
- Upload completion revalidates the current room, ticket, role, phase and current page before recording ownership.
- Every mutation is persisted before acknowledgement. A committed in-memory room/client snapshot restores a failed mutation even if a subsequent store read would also fail.
- Old upload files become deletion candidates before mutation, but are deleted only after the new room state is saved. Startup pruning removes unreferenced leftovers and closed-room directories.
- Page contents share `32 MiB` and room metadata has a separate `4 MiB` limit. They are persisted in separate SQLite collections with unchanged-content detection. Legacy single-snapshot rooms migrate during startup recovery. Exceeding a budget returns `BAD_REQUEST`; the previous state remains intact.
- Active room state is stored in PocketBase SQLite and restored on restart. An explicit room end clears durable state before broadcasting closure; a clear failure leaves the host able to retry.
- Browser storage keeps tickets and Field Lab drafts. These drafts are scoped by user, round, stage and task, and are removed by the application's credential cleanup.
