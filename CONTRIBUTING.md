# Contributing

Open Meetup runs in front of real workshop participants. Preserve the host-controlled, single-room and LAN-first contracts, and prove every change through the relevant test layer.

## Set up

```bash
git clone https://github.com/HankGuo/open-meetup.git
cd open-meetup
npm ci
npx playwright install chromium
npm run build
```

Requirements are Go `1.27.5`, Node.js `22` and npm `10+`. FFmpeg is needed only for regenerating the video.

Start the production runtime:

```bash
npm start -- --host-password='local-development-secret'
```

Or use Go API + Vite hot reload:

```bash
npm start -- --dev --host-password='local-development-secret'
```

## Before a pull request

```bash
npm test
npm run test:client:coverage
npm run test:go:coverage
npm run test:e2e:load
npm run lint
npm run format
```

CI runs the same unit, integration, race, browser and load checks on Ubuntu. Do not lower coverage thresholds or remove a failing scenario to obtain a green result.

Add or extend tests in the layer that owns the behavior:

- `internal/meetup/*_test.go` — room rules, authorization, persistence, uploads, SSE and Go race safety.
- `client/src/**/*.test.ts(x)` — browser-independent state, protocol, validation and component behavior.
- `server/test/*.test.js` — changes to the legacy Node compatibility implementation.
- `scripts/smoke-*.cjs` — real user journeys that require multiple browser contexts, downloads or process restarts.

## Design rules

- **The host drives the room.** Enforce host-only actions in Go; client-side checks are presentation only.
- **One active room.** Do not introduce public multi-tenancy or concurrent-room assumptions.
- **LAN-first means offline-capable.** Do not add a required cloud service, CDN font, remote image or third-party script.
- **Tickets survive transient failures.** Clear a stored ticket only after the server confirms it is invalid.
- **Private data stays projected.** Field Lab notes and individual choices must not leak into public broadcasts or aggregate CSVs.
- **Uploads stay bounded.** Preserve magic-byte checks, path normalization, size limits and per-room quotas.
- **Realtime updates stay lean.** Avoid broadcasting large canvas contents with routine roster changes.
- **Recovery is intentional.** Persist mutations that must survive restart, and test the restart when changing them.

See [Development and testing](./docs/DEVELOPMENT.md) for architecture, coverage and individual commands, and [API.md](./docs/API.md) for protocol contracts.

## Documentation and demo assets

Update documentation when behavior, configuration or privacy contracts change. Regenerate visible demo assets after changing the primary workflow:

```bash
npm run demo:record
```

The script records the real Go + React workflow with synthetic data and writes nine screenshots plus an MP4 under `docs/media/`.

## Commit messages

Use conventional prefixes such as `feat:`, `fix:`, `test:`, `docs:`, `refactor:` and `chore:`. Keep one logical change per commit and include the verification result in the pull-request description.

## Security reports

Follow [SECURITY.md](./SECURITY.md) instead of opening a public issue for a vulnerability.

## License

Contributions are licensed under [MIT](./LICENSE).
