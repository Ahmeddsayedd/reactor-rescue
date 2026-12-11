# Local multiplayer latency and resilience

Run the SDK scenarios with Node 24 and the existing dependencies.

```sh
npm test -- server/src/network-resilience.test.ts --reporter=verbose --silent=false
```

The existing `npm run check` includes the SDK scenarios. The Playwright suite uses the same relay in the existing automatic recovery journey, with installed Chrome or the CI Chromium headless shell. [Browser test commands](browser-testing.md).

## Profiles and measurements

The SDK harness starts the production room and HTTP listener on an ephemeral loopback port. Each impaired client connects to that listener through its own loopback TCP relay for the WebSocket upgrade and subsequent traffic. HTTP matchmaking and invite lookups go directly to the production listener. The relay queues ordered TCP chunks independently in each direction. Per-direction counters verify that bytes carrying the measured actions and replies traverse the relay. The browser test redirects only the native WebSocket destination and preserves subprotocol negotiation.

| Profile | Injected delay per direction | Two-seat acknowledgement | Two-seat all-client state synchronization |
| --- | ---: | ---: | ---: |
| Baseline | 0 ms | 2 ms | 60 ms |
| Moderate | 60 ms | 139 ms | 187 ms |
| Elevated | 150 ms | 312 ms | 376 ms |
| High | 350 ms | 717 ms | 748 ms |
| Variable | Repeating 30, 190, 65, 110 ms | 409 ms | 409 ms |

These are rounded samples from a December 11, 2026 Windows run with Node 24.23.0. The elapsed time starts immediately before sending Engineer cooling and ends at the correlated server acknowledgement or when the last independent client receives the predicted cooling and energy change. The test also compares complete synchronized snapshots with server state. Fixed delay is injected in both directions. The end-to-end values include encoding, scheduling and server processing, plus patch delivery for synchronization. TCP chunk boundaries depend on the platform and packet coalescing, so the variable profile repeats delays in order without specifying an exact delay for a given gameplay message.

Tests pause the simulation clock and advance logical ticks explicitly where needed. Socket scheduling, the patch loop and admission limits use real time. Action and state waits have a five-second failure bound. Fixed-profile acknowledgement checks include a loose lower bound to detect routing bypass. Recorded upper timings are observations within the test deadline.

## Recovery, cooperation and replay

These scenarios keep the same server process alive. For room loss after a process replacement and the release recovery procedure, see [deployment recovery](deployment-recovery.md#room-loss-and-shutdown).

With 60 ms per direction, the SDK test drops the guest's existing TCP connection and blocks replacement connections while the host observes the held seat and opens a coordinated repair. The outage lasted 313 ms. After the relay resumed, the recovered guest synchronized in 267 ms with its original seat, player, role and round. The server rejected the guest's stale connection generation and accepted repair confirmation with the current generation after one logical tick. The test checks that retries of accepted cooling and routing yield the recorded acknowledgements without another mutation, including a retry after recovery.

The production scheduler advances the round to a terminal result which both clients compare with the authoritative summary. The host replays with the same invite, launches a fresh round and receives synchronized state. A previous-round request receives `wrong-round` and leaves the new round unchanged. No production defects were reproduced. Changes are confined to the test harness and coverage.

In three focused Playwright runs using Chrome 158.0.8127.108 on Windows, the browser restored usable controls 870–1,134 ms after the relay resumed at 60 ms per direction. The test verifies the reconnect announcement, stale telemetry and withheld controls during the interruption, then focus and usable controls after synchronization. The browser uses the normal live round clock. The setup waits for confirmed seat and lobby actions to become available before keyboard traversal, since delayed snapshots can arrive after the lobby heading.

## Local concurrency envelope

A second matrix stages equal numbers of full two- and four-human rooms on one process and sends one cooling intent per room concurrently over direct WebSockets. The tests verify each room's identity and compare each crew's telemetry and snapshot with its own authoritative room. They stage admissions sequentially to measure gameplay with established clients inside the production admission limits.

| Active rooms | SDK clients | Two-seat ack / synchronization | Four-seat ack / synchronization |
| ---: | ---: | ---: | ---: |
| 2 | 6 | 1 / 63 ms | 1 / 64 ms |
| 4 | 12 | 1 / 63 ms | 1 / 63 ms |
| 8 | 24 | 2 / 62–64 ms | 2 / 62–64 ms |

Every room at the largest tested tier completed its action and synchronized within the five-second functional deadline. No repeatable deadline miss occurred. Eight rooms and 24 clients are the upper bound of this sampled workload. The suite does not measure saturation, admission bursts, sustained action throughput, percentiles, loss, reordering, TLS, or hosted performance. Production routing and off-machine play are tracked separately in the release issue. [Issue #102](https://github.com/Ahmeddsayedd/reactor-rescue/issues/102).
