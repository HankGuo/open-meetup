# Security policy

Open Meetup is a **single-active-room application for a trusted local network**. It is not designed as a public multi-tenant service.

## Supported versions

Security fixes are applied to `main`. Older commits and forks are not actively maintained.

## Report a vulnerability

Open a **private security advisory** on GitHub (**Security → Report a vulnerability**) instead of filing a public issue.

Include:

- The commit and runtime used for reproduction.
- The HTTP/RPC action or browser journey involved.
- The request, expected result and actual result.
- Whether reproduction requires access to the facilitator machine or only a participant browser.

The project aims to acknowledge reports within 72 hours and provide an initial assessment within 7 days.

## Threat model

The facilitator machine stores room state, participant tickets, submissions and uploaded assets. Room content is shared with participants in that room. Participant devices and the LAN are assumed to be physically present at the same event, but they are not automatically trusted with host authority.

### In scope

- Bypassing host-only navigation, composition, export or room-lifecycle controls.
- Taking over an active ticket/session from another client without authorization.
- Reading another participant's private Field Lab notes or individual choices.
- Cross-origin access to room state, uploads or reports.
- Path traversal, arbitrary file read/write or unsafe active-content rendering.
- Upload validation bypass, cross-room asset access or persistent data reappearing after an explicit room end.
- Unbounded resource consumption caused by a protocol violation or missing server-side bound.
- Recovery that grants host authority to a participant or restores tampered state.

### Out of scope

- Findings that already require physical control of the facilitator machine or its data directory.
- The absence of TLS on an explicitly trusted LAN deployment.
- A room code or current-room discovery request by itself; these are discovery mechanisms, not host credentials.
- Participant-supplied external links being opened by a browser. This behavior is documented; use the bundled local example for offline demonstrations.
- Denial of service from a legitimate participant deliberately exhausting a properly configured room's documented capacity.

## Deployment guidance

- Bind to an interface reachable only by the intended LAN. Do not forward the port through a public router or expose `pb_data`.
- Use an explicit host password for a real event. Listening beyond loopback refuses empty, short and default passwords. The CLI can generate a strong local password when none is supplied.
- Only the documented application API allowlist is exposed. PocketBase's admin UI and generic collection APIs are disabled; cross-origin writes and non-JSON RPC writes are rejected.
- Keep host tickets private. A participant ticket restores only that participant's role.
- Protect the data directory with normal operating-system permissions. SQLite recovery preserves room content after restart until the room is explicitly ended or cleaned up.
- Export and remove room data when the event ends. Reports and CSVs have different privacy contracts; review them before sharing.
- Keep `nosniff`, frame, referrer and upload sandbox headers enabled. Keep SVG upload disabled unless it is specifically required.
- Participant image ownership is enforced server-side. Upload completion rechecks the current ticket, role, phase and page. Page-image and Excalidraw-file references are protected from cleanup.
- Room metadata and page content are saved transactionally. Failed mutations restore a committed in-memory snapshot; failed room clears can be retried without broadcasting closure.
- Uploads use atomic temporary-file rename. Startup pruning removes unreferenced files and old room directories; review logged cleanup failures and operating-system disk space.
- Optional model aggregation should point to a service on the same LAN. It is not required for offline operation.

See [production operations](./docs/PRODUCTION.md) for capacity budgets, startup checks and recovery drills. Dependency checks run in CI with npm production audit and the configured Go OSV scan; the TIFF exception in `osv-scanner.toml` documents an unreachable imaging path and an expiry date.

The production security controls are implemented in `internal/meetup/`. The legacy Node implementation under `server/` is a compatibility target and is not used by `npm start` or the single binary.
