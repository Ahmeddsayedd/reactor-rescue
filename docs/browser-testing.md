# Browser multiplayer verification

Use Node.js 24 and the locked dependencies. Build with `VITE_COLYSEUS_ENDPOINT` unset so the browser uses the test server's own origin. To reuse an installed Chrome on Windows, run from the repository root in PowerShell.

```powershell
npm ci
npm run build
$env:REACTOR_BROWSER_CHANNEL = 'chrome'
npm run test:browser
```

Set the channel to `msedge` to use an installed Edge. On Linux and in CI, leave the channel unset and install only the Chromium headless shell.

```sh
npm ci
npm run build
npx playwright install --with-deps --only-shell chromium
npm run test:browser
```

Filter to one journey with `npm run test:browser -- --grep "invited guest"`. The full suite takes about eight minutes with one worker. Playwright starts and stops the compiled production server on an ephemeral loopback port and creates isolated browser contexts. Round timers, bot cadence, cooldowns and seat expiry run at their normal rates. The cooperative crew reads the visible clock and telemetry and uses the same resource thresholds as the [round-pressure scenarios](round-pressure-playtests.md).

## Scenarios

| Journey | Assertions |
| --- | --- |
| Two human players | Create and join by typed room code, synchronize distinct seats, roles and readiness, and launch from the host. Check the ticking clock, live temperature and energy, Engineer cooling, Operator routing, and server action feedback. Open a mandatory repair in one context and complete it in the other. Reload the guest mid-round, regain the same role and objective state, and send a new action. Compare victory, final readings, score breakdown, roster and team score across both contexts. Replay from the host, verify fresh starting state, then compare the shared meltdown and its explanation. |
| One human with three bots | Launch with server-controlled seats, confirm a bot's coordinated repair request from the human seat and verify the resulting victory and final crew. |
| Invited guest with an expired seat | Join through the displayed invite, disconnect through same-tab navigation, observe the held seat and its bot takeover, then return using the expired session. Verify the server denies restoration and active-round reentry, and the browser presents an explanation and withholds gameplay controls. |

Failed runs retain screenshots and assertion context in `test-results/`. Project validation uploads this directory on failure for seven days. Trace and video recording are off to keep reconnect subprotocol headers and traffic out of the artifacts.

## Observed local results

On December 10, 2026, all three journeys passed in 7.5 minutes on Windows with Node 24.23.0 and installed Chrome 158.0.8127.108. Both browsers displayed 880 for the cooperative victory and 239 for the replay meltdown. The human and three bots won with 874. The invited guest saw the expired-session explanation, and the original room denied reentry during the active round.

These are scripted desktop browser scenarios on loopback. Hosted HTTPS/WSS, other browser engines, assistive technology and human coordination require separate verification. The disconnected journey exercises the UI and the server's admission decisions. [Multiplayer integration tests](../server/src/disconnected-seats.test.ts) cover lower-level session and action enforcement.
