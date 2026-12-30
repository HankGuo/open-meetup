# Open Meetup

**A LAN-first workshop and meetup collaboration platform for people in the same room.**

Run hands-on activities on the network already at the venue. A facilitator controls the flow from a laptop; participants join from a browser with a nickname or ticket. The core experience works without internet access.

[简体中文](./README.zh-CN.md) · [Quick start](#quick-start) · [Full video walkthrough](./docs/media/open-meetup-walkthrough.mp4) · [Contributing](./CONTRIBUTING.md)

[![CI](https://github.com/HankGuo/open-meetup/actions/workflows/ci.yml/badge.svg)](https://github.com/HankGuo/open-meetup/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

![Open Meetup host view during a live workshop](./docs/media/05-host-live.png)

## Why Open Meetup

Workshop software often assumes registration, a stable internet connection and a cloud backend. Open Meetup is designed around a different job: **help a facilitator run a useful activity with the people and network already in the room.**

- **Field Lab** — participants test each other's work, record blockers privately, make a fix and ask the original tester to verify it.
- **Peer instruction** — collect an independent ballot, lock it for discussion, run a second ballot and compare group distributions.
- **Live check-in** — ask whether the room is ready, needs more time or needs help; export aggregate counters only.
- **Shared canvas and showcase** — present Excalidraw pages and collect URL or image submissions.
- **Reusable ZIP templates** — carry pages, canvas data and referenced images to another host machine.
- **Durable room recovery** — restore the active room, tickets and workshop progress from SQLite after a process restart.
- **Portable outcomes** — export anonymous counters, personal improvement notes, self-contained Markdown/HTML reports and an offline facilitator debrief.

## Scope

Open Meetup is intentionally a **single-active-room, trusted-LAN application**.

- One facilitator machine serves the SPA, API, realtime events and uploaded assets.
- Participants must be able to reach that machine over the local network.
- There is no account system, public multi-tenant isolation or cloud database.
- Local aggregation is the default. An optional OpenAI-compatible endpoint can point to a model service on the same LAN; it is never required by the core workflow.
- Participant-supplied links can make the browser open third-party content. Use the bundled `/demo-work.html` for a completely local example.

## Watch it work

The full recording uses the real embedded React application and Go binary, with a desktop host and mobile participants. It covers room creation, joining, a URL submission, three-person Field Lab, a real process crash and restart, original-tester verification, and exports.

**[Watch the MP4 walkthrough](./docs/media/open-meetup-walkthrough.mp4)** · [Browse the screenshots](./docs/media/)

| Participant submission                                               | Field Lab on mobile                                   | Host review                                              |
| -------------------------------------------------------------------- | ----------------------------------------------------- | -------------------------------------------------------- |
| ![Participant live submission](./docs/media/04-participant-live.png) | ![Mobile Field Lab](./docs/media/06-trial-mobile.png) | ![Host Field Lab review](./docs/media/07-trial-host.png) |

## Quick start

### Runtime

Copy the built `open-meetup` binary to the facilitator machine. Node.js, Docker, Redis and a system SQLite installation are not required at runtime.

### Build from source

Requirements: Go `1.27.5`, Node.js `22` and npm `10` or later.

```bash
git clone https://github.com/HankGuo/open-meetup.git
cd open-meetup
npm ci
npm run build
./open-meetup serve --http=0.0.0.0:8080 --host-password='replace-with-a-local-secret'
```

Open the LAN address printed in the terminal, for example `http://192.168.1.20:8080`, and share that address with participants on the same network. Room data and uploaded assets default to `./pb_data`; set `OPEN_MEETUP_DATA_DIR` or pass `--dir` to choose another location.

For a source checkout, the CLI can build and start in the background:

```bash
npm start -- --host-password='replace-with-a-local-secret' --port 8080
npm run logs
npm stop
```

`npm start` and a direct binary launch generate a strong host password when one is not supplied. Use an explicit password for a real workshop and keep it separate from participant tickets.

## A facilitator's first run

1. **Create** a room with a title, facilitator name, host password and participant limit.
2. **Save the host ticket** shown after creation. It restores host access from another browser.
3. **Compose** canvas and showcase pages, or import a ZIP template.
4. **Start live** and ask participants to open the LAN URL with a nickname.
5. **Run an activity**: collect work, open a check-in, start peer instruction or launch Field Lab.
6. **Verify fixes** with the original tester. Missing or reassigned feedback does not count as verified.
7. **Export before ending** the room. Save the full HTML report, ask participants to save personal notes, then confirm the saved-outcome checkbox. Anonymous counters, Field Lab summaries and report exports have different privacy contracts; see the guides below.

## Architecture

```text
Host browser ─┐
              ├─ same-origin HTTP RPC + SSE
Phone browser ┘              │
                             ▼
                 Go + PocketBase service
                 ├─ embedded React SPA
                 ├─ single active RoomManager
                 ├─ SQLite room recovery
                 └─ local uploaded assets
```

The browser uses JSON RPC for actions and Server-Sent Events for realtime updates. Page content uses delta updates where possible; large canvas payloads are not rebroadcast with every roster change.

The production path is `main.go` + `internal/meetup/` + `client/`. The older `server/` Node.js implementation remains as a compatibility test target; it is not used by the single binary or `npm start`.

## Verification

```bash
npm test                    # build, unit/integration/race, five browser journeys and large-canvas latency
npm run test:client:coverage # Vitest V8 coverage with ratchet thresholds
npm run test:go:coverage     # Go race tests and a 75% total-statement gate
npm run test:e2e:load        # 50 concurrent clients against the real binary
npm run lint
npm run format
```

Browser journeys cover entry and boundary errors, Ticket recovery, check-in and anonymous exports, image/template workflows and rollback, peer instruction, and Field Lab with a real crash/restart. The 50-client smoke also checks reconnection, local aggregation, report exports and clean shutdown.

See [Development and coverage](./docs/DEVELOPMENT.md) for the current coverage snapshot and commands for individual suites.

## Configuration

Common settings:

| Variable                    | Default              | Purpose                                                                        |
| --------------------------- | -------------------- | ------------------------------------------------------------------------------ |
| `HOST_PASSWORD`             | development fallback | Password required to create a room; use an explicit value or `--host-password` |
| `OPEN_MEETUP_DATA_DIR`      | `./pb_data`          | SQLite data and uploaded assets                                                |
| `MAX_PARTICIPANTS_PER_ROOM` | `50`                 | Default capacity, allowed range `1–500`                                        |
| `DISCONNECT_GRACE_MS`       | `300000`             | Offline seat retention before cleanup                                          |
| `IMAGE_UPLOAD_MAX_BYTES`    | `4000000`            | Maximum bytes per image                                                        |
| `MAX_ROOM_ASSETS_BYTES`     | `268435456`          | Total uploaded-asset quota per room                                            |
| `ALLOW_SVG_UPLOAD`          | disabled             | Set `1` only when SVG upload is explicitly required                            |

See [.env.example](./.env.example) and the [architecture guide](./docs/pocketbase-migration.md) for all supported settings, including LAN-local model aggregation.

## Documentation

- [API and realtime protocol](./docs/API.md)
- [Development, testing and coverage](./docs/DEVELOPMENT.md)
- [Performance and interaction audit](./docs/PERFORMANCE.md)
- [Production operations and capacity](./docs/PRODUCTION.md)
- [Product, competitive and value review](./docs/PRODUCT-REVIEW.md)
- [Runtime and component-reuse ADR](./docs/adr/0001-lan-runtime-and-component-reuse.md)
- [PocketBase single-binary architecture](./docs/pocketbase-migration.md)
- [Field Lab guide](./docs/trial-lab.md)
- [Peer instruction guide](./docs/peer-instruction.md)
- [Venue pilot checklist](./docs/workshop-pilot.md)
- [Security model](./SECURITY.md)
- [Changelog](./CHANGELOG.md)

## Reproduce the demo assets

With Playwright Chromium and FFmpeg installed:

```bash
npx playwright install chromium
npm run demo:record
```

This starts an isolated loopback server, performs the real workflow, saves nine screenshots and writes `docs/media/open-meetup-walkthrough.mp4`. It never connects to an existing workshop.

## License

[MIT](./LICENSE) © Open Meetup contributors. See [third-party notices](./THIRD_PARTY_NOTICES.md) for bundled dependency licenses.

## Author & Links

- **HANK**（五花肉 / 算力白肉）· Chengdu AI & FDE practitioner · [aichi.food](https://aichi.food/)
- **RAYDA-TECH · 睿达技术 · 成都** · [rayda-tech.com](https://rayda-tech.com/)
