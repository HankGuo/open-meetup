# Performance and interaction audit

This page records a local production-build audit of the Go single binary and embedded React SPA. Loopback measurements are regression signals, not claims about every venue Wi-Fi network.

## Summary

| Signal                                            | Observed result                     | Assessment                                              |
| ------------------------------------------------- | ----------------------------------- | ------------------------------------------------------- |
| Cumulative Layout Shift                           | `0`                                 | Good; no measured layout shift during the entry trace   |
| Render-blocking CSS                               | `6 ms` total; no estimated savings  | No action needed                                        |
| DOM content loaded / load on the cold entry trace | `400.5 ms / 400.7 ms`               | Useful local baseline for repeat checks                 |
| Single-click Event Timing sample                  | `48 ms`                             | Responsive in this run; one lab sample is not field INP |
| Repeated JS + CSS transfer                        | `0 bytes`, `deliveryType=cache`     | Cache fix verified                                      |
| Entry-page external resources                     | None                                | Works without third-party requests                      |
| Controls below `40px` in the interaction audit    | `0`                                 | Meets the project's minimum interaction target          |
| Entry error announcement                          | `role=alert`, assertive live region | Exposed correctly in the accessibility tree             |

The entry request graph contains the HTML, one main JS bundle, one CSS bundle and same-origin API/SSE requests. Excalidraw and its large optional chunks are lazy-loaded and do not block the entry page.

## Fixed issue: static cache TTL

Before the fix, Chrome DevTools reported zero-second cache lifetimes for the main JS and CSS, wasting approximately `587.6 kB` on a repeat load:

- Main JS: `400.8 kB`
- Main CSS: `186.8 kB`

The production static handler now applies:

```text
/assets/*  → Cache-Control: public, max-age=31536000, immutable
HTML/demo → Cache-Control: no-cache
```

Only Vite's content-hashed assets receive the long lifetime. The HTML remains fresh so a new binary can discover new asset hashes.

Verified after the change:

```json
[
  { "name": "index-BcR1-jFH.js", "transferSize": 0, "deliveryType": "cache" },
  { "name": "index-CoWHWEoF.css", "transferSize": 0, "deliveryType": "cache" }
]
```

Implementation: `internal/meetup/routes.go`. Contract test: `internal/meetup/routes_static_test.go`.

## Interaction and accessibility checks

- At a narrow browser viewport, the entry form scrolls vertically and has no horizontal overflow.
- Entry validation errors are exposed as assertive alerts.
- The measured button and input controls had no height below `40px`; primary workflow controls use a `44px` minimum in shared CSS.
- A single real DevTools click had an Event Timing duration of `48 ms`, with no observed layout-shift entries.
- The exact `360×640` mobile flow is covered by `scripts/smoke-entry.cjs`, including required fields, wrong passwords, integer limits, duplicate nicknames, room capacity and offline Ticket preservation.

## Reproduce

Start the production binary on an isolated port, then record a Chrome DevTools performance trace with cache disabled. Repeat navigation with cache enabled and inspect resource timing:

```js
performance.getEntriesByType('resource').map((entry) => ({
  name: entry.name,
  transferSize: entry.transferSize,
  deliveryType: entry.deliveryType,
}));
```

Run the automated coverage and real-browser checks:

```bash
npm run test:client:coverage
npm run test:go:coverage
npm run test:e2e
npm run test:e2e:load
```

For venue acceptance, repeat the same checks on the actual host and Wi-Fi. Measure the first join, next-page latency, image upload completion and recovery after disabling the venue's internet uplink.

## Large-canvas persistence and latency, 2026-12-31

The 50-client join test exposed repeated serialization and reads of unchanged canvas data. `meetup_rooms` now stores room metadata separately from `meetup_page_contents`. Content hashes and a persisted-page marker skip unchanged page reads and writes; old single-snapshot rooms migrate during recovery. Tests verify unchanged writes, rollback and restart recovery.

A dedicated production-like Go test (`TestLargeCanvasFiftyBallotsLatency`, built without race instrumentation) measured an isolated run and the subsequent full-suite run. Shared-host work affects wall-clock time, so the full-suite measurements are the conservative release snapshot:

| Signal                                              | Isolated run | Full-suite run |
| --------------------------------------------------- | -----------: | -------------: |
| 50 sequential joins with an `8,000,000`-byte canvas |    `3.554 s` |      `3.641 s` |
| 50 concurrent first-ballot RPCs, p50                |  `119.58 ms` |    `123.43 ms` |
| 50 concurrent first-ballot RPCs, p95                |  `219.13 ms` |    `228.06 ms` |
| Maximum ballot latency                              |  `228.21 ms` |    `236.69 ms` |

The test requires p95 below `2s`; `npm test` runs it after the browser journeys. Race-enabled tests separately cover correctness, store failures and connection races. A diagnostic 8MB JSON decode took `30.9ms` in a normal build versus `1.033s` with race instrumentation on this host, so race timings are not presented as venue latency.

Run the same measurement with `npm run test:performance`. These loopback figures are regression evidence for the defined workload, not a promise about a particular venue Wi-Fi network.

## Current optimization priorities

1. Keep lazy-loading the canvas and avoid moving optional editor code into the entry bundle.
2. Preserve immutable caching only for hashed assets; never apply it to room state, tickets or HTML.
3. Continue component tests for large rendering surfaces where browser E2E does not isolate every state.
4. Measure real-device latency before considering compression or framework changes; local loopback results alone do not justify either.
