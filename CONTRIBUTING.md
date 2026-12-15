# Contributing

Thanks for helping. Open Meetup runs in front of real audiences, so please keep
the "host controls the room" contract intact.

## Setup

```bash
git clone https://github.com/HankGuo/open-meetup.git
cd open-meetup
npm run install:all
npm run build
npm start
```

`npm run install:all` installs the root, `server/` and `client/` workspaces.
The client is a Vite app; the server is a Node + Socket.IO process.

## Before a PR

```bash
npm test        # builds, then runs the server and client test suites
npm run lint    # eslint
npm run format  # prettier --check
```

CI runs all three on every push, installs with `npm ci` from the committed
lockfile, and enforces `prettier` formatting.

## Browser smoke test

After `npm test` builds both workspaces, run the optional Playwright smoke
in a local development checkout. These tools are not required at runtime:

```bash
npm install --no-save --package-lock=false playwright@1.66.0
npx playwright install chromium
node scripts/smoke-outcomes.cjs
```

Set `CHROMIUM_PATH` instead of installing a browser to use a compatible
local executable. The test starts an isolated, loopback-only production
server, creates host and attendee browser contexts, runs a check-in at a phone viewport using the keyboard, submits a link, leaves
early, checks both downloaded aggregate CSVs and closes the room.

## Layout

- `server/` — Socket.IO server, room state, asset storage (Node + TypeScript).
- `client/` — React + Vite front end.
- `scripts/` — CLI helpers, including the bulk-join simulator.

## Design rules

- **The host drives the room.** Advancing, resetting and ending a session are
  host-only actions. If you add a host capability, enforce it server-side — a
  client-side check is not a control.
- **Rooms are isolated.** State from one room must never reach another. If you
  touch the room manager or the store, extend `server/test/room-manager.test.js`
  and `memory-store.test.js` first.
- **CORS stays closed by default.** `CORS_ALLOW_ORIGIN` is an explicit opt-in
  for public reverse-proxy deployments. Do not add a wildcard default.
- **Offline-first means LAN-first.** The system must keep working with no
  internet. Do not add a required cloud dependency.
- Keep the client dependency-light; the whole point is that a venue can run it
  on a laptop and a local switch.

## Commit messages

Use conventional prefixes, e.g. `feat:`, `fix:`, `docs:`, `test:`, `refactor:`.
One logical change per commit.

## Reporting security issues

Please follow [SECURITY.md](./SECURITY.md) instead of opening a public issue.

## License

MIT — see [LICENSE](./LICENSE).
