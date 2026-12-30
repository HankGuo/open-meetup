# Product, competitive and production-value review

Review date: 2026-12-31. This assessment covers the current working tree.

## Product thesis

Open Meetup serves a facilitator running a hands-on workshop with people and devices on the same trusted LAN. Its distinct workflow is:

**independent trial → private blocker → author repair → verification by the original tester.**

A repaired item is not counted as verified until that tester completes the retest. Reassignment can cover an unfinished first trial, but it cannot impersonate the original verification. This is the product's reason to exist; a larger catalog of poll types is not.

## Value assessment

These are mechanism-based judgments. The repository contains automated evidence, but it does not yet contain repeated independent-facilitator or paid-deployment evidence.

| Dimension         | Assessment                                                                             | Evidence and boundary                                                                                                                                   |
| ----------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Practical value   | High for observable, repairable tasks                                                  | Assignment, private feedback, repair and verification share one state machine. This reduces manual coordination and unsupported “fixed” claims.         |
| Application value | High for prototype, AI-tool, design and internal-tool workshops                        | Participants need a task that another person can perform. Pure presentations and broad ideation need fewer state transitions.                           |
| Scene value       | Highest with unstable internet, local-content constraints and time reserved for repair | The host serves the UI, API, SSE, SQLite and assets locally. A short feedback-only closing segment does not use the full loop.                          |
| Operational value | Repeatable facilitation and useful retrospectives                                      | ZIP templates preserve activity composition. Reports distinguish missing trials, repairs, successful retests and unresolved blockers.                   |
| Commercial value  | Supports outcome-oriented training, consulting and internal delivery                   | The useful output is evidence of independent task completion and verified improvement. Pricing, sales models and market sizing are outside this review. |

## Competitive comparison

The table uses official product/project documentation accessed on 2026-12-31. “Substitutability” is an inference for the same trusted-LAN, single-facilitator setting. An unconfirmed capability means that this review did not find official confirmation.

| Product                                                                                                                       | Deployment / offline evidence                                                                                                                         | Closest capability                                                         | Distinction from Open Meetup                                                                                    | Substitutability                                                    |
| ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| **Open Meetup**                                                                                                               | One Go binary, embedded React, PocketBase/SQLite; no cloud dependency for the core flow                                                               | Cross-trial, private blockers, author repair, original-tester verification | Smaller interaction catalog and no automatic click-path analytics                                               | Reference                                                           |
| [Mentimeter](https://help.mentimeter.com/en/articles/410951-requirements-for-running-mentimeter)                              | Requires internet-connected devices                                                                                                                   | Polls, quizzes, Q&A, workshop feedback                                     | General interaction and presentation rather than local repair verification                                      | Low–medium                                                          |
| [Slido](https://community.slido.com/technical-setup-troubleshooting-206/internet-connection-requirements-for-slido-442)       | Requires a stable internet connection                                                                                                                 | Mature live polls, surveys, quizzes and Q&A                                | Cloud interaction rather than a LAN-local Field Lab                                                             | Low–medium                                                          |
| [Particify / ARSnova](https://github.com/particify/arsnova)                                                                   | FOSS self-hosting is available; the [enterprise specification](https://particify.de/en/software-specification) has a heavier infrastructure footprint | Surveys, quizzes, Q&A and live feedback                                    | Broader audience interaction; original-tester repair verification was not confirmed                             | Medium                                                              |
| [Polling Pops](https://github.com/riojung/pollingpops)                                                                        | Self-hosted stack includes Docker, PostgreSQL, Valkey and S3/MinIO; pre-1.0 in the reviewed source                                                    | Diagnose → intervene → recheck, paired recovery                            | Strongest alternative for concept-question rechecks; its target is knowledge recovery rather than repaired work | High for peer instruction, low for Field Lab                        |
| [FeedbackFruits](https://help.feedbackfruits.com/hc/en-us/articles/37317127429010-Peer-Review-For-Teachers-Setting-up-NEW-UI) | LMS/LTI-centered cloud workflow                                                                                                                       | Assigned peer review, rubrics, anonymity and reflection                    | Stronger course-cycle assessment; reflection differs from repeating the original task after repair              | Low for a single LAN event                                          |
| [Maze](https://help.maze.co/articles/6580904349-prototype-test-understanding-your-prototype-test-results)                     | Cloud research platform; the [participant app](https://help.maze.co/articles/5312271608-testing-on-the-maze-participate-mobile-app) requires internet | Success, misclick, time and path analytics                                 | Stronger automated usability measurement rather than a facilitator-led repair loop                              | Low for the complete loop; preferred for automated research metrics |

Additional primary sources: [Mentimeter anonymity](https://help.mentimeter.com/en/articles/410525-how-to-identify-participants), [Slido participation privacy](https://community.slido.com/security-privacy-essentials-224/participant-privacy-choose-anonymous-or-named-participation-1609), [Polling Pops user guide](https://github.com/riojung/pollingpops/blob/main/docs/user-guide.md), [FeedbackFruits reflection](https://help.feedbackfruits.com/hc/en-us/articles/23527160369682-Peer-Review-How-to-read-and-reflect-on-received-feedback), [Maze variant comparison](https://help.maze.co/articles/360051963334-Variant-comparison-with-Maze).

No vendor customer story or market-size claim is used as adoption evidence.

## Engineering assessment

| Quality         | Current design and evidence                                                                                                                                                                   | Remaining acceptance work                                                                                                             |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Readability     | A single Go `RoomManager` owns authorization and state transitions; React owns presentation. Field Lab and peer projections are separate modules.                                             | Continue shrinking large setup components when behavior changes, without splitting authoritative room rules across client and server. |
| Maintainability | Production is one Go process. The older Node server is a compatibility test target. Unit, integration, race and browser suites exercise the actual production path.                           | Move shared protocol types out of the legacy directory before retiring that target.                                                   |
| Extensibility   | Page definitions, template ZIPs, private Lab/Peer projections and a narrow RPC dispatcher provide explicit extension points.                                                                  | Add schema versioning when the persisted room contract changes; preserve snapshot migration tests.                                    |
| Performance     | Lazy canvas loading, content deltas, immutable hashed assets and bounded queues limit routine work. Slow SSE clients reconnect to an authoritative snapshot.                                  | Measure the configured workload on the actual host and venue Wi-Fi; loopback results are regression signals.                          |
| Security        | Same-origin checks, host-password startup validation, ticket-bound roles, private projections, upload ownership, magic-byte checks and storage failure tests.                                 | Treat the facilitator machine, its data directory and the venue LAN as the trust boundary. Use non-sensitive workshop examples.       |
| Data safety     | Mutations persist before acknowledgement; a committed in-memory snapshot restores failed mutations. Old assets are deleted only after commit. Startup pruning removes unreferenced leftovers. | Test host power loss and device disconnects during the venue pilot. Export required outcomes before intentional closure.              |

## Falsifiable adoption test

**Hypothesis:** a facilitator who wants participants to repair and independently verify work during one local event will reserve time for Field Lab and prefer it to a poll plus a spreadsheet.

Run five complete events with facilitators who did not develop the product. Do not operate the controls for them. Record:

1. Room-creation and first-join completion on real iOS and Android devices.
2. Time spent coordinating assignments versus running the activity.
3. First-trial coverage, repair coverage, original-tester retest coverage and unresolved blockers.
4. Recovery after participant refresh, host restart and loss of the venue internet uplink.
5. Whether the facilitator can save and explain the final artifacts without assistance.

The core hypothesis is weakened if most facilitators use only polls/check-ins, will not reserve time for original-tester retesting, or return to a general poll plus spreadsheet. That result should reduce Field Lab investment rather than trigger unrelated feature expansion.
