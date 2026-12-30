# ADR 0001: LAN runtime and component reuse

Status: accepted, 2026-12-31.

## Decision

Serve one active workshop from a Go `1.27.5` binary with PocketBase `0.40.6`, embedded SQLite and an embedded React `18.3.1` SPA. `npm start` and the standalone binary use the same production path. The legacy Node implementation remains a compatibility test target until shared protocol types move out of `server/`.

Keep the product-specific room assignment, private projections, peer instruction, Field Lab and ticket authorization in the Go domain layer. Reuse focused, maintained libraries for commodity capabilities:

| Capability                        | Component and locked version               | Project-owned adapter                                                                |
| --------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------ |
| Persistence and process lifecycle | PocketBase `0.40.6`                        | Single-room snapshot, migration, authorization and route allowlist                   |
| Canvas                            | Excalidraw `0.18.1`                        | Lazy editor, viewport normalization, scene serialization                             |
| ZIP                               | JSZip `3.10.2`                             | Template schema, entry/decompression budgets and asset upload recovery               |
| IndexedDB                         | idb `8.0.4` (ISC)                          | Template retention, deterministic LRU and storage-failure presentation               |
| Browser automation                | Playwright `1.58.2`                        | Isolated server lifecycle, two-device journeys, 50-client load and video composition |
| Realtime                          | Browser EventSource + the tested Go broker | Identity-bound private events and reconnect-to-snapshot semantics                    |

The SSE adapter stays small because its room identity, slow-client closure and private projection rules are product behavior. Any future migration to PocketBase's native realtime transport must first demonstrate equivalent targeted delivery, connection replacement and backpressure behavior. The existing RPC and browser contract should remain stable.

## Consequences

- The runtime needs no Node, Docker, Redis, external database or cloud account.
- Room metadata and page contents use separate SQLite collections. Hot operations write the small room snapshot; content hashes skip unchanged canvases. Page contents share a `32 MiB` aggregate budget, and metadata has a separate `4 MiB` limit. Legacy single-snapshot rooms migrate during startup recovery.
- `main.go`, `internal/meetup/` and `client/` are the production code paths. New behavior must be tested there, not only against the legacy compatibility server.
- Dependency upgrades keep lockfile versions and existing adapters. Release checks include npm production audit and Go OSV scanning.
- Vendor links: [PocketBase](https://github.com/pocketbase/pocketbase), [Excalidraw](https://github.com/excalidraw/excalidraw), [JSZip](https://github.com/Stuk/jszip), [idb](https://github.com/jakearchibald/idb), [Playwright](https://github.com/microsoft/playwright). Versions refer to the repository lockfiles, not a claim that each is the newest upstream release.

## Data and asset invariants

1. Mutations are acknowledged only after the store accepts them.
2. A committed in-memory snapshot and client map restore failed mutations without depending on another successful database read.
3. Participant, host and upload changes share a consistent lock order: `uploadMu` before `mu`.
4. Old files become deletion candidates before mutation, but actual deletion happens after a successful room commit.
5. Ownership is fail-closed for participant image submissions. Page images and Excalidraw file references are protected from cleanup.
6. Full SSE queues close the affected stream. Only that exact client generation may be removed, and its seat is transitioned offline exactly once.
7. An explicit room-end first clears durable state. File cleanup errors are logged; startup pruning retries removal of unreferenced files.

These invariants are covered by unit/integration tests, injected store failures, real SSE connections, upload/close concurrency and production-browser journeys.
