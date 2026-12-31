# Development and testing

## Architecture map

| Path               | Responsibility                                                                             |
| ------------------ | ------------------------------------------------------------------------------------------ |
| `main.go`          | Process entry, host-password flag and PocketBase data directory                            |
| `embed.go`         | Embeds `client/dist` into the executable                                                   |
| `internal/meetup/` | Room orchestration, HTTP RPC, SSE, metadata/page SQLite stores, uploads, reports and tests |
| `client/`          | React + TypeScript SPA, Vitest unit tests and browser-facing utilities                     |
| `server/`          | Legacy Node + Socket.IO compatibility implementation and integration tests                 |
| `scripts/`         | Go-aware start/stop CLI, browser acceptance, load and demo recording                       |
| `docs/media/`      | Reproducible screenshots and full walkthrough video                                        |

The production process serves the embedded SPA, `/api/rpc/{action}`, `/api/realtime/events`, uploads and reports from one port. `npm start` always uses this Go path.

## Local setup

Requirements for development:

- Go `1.27.5`
- Node.js `22` and npm `10+`
- Playwright Chromium for browser acceptance
- FFmpeg and ffprobe only when regenerating the video

```bash
npm ci
npx playwright install chromium
npm run build
./open-meetup serve --http=0.0.0.0:8080 --host-password='local-development-secret'
```

For Vite hot reload:

```bash
npm start -- --dev --host-password='local-development-secret' --port 8080
```

This starts a Go API on loopback port `8090` and Vite on the selected LAN port. Development data is isolated under `.tmp/dev-data`.

Use `npm run logs` to inspect process output and `npm stop` to stop both processes.

## Build commands

| Command                      | Result                                                        |
| ---------------------------- | ------------------------------------------------------------- |
| `npm run build`              | Builds both TypeScript workspaces and the Go single binary    |
| `npm run build:workspaces`   | Builds the legacy Node server and React SPA                   |
| `npm run build:go`           | Embeds the current `client/dist` into `open-meetup`           |
| `npm start`                  | Builds when needed and starts the Go binary in the background |
| `npm start -- --force-build` | Rebuilds before starting                                      |

The Go compiler reads `client/dist` through `go:embed`; build the client before any Go build, test or coverage command if the directory is missing.

## Quality gates

Run the complete gate before a pull request:

```bash
npm test
npm run test:client:coverage
npm run test:go:coverage
npm run test:e2e:load
npm run lint
npm run format
npm run test:docs
npm run licenses
```

`npm run licenses` unions Go notices across Linux, macOS and Windows and omits optional npm packages that install only on specific operating systems or CPUs, such as `fsevents`. That keeps `THIRD_PARTY_NOTICES.md` identical on macOS developer machines and Linux CI.

`npm test` performs the workspace and Go builds, then runs:

1. Node compatibility integration tests.
2. React and TypeScript unit tests.
3. Go unit, integration and race tests.
4. Five production-browser journeys against isolated Go processes.
5. A production-like 8,000,000-byte canvas test with 50 joins and 50 concurrent ballots. Latency is measured without race instrumentation; the full race suite remains a separate gate.

### Test layers

| Layer              | Command                    | What it proves                                                                                       |
| ------------------ | -------------------------- | ---------------------------------------------------------------------------------------------------- |
| Client unit        | `npm run test:client`      | Ticket classification, SSE/RPC behavior, state transitions, template ZIPs, canvas bounds and exports |
| Node compatibility | `npm run test:server`      | Legacy room, HTTP, Socket.IO and recovery contracts                                                  |
| Go integration     | `npm run test:integration` | Room lifecycle, authorization, SQLite recovery, uploads, SSE and race safety                         |
| Browser E2E        | `npm run test:e2e`         | Real embedded SPA and Go binary across desktop and mobile contexts                                   |
| Load smoke         | `npm run test:e2e:load`    | 50 clients join, submit, reconnect, aggregate, export and shut down cleanly                          |

Individual browser journeys can be run after `npm run build`:

```bash
node scripts/smoke-entry.cjs
node scripts/smoke-outcomes.cjs
node scripts/smoke-showcase.cjs
node scripts/smoke-peer.cjs
node scripts/smoke-lab.cjs
```

All browser scripts use ephemeral loopback ports and synthetic data. They also reject unexpected external HTTP requests and page errors.

## Coverage policy

Coverage is a ratchet: thresholds can rise with tested behavior, but must not be lowered to make a change pass.

Current local snapshot, 2026-12-31: 31 client test files with 125 tests. Browser, Go integration/race, persistence-failure and load suites run separately.

| Measurement                                 | Statements |                    Branches | Functions |
| ------------------------------------------- | ---------: | --------------------------: | --------: |
| Go `internal/meetup`                        |    `80.5%` | reported by `go tool cover` |         — |
| Go total, including the small process entry |    `79.7%` |                           — |         — |
| Client overall                              |    `82.4%` |                    `76.99%` |  `74.43%` |
| Client root modules                         |   `82.78%` |                    `88.73%` |     `96%` |
| `client/src/socket.ts`                      |   `93.83%` |                    `83.09%` |    `100%` |
| `client/src/context/MeetingContext.tsx`     |   `72.36%` |                    `55.88%` |  `81.81%` |
| `client/src/components/Lobby.tsx`           |     `100%` |                    `95.45%` |    `100%` |
| `client/src/components/JoinPage.tsx`        |   `95.43%` |                    `86.66%` |  `85.71%` |
| `client/src/components/ShowcasePage.tsx`    |   `85.49%` |                    `75.86%` |  `84.21%` |
| `client/src/components/HostSetupBoard.tsx`  |   `75.37%` |                    `65.60%` |  `44.77%` |
| `client/src/components/PeerInstruction.tsx` |   `94.42%` |                    `91.74%` |  `76.19%` |
| `client/src/components/WorkshopCheckIn.tsx` |   `98.93%` |                    `92.30%` |    `100%` |

Enforced minimums:

- Go total statements: `75%`.
- Client overall statements and lines: `80%`.
- Client overall branches: `75%`; functions: `74%`.

Large rendering components are additionally exercised by the browser journeys. Continue adding component-level tests for behavior that E2E cannot prove, especially validation, accessibility state and cleanup; the overall client gate is a baseline rather than a target ceiling.

Coverage files are written under `.tmp/coverage/`, which is excluded from version control and static checks.

## Change contracts

- **LAN scope:** core behavior must keep working with the external network disabled. Optional model configuration should use a LAN-local endpoint in examples.
- **Host authority:** enforce every host-only mutation in Go. A hidden or disabled React button is not authorization.
- **One active room:** do not introduce cloud tenancy or concurrent-room assumptions.
- **Ticket safety:** only a confirmed invalid ticket may discard the browser credential. Network failures and rate limits preserve it.
- **Private projections:** never broadcast private Field Lab notes or per-person choices to other clients.
- **Uploads:** validate size, magic bytes, MIME, room quota and normalized storage paths on the server.
- **Realtime efficiency:** keep page contents out of routine roster updates; use content deltas and full resets only for structural changes.
- **Offline UI:** do not add CDN fonts, remote images or required third-party scripts.
- **Recovery:** persist room mutations before returning success when the action must survive a restart.

When changing a page type, update both production and compatibility contracts in `internal/meetup/`, `client/src/pageCatalog.ts` and `server/src/pageCatalog.ts`, then add positive, negative and boundary tests.

## Demo assets

```bash
npm run demo:record
```

The recording script uses Playwright video, a desktop host context, a mobile participant context and two additional synthetic participants. It captures nine screenshots, performs a real server crash/restart and composes a synchronized MP4 with FFmpeg. The URL showcase uses the bundled `demo-work.html`, so recording works with internet access disabled.

## Release checklist

- All quality gates above pass on the exact source tree.
- `npm start` → health check → `npm stop` succeeds.
- Browser journeys report zero unexpected external requests and zero page errors.
- Documentation matches the current RPC, persistence and export behavior.
- Screenshots and video are regenerated when visible workflows change.
- `CHANGELOG.md` records user-facing changes and migration notes.
- `THIRD_PARTY_NOTICES.md` is regenerated from locked dependencies with a platform-independent notice set and checked in CI.
