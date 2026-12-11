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

Filter to one journey with `npm run test:browser -- --grep "invited guest"`. Playwright starts and stops the compiled production server on an ephemeral loopback port and creates isolated browser contexts. Round timers, bot cadence, cooldowns and seat expiry run at their normal rates. The cooperative crew reads the visible clock and telemetry and uses the same resource thresholds as the [round-pressure scenarios](round-pressure-playtests.md).

## Cross-browser compatibility

The focused matrix runs one worker and two independent browser processes per pairing. It uses the same production build, selectors and gameplay helpers as the desktop suite. CI retains the full existing Chromium journeys and runs the focused matrix once per pairing.

| Desktop host (1280 × 720) | Guest (360 × 740) |
| --- | --- |
| Chromium | Firefox narrow viewport |
| Firefox | WebKit mobile and touch emulation |
| WebKit | Chromium mobile and touch emulation |

After building, reuse Chrome or Edge on Windows by keeping `REACTOR_BROWSER_CHANNEL` set and installing only the two additional engines.

```powershell
npx playwright install firefox webkit
npm run test:browser:compatibility
```

On Linux, use the bundled engines. The regular Chromium headless shell is shared with the desktop suite.

```sh
npx playwright install --with-deps --only-shell chromium
npx playwright install --with-deps firefox webkit
npm run test:browser:compatibility
```

For a single pairing, run `npx playwright test --project=compatibility-webkit` (or use `compatibility-chromium` or `compatibility-firefox`). Both engines in the row must be installed. The test logs both runtime versions. Each pair creates a room, uses its invite code, and checks lobby roles and readiness in both engines. The host launches and cools with the keyboard. The guest requests repair, reloads into the same active seat, and routes power, with touch activation in the emulated mobile rows. Both clients see the repair feedback and telemetry, agree on the defeat and final score, and return to the same lobby for replay. The guest checks reduced-motion styles and runs a lobby axe scan. The active dashboard fits both viewport widths.

On December 11, 2026, the Windows loopback run passed all three pairings in 3.4 minutes on Node 24.23.0 and Playwright 1.66.0. It used installed Google Chrome 158.0.8127.108, Playwright Firefox 162.0 (revision 1586), and Playwright WebKit 27.2 (revision 2405). All three guest lobby scans reported zero detectable violations. The compatibility assertions account for comma-separated CSS transition durations, and the cooled round has its own bounded wait for the natural meltdown. The tested paths required no application changes.

At 21:35 UTC on the same day, the Windows Chrome host (1280 × 720) created one lobby on the public Render preview. The WebKit guest (360 × 740 with touch emulation) tapped the join control from the invite URL. Health returned HTTP 200, both clients connected over same-origin WSS and saw the two-player roster. Both clients requested to leave and their browser contexts closed. This hosted check covered loading and mobile invite admission. [Public preview and revision evidence](render-hosting.md#observed-public-run)

The full matrix tests a production build on loopback. Viewport and touch emulation cover responsive layout and browser input handling. Physical phones, mobile OS integration, and screen readers require separate verification. Playwright WebKit and Firefox are Playwright builds. Safari and retail Firefox were outside this run. Hosted round controls and reconnect on the current game build are part of the public release playtest. [Playwright browser builds](https://playwright.dev/docs/browsers) · [Device emulation](https://playwright.dev/docs/emulation) · [Issue #102](https://github.com/Ahmeddsayedd/reactor-rescue/issues/102)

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

## Accessibility regressions

Run `npm run test:browser -- --grep accessibility` after building to exercise the focused suite. Project validation runs these tests alongside the gameplay journeys with the same Chromium setup and failure diagnostics.

At 1280 × 720 and 360 × 740, the keyboard journeys check Tab and Shift+Tab order, Space and Enter activation, focus visibility and contrast, and focus placement on launch, results and replay. They exercise labeled entry forms, bot management, a server-rejected display name, unavailable controls, role selection and readiness. During play they check accessible telemetry, text for critical heat and the mandatory repair, live-region updates, reload restoration and reduced-motion styles. A separate transport interruption checks the reconnect announcement, stale readings, withheld controls and focus after restoration. The expired-session gameplay journey checks the unavailable announcement and keyboard return to room entry.

The axe scans run on entry with an invalid code, lobby with a rejected name, active gameplay and defeat results at both viewports. The browser also checks representative solid-color pairs for input text, the input boundary and the focus outline. Automatic recovery uses the local TCP relay to add 60 ms per direction to the game WebSocket and interrupt it until the reconnecting UI appears. The test logs elapsed time from resuming the relay to restored, usable controls. [Network resilience profiles and SDK results](network-resilience.md).

### Findings and corrections

Axe flagged four specialty buttons for a label-content mismatch at both sizes. Their accessible names now include the full visible button text, with the specialty first and the bonus and availability after it. Keyboard selection, pressed state and disabled semantics stay available.

A guest who restored a session was still receiving recovery-specific focus routing on subsequent screen changes. Returning to the lobby after replay focused a specialty control ahead of the heading and room information. Recovery now focuses an available control only when arriving from room entry or reconnecting. Later screen transitions focus their headings. The room live region also announces completion of the mandatory repair to the crew.

Visual inspection of the 360-pixel failure screenshots confirmed the focus difference. The host saw a visible outline on the lobby heading, while the guest's outline was on the Technician card below the room information.

On Windows, Chrome 158.0.8127.108 with Node 24.23.0 passed both keyboard journeys, automatic recovery and expired-session keyboard exit in 2.5 minutes. All eight scans reported zero detectable violations. The focus visibility, input contrast, reduced-motion and reflow assertions passed at both viewports.

During the compatibility work, both existing keyboard journeys reproduced an invite-page timing race in installed Chrome on Windows. The guest now waits for the Join room button to render before sending its first Tab. Both journeys passed on rerun in 1.8 minutes, including the first-Tab and visible-focus assertions.

### Manual assessment record

Record browser and assistive technology versions, viewport, steps and actual observations when doing these checks. Automated DOM, CSS and axe results cover mechanically detectable regressions. Spoken output, perceived motion and ease of navigation require manual assessment.

| Manual check | What to observe | Status |
| --- | --- | --- |
| Screen reader | With NVDA or Narrator, read the forms, timers, meters and action descriptions. Listen for invalid input, incoming repair requests, critical heat, reconnect, restoration and results. Check announcement order, interruptions and repetition. | Awaiting assistive technology assessment. |
| Keyboard | In a headed browser, tab across entry, lobby, round and results at both widths. Check focus across scrolling, zoom and reverse navigation. Operate repair, reconnect exit and replay with the keyboard. | Scripted keyboard checks cover the listed journey at two viewport sizes. Human assessment of zoom, navigation effort and other browser focus behavior remains open. |
| Reduced motion | Change the OS preference and compare the same controls and screen changes. Check for distracting motion and software or browser settings that can override the preference. | Chrome preference emulation checks the transition durations. Human assessment of the visual experience remains open. |
