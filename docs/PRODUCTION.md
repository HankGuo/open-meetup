# Production operations for a trusted LAN

The production target is one facilitator computer, one active room and participant browsers that can reach that computer over the venue LAN. The Go binary serves the complete application and uses a local data directory.

## Before the event

1. Build and test on the facilitator machine or copy the tested binary for its operating system and architecture.
2. Select a unique host password for the event. Do not reuse a participant ticket as that password.
3. Permit the selected TCP port through the host firewall on the intended local interface only. Disable router port forwarding and public network sharing.
4. Confirm that the venue access point allows participant devices to reach the host. “Client isolation” commonly blocks this path.
5. Start the service, open a printed LAN address from a phone, and save the host ticket in a separate safe place.
6. Rehearse with the internet uplink disabled. Participant-supplied external URLs need their own network path; `/demo-work.html` is the local example.

```bash
npm ci
npx playwright install chromium
npm test
npm run test:client:coverage
npm run test:go:coverage
npm run test:e2e:load
npm run lint
npm run format
npm audit --omit=dev --registry=https://registry.npmjs.org
go run github.com/google/osv-scanner/cmd/osv-scanner@v1.9.2 scan -L go.mod --config osv-scanner.toml
npm run licenses
npm start -- --host-password='use-a-unique-local-secret' --port 8080
npm run logs
```

`npm start` and a direct binary launch generate a strong password when none is supplied. Save it before letting participants join. The standalone binary accepts `serve --http=0.0.0.0:8080 --host-password='use-a-unique-local-secret'`.

Use `npm stop` for the source-checkout CLI, or send `SIGTERM` to a directly launched process. Export required outcomes before intentionally ending a room.

## Capacity and budgets

| Budget                   | Default / limit                                             | Operational meaning                                                                                                                                   |
| ------------------------ | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Active rooms             | `1`                                                         | One facilitator process owns the current event.                                                                                                       |
| Participants             | `50` by default; `1–500` accepted                           | `50` is the tested virtual-client reference point. A larger configured value requires a new load test.                                                |
| Pages                    | `30`                                                        | Applies to canvas and showcase pages together.                                                                                                        |
| Page-content JSON        | `32 MiB` total                                              | Every canvas and page shares this budget; unchanged pages are not rewritten during votes/check-ins. Oversized mutations are rejected and rolled back. |
| Room metadata JSON       | `4 MiB`                                                     | Includes participants, page definitions and workshop progress, stored separately from page content.                                                   |
| Canvas content           | `8,000,000` bytes by default                                | Configurable below the aggregate room budget, with protocol allowance for RPC metadata.                                                               |
| Image upload             | `4,000,000` bytes by default                                | MIME and magic bytes must agree. SVG is disabled by default.                                                                                          |
| Uploaded assets          | `256 MiB` per room by default                               | Upload reservation and close operations share a lock to prevent quota races.                                                                          |
| Template ZIP             | `64 MiB`, `128` file entries, `128 MiB` decompressed assets | Limits browser memory use before import. Template metadata is capped at `2 MiB`.                                                                      |
| Browser template library | `12` templates, `160 MiB` total                             | IndexedDB with deterministic oldest-first eviction. Storage failures are shown separately from ZIP download.                                          |

## Live-event recovery

- **Participant refresh:** the browser presents its saved ticket. Network failure and rate limiting preserve it; a server-confirmed invalid ticket can be replaced.
- **Participant disconnect:** the seat remains for the configured grace period. An unfinished first trial may be reassigned by the facilitator; original-tester verification remains unresolved when that tester is gone.
- **Host process restart:** start with the same data directory. SQLite restores the room and marks seats for reconnection. Tickets and workshop progress are retained.
- **Slow SSE client:** a full queue closes that stream. Reconnection obtains an authoritative snapshot instead of silently skipping a content update.
- **Storage failure:** the action reports `STORAGE_UNAVAILABLE` and the previous committed snapshot remains authoritative. `/health.storageDegraded` records the latest persistence attempt. Retry after restoring disk availability and refreshing the room state; an error toast is not a successful submission.
- **Interrupted upload:** the server writes a temporary file and atomically renames it after completion. Startup pruning removes unreferenced leftovers and old room directories; any pruning error is logged for operator review.

## Outcomes and shutdown

1. Save the full HTML report and the required anonymous CSVs.
2. Have participants save their personal improvement sheets themselves.
3. Confirm that templates needed on another host have been downloaded as ZIPs; the IndexedDB library belongs to that browser.
4. Review report contents before sharing. Anonymous counters, complete reports and personal feedback have different audiences.
5. Confirm the saved-outcome checkbox, then end the room. An SQLite clear failure leaves the room available for retry and does not broadcast closure.

The source of truth for participation and progress is the active SQLite snapshot. Reports and ZIPs are portable outcomes. Use normal operating-system permissions on `pb_data`; do not share the directory with participant devices.

## Release evidence

Run every gate above on the exact release tree. Keep the measured coverage summary in `DEVELOPMENT.md`, performance evidence in `PERFORMANCE.md`, and screenshots/video in `docs/media/` synchronized with the visible workflows.

A venue pilot on real iOS and Android devices is required for a site-specific go-live decision. See `workshop-pilot.md` and the five-facilitator test in `PRODUCT-REVIEW.md`.
