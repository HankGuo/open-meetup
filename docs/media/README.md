# Reproducible demo assets

The screenshots and video use the real Go binary and embedded React application. They are captured with isolated synthetic participants and local-only content; no existing room or external website is used.

## Full walkthrough

**[Watch `open-meetup-walkthrough.mp4`](./open-meetup-walkthrough.mp4)**

The recording covers:

1. Host creation and LAN setup.
2. Mobile joining and a local URL submission.
3. Three-person Field Lab registration, assignment and private first trials.
4. Author repair and a real host-process crash/restart.
5. Original-tester verification, aggregate export and personal improvement notes.
6. Full HTML/anonymous exports, saved-outcome confirmation and actual room closure.

The two video feeds show the desktop facilitator and one mobile participant. Two additional mobile browser contexts supply the other Field Lab participants.

## Screenshots

| File                                                 | View                                                      |
| ---------------------------------------------------- | --------------------------------------------------------- |
| [01-lobby.png](./01-lobby.png)                       | Entry / host creation                                     |
| [02-host-setup.png](./02-host-setup.png)             | Room composition                                          |
| [03-join-mobile.png](./03-join-mobile.png)           | Mobile join                                               |
| [04-participant-live.png](./04-participant-live.png) | Local work submission                                     |
| [05-host-live.png](./05-host-live.png)               | Facilitator live view                                     |
| [06-trial-mobile.png](./06-trial-mobile.png)         | Assigned independent trial                                |
| [07-trial-host.png](./07-trial-host.png)             | Aggregate repair/retest coverage without private comments |
| [08-trial-owner.png](./08-trial-owner.png)           | Author's private feedback and retest result               |
| [09-export.png](./09-export.png)                     | Outcome preservation before closure                       |

## Regenerate

Requirements: Node.js, Go, Playwright Chromium, FFmpeg and ffprobe.

```bash
npm ci
npx playwright install chromium
npm run demo:record
```

`scripts/record-demo.cjs` starts a disposable server, executes the workflow through Playwright, captures nine PNGs and composes the two recorded feeds into one MP4. Temporary databases and raw recordings are removed afterwards. Browser page errors and unexpected external HTTP requests fail the recording.

The screenshots and video should be regenerated whenever visible controls, ordering or the demonstrated workflow changes.
