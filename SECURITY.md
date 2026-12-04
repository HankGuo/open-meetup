# Security Policy

Open Meetup is a **self-hosted, LAN-first** real-time workspace for offline
events — workshops, training sessions and meetups.

## Supported versions

| Version                 | Supported |
| ----------------------- | --------- |
| `main` (latest release) | ✅        |
| Older commits           | ❌        |

## Reporting a vulnerability

Please open a **private security advisory** on GitHub (Security → Report a
vulnerability) rather than a public issue. Include the reproduction path
(endpoint, request body, expected vs actual) and the commit you tested.

You can expect an acknowledgement within 72 hours and an assessment within 7
days.

## Scope and threat model

The server holds **room state and participant submissions** for a live session.
A room's content is intended for the people in that room.

In scope:

- **Cross-origin access to a room** — anything that lets a page on another
  origin read or write a room's state, submissions or participant list. CORS
  is enforced in `server/src/index.ts`; a bypass is in scope.
- **Missing or bypassable host controls** — the host is supposed to drive the
  session (advance, reset, end). If a non-host participant can perform those
  actions, that is an in-scope bug.
- **Room takeover or join without the room code**, or a stale room remaining
  reachable after it is reset.
- **SSRF, path traversal or arbitrary file read** in the asset upload and
  download handlers.
- **Leaking one room's data to another room** (cross-room state bleed).

Out of scope:

- Findings that require physical access to the host machine or the LAN.
- The absence of TLS — see the deployment notes below.
- Denial of service caused by a legitimate participant spamming the room.

## Deployment guidance

- The server binds `HOST` / `PORT` (see `server/src/index.ts`). For a LAN-only
  deployment keep it on the local interface; do not expose it directly to the
  internet.
- When you do put it behind a public reverse proxy, set `CORS_ALLOW_ORIGIN`
  **explicitly**. The default self-hosted behaviour does not silently allow
  arbitrary origins, and the deployment should not weaken that.
- The server sets `Referrer-Policy: strict-origin-when-cross-origin` and other
  hardening headers. Keep them.
- Room state is in-memory plus a persistence layer; if the deployment stores
  anything sensitive, protect the data directory.

## Reporting a security issue with an existing deployment

If you run a public instance and find a cross-room or CORS issue, please tell
us privately first and give us a reasonable window to ship a fix before
disclosing publicly.
