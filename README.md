# Reactor Rescue

**[Play Reactor Rescue on Render](https://reactor-rescue.onrender.com/)**

Reactor Rescue is a cooperative real-time browser game for SDM 2026. A crew of **2, 3, or 4 seats** (humans, or at least one human with bots) must stabilize a failing reactor and complete a coordinated repair before the round ends.

The public game is hosted on Render. See the [public release report](docs/public-release.md) for the deployed revision and verification results.

The [final submission evidence](docs/final-submission.md) collects the delivery audit, grading result and instructor handoff checklist.

## How to play

Play with **2–4 human players**, each in a separate browser session, or start with one human player and fill the remaining seats with bots.

1. **Host a room.** Choose **Crew size** (2, 3, or 4) and select **Create room**.
2. **Invite your crew.** Select **Copy invite link** and share it or the six-character room code. Each guest opens the link in a separate browser, browser profile, or device and selects **Join room**. To join by code, open the same game address, enter the code under **Join room**, and submit.
3. **Choose specialties.** Each human selects a different available specialty and presses **Ready**. Changing specialty clears readiness. Check the lobby roster before launch.
4. **Start the round.** Once every human seat is connected, assigned a specialty, and ready, the host selects **Start round**. Bots fill any empty seats. New guests can join when the room returns to the lobby.

### Roles and controls

Every role can use all of the round controls. The specialties give the following advantages.

| Specialty | Bonus |
| --- | --- |
| Engineer | **Cool reactor** removes 12 temperature instead of 10. |
| Operator | **Route power** restores 20 energy instead of 18. |
| Technician | **Repair systems** restores 14 integrity instead of 10. |
| Commander | Opens longer confirmation windows for coordinated repair (10 seconds instead of 8) and emergency shutdown (9 instead of 6). |

The round lasts up to **3 minutes**. The server advances one tick per second. Temperature, energy and integrity range from 0 to 100 and start at **40, 70 and 90**, respectively. Normally each tick adds 1 temperature and drains 1 energy. At 80 temperature or higher, the reactor loses 2 integrity per tick. At zero energy it loses another 1 integrity per tick. Energy is shared across the crew. Cooldowns apply to each action on each seat.

| Control | Energy cost | Cooldown | Use |
| --- | ---: | --- | --- |
| **Cool reactor** | 6 | 4 seconds | Lower temperature by 10 (12 for Engineer). |
| **Route power** | 0 | 6 seconds | Restore 18 energy (20 for Operator) while adding 1 temperature. |
| **Repair systems** | 8 | 5 seconds | Restore 10 integrity (14 for Technician). |
| **Request coordinated repair** | 0 | 6 seconds | Open a shared repair request. Only one can be open at a time. |
| **Assist coordinated repair** | 8 | Once per round | Restore 16 integrity and complete the mandatory objective. |
| **Arm emergency shutdown** | 0 | 10 seconds | Open a shutdown request at 80 temperature or higher. |
| **Confirm emergency shutdown** | 12 | Once per round | Drop temperature by 30 to avert critical heat damage. |

### Mandatory coordinated repair

**Routine cooling, power routing and repairs alone cannot win the round.** One seat must select **Request coordinated repair**, and a **different seat** must select **Assist coordinated repair** by the displayed deadline. The window is 8 seconds, or 10 when the Commander requests it. Keep 8 energy available for the assist. If the window expires, open a fresh request and try again. Check that the objective beside the clock shows completion.

**Try this with two humans.** Pick Engineer and Operator. About 12 seconds into the round, have the Operator request coordinated repair and the Engineer immediately assist. Then have the Engineer cool around 55 temperature and the Operator route power around 48 energy or lower. Call out low energy before spending it on repairs, and repair if integrity falls to 80 or lower. Keep watching the readings through the last incident. This approach won in the [scripted round-pressure playtests](docs/round-pressure-playtests.md#results-after-the-adjustment).

### Incidents, shutdown and results

- **Cooling malfunction** at elapsed seconds 40–49 adds heat. **Power fluctuation** at 90–101 increases energy drain. **Structural instability** at 140–154 adds heat, energy drain and direct integrity damage.
- For an emergency shutdown, arm it and have a different seat confirm by the deadline, 6 seconds after arming or 9 if the Commander arms it. Temperature must still be at least 80 when confirmed. A confirmed shutdown can be used once per round and the round continues afterward.
- **Victory** requires completing coordinated repair and reaching the deadline with temperature **65 or lower**, energy **20 or higher** and integrity **60 or higher**. Temperature reaching 100 causes meltdown and integrity reaching 0 causes system failure. At the deadline, unstable readings or an unfinished coordinated repair cause defeat.
- **Mission results** shows the outcome, reason, final readings and shared score out of 1,000. The score adds up to 300 for time survived, twice final integrity, final energy, 100 minus final temperature, 100 for completed cooperation and 200 for victory.
- The host selects **Play Again** to return everyone to the same lobby using the same invite. Humans keep their specialties and must ready again. Manually added lobby bots stay. Launch-fill and takeover bots are cleared, and the next round starts with fresh readings and objectives.

## How to play with bots

For a solo practice round, create a **2-seat room**, choose **Engineer**, select **Ready**, and select **Start round**. The empty seat fills automatically with an Operator bot. To play with more bots, choose 3 or 4 seats. You can also invite people first and let bots fill the remaining seats.

- In the lobby, the host can select **Add bot** under **Launch** to occupy a free seat. Use **Remove** on that bot's roster row to free the seat for a guest or release the bot's specialty.
- Lobby and launch-fill bots take unused specialties in order: Engineer, Operator, Technician, Commander. Bots are ready automatically. They check for actions every two ticks and use the same validated controls, resource costs and cooldowns as humans.
- Bots can request coordinated repair and assist a human request. When a bot opens the request, a human must assist it. Watch the objective and keep energy available for confirmation.
- In an active round, **Leave room** gives up the seat immediately. A recoverable connection drop holds the seat for 30 seconds. When a seat is permanently vacated and another human is still connected or held, a bot takes over that seat with its existing specialty. When the last human seat is gone, the active room closes.

## Instructor quick start

1. Open the public game and check [public health](https://reactor-rescue.onrender.com/health). Allow about a minute for Render to wake if the service has been idle.
2. Create a 2-seat room, join from an independent browser using the invite, choose Engineer and Operator, ready both seats and start. Request and assist coordinated repair from different seats, then maintain the reactor until **Mission results**. Compare the outcome and team score in both browsers.
3. Reload one browser mid-round to check same-seat recovery. After results, select **Play Again** and verify that the crew returns to the lobby. For a bot demonstration, start a separate two-seat room with one human, try **Add bot** and **Remove**, then launch with the vacancy and assist a bot's request.

## Troubleshooting

| Symptom | What to do |
| --- | --- |
| Render shows a loading page or a temporary gateway error | Allow about a minute for the Free service to wake after 15 idle minutes, then retry. Check [public health](https://reactor-rescue.onrender.com/health) for HTTP 200 and `{"status":"ok"}`. This checks HTTP reachability. [Render Free services](https://render.com/docs/free#spinning-down-on-idle) |
| The code is invalid or the room cannot be found | Enter the six-character code from the host or ask for a fresh invite. Codes are case-insensitive. Check that you opened the same game address. A lobby with no connected or held humans expires after 60 seconds. |
| Joining fails or the room is full | Ask the host to check the lobby roster and free a seat by removing a bot. For a larger crew, create a new room with more seats. If the round has started, wait for the host to return the crew to the lobby. |
| Connection interrupted | Keep the tab open while the game reconnects automatically. The clock keeps running, and readings shown during recovery are stale. A recoverable drop holds your seat for 30 seconds. If you reconnect in the lobby, select **Ready** again. |
| Browser reloaded | Reload the same tab on the same origin. The game uses tab session storage to try to restore the saved seat within the 30-second hold. Wait for fresh readings and controls before acting. |
| Session unavailable | Select **Return to room entry**. If the hold expired or you used **Leave room**, join again from the lobby with a current invite. A new join creates a new seat and cannot reclaim a seat during an active round. |
| The server restarted, redeployed or spun down | Rooms, rounds, invitations and reconnect sessions live in memory and are lost when the process stops. Reload the game, create a new room and share its new invite. |
| The page loads but multiplayer fails | Try an up-to-date browser on a network that permits WebSockets. The local browser matrix covers Chromium, Playwright Firefox and Playwright WebKit, including narrow and touch-emulated viewports. [Tested browsers and scope](docs/browser-testing.md#cross-browser-compatibility) |

See [network resilience](docs/network-resilience.md#recovery-cooperation-and-replay) for recovery evidence and [deployment recovery](docs/deployment-recovery.md) for operational checks.

## Local development

Use Node.js 24 LTS and its bundled npm on Windows or Linux. If your version manager supports `.nvmrc`, use it to select the Node major before installing.

```sh
npm ci
npm run dev
```

Open the local URL printed by Vite (normally `http://localhost:5173`). The HTTP server listens on `http://127.0.0.1:3000`. A GET request to `/health` returns HTTP 200 and `{"status":"ok"}`. Vite proxies that path to the HTTP server during development.

Colyseus uses the same `http://127.0.0.1:3000` endpoint for matchmaking and WebSocket connections. Integration tests exercise the production room and register additional test rooms where needed.

The [browser connection adapter](client/src/room-connection.ts) defaults to that endpoint in Vite development and to the page's origin in production. Set `VITE_COLYSEUS_ENDPOINT` to use a different server. Create one adapter per room-flow owner, subscribe with `useRoomConnection`, and call `join(roomId)` explicitly. Join returns `false` on failure or when another connection operation prevents it. The last React subscriber's cleanup releases the room.

See the [command reference](CLAUDE.md#commands) and [repository layout](CLAUDE.md#repository-layout) for development and testing.

Run `npm run check` for lint, type checking and automated tests, then `npm run build` before handoff. The [browser multiplayer suite](docs/browser-testing.md) exercises the built app and authoritative server in independent browser contexts.

## Invite links

Invites use `/?invite=ABCD23` on the page origin and contain the public room code. Development invites point to Vite. In production, the page, room-code lookup, matchmaking, and WebSockets share the Node server's origin.

## Production build and startup

```sh
npm ci
npm run build
npm start
```

Open the URL printed by the server, normally `http://127.0.0.1:3000`. Keep `dist/client`, `dist/server`, and `dist/shared` together with the runtime dependencies. Leave `VITE_COLYSEUS_ENDPOINT` unset for the shared-origin build. Vite bundles the client at build time. At runtime, Node serves the built files and handles multiplayer connections.

## Server runtime

For owner-operated public playtest setup and live verification, see [Render hosting](docs/render-hosting.md). For an unhealthy release, use the [deployment recovery runbook](docs/deployment-recovery.md).

| Variable | Default | Accepted values |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | A hostname or IP address. Use `0.0.0.0` to bind all IPv4 interfaces when the host requires it. |
| `PORT` | `3000` | A decimal integer from 0 to 65535. Use a fixed port with Vite or a hosting proxy. Port 0 picks an available port for direct backend testing and prints the assigned port. |

Set these in the process environment before running `npm start` or `npm run dev`. The Vite health proxy shares the backend host and port settings. Set `VITE_COLYSEUS_ENDPOINT` as well when the browser should connect to a different endpoint.

On SIGINT or SIGTERM, the server stops accepting connections, drains the Colyseus rooms and their WebSocket connections, and waits for the HTTP listener to close. Shutdown waits for room disposal and in-flight HTTP requests. Rooms live in memory and are cleared on restart.

## Contributor and operations guides

- [CONTRIBUTING.md](CONTRIBUTING.md) covers contribution setup, validation and review.
- [Game architecture](docs/game-architecture.md) describes the authoritative rules and room lifecycle.
- [HARNESS.md](HARNESS.md) explains the engineering checks and evaluation evidence.
- [Grading readiness](docs/grading-readiness.md) records the official self-check and instructor playtest criteria.
- [Public release verification](docs/public-release.md) records the current deployment evidence and owner release checks.
- [Render hosting](docs/render-hosting.md) and [deployment recovery](docs/deployment-recovery.md) cover release verification and rollback.
