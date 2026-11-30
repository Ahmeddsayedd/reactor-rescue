# Reactor Rescue

Reactor Rescue is a cooperative real-time multiplayer browser game and AI engineering harness for SDM 2026. The project foundation includes a React landing page and a Node.js HTTP health endpoint.

## Local development

Use Node.js 24 LTS and its bundled npm on Windows or Linux. If your version manager supports `.nvmrc`, use it to select the Node major before installing.

```sh
npm install
npm run dev
```

Open the local URL printed by Vite (normally `http://localhost:5173`). The HTTP server listens on `http://127.0.0.1:3000`. A GET request to `/health` returns HTTP 200 and `{"status":"ok"}`. Vite proxies that path to the HTTP server during development.

Colyseus uses the same `http://127.0.0.1:3000` endpoint for matchmaking and WebSocket connections. The integration tests register a test-only room to verify connectivity.

The [browser connection adapter](client/src/room-connection.ts) defaults to that endpoint in Vite development and to the page's origin in production. Set `VITE_COLYSEUS_ENDPOINT` to use a different server. Create one adapter per room-flow owner, subscribe with `useRoomConnection`, and call `join(roomId)` explicitly. Join returns `false` on failure or when another connection operation prevents it. The last React subscriber's cleanup releases the room.

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start the Vite client and watch the TypeScript HTTP server. |
| `npm run lint` | Run ESLint. |
| `npm run typecheck` | Check TypeScript without emitting files. |
| `npm test` | Run the Vitest suite once. |
| `npm run check` | Run lint, type checking, and tests in order. |
| `npm run build` | Type-check the project, bundle the client in `dist/client`, and compile the server and shared modules in `dist/server/src` and `dist/shared/src`. |
| `npm start` | Serve the built browser app and multiplayer backend on one port. |

`client/src` contains the browser entry point and styles. `server/src` contains the HTTP server and endpoint tests. `shared/src` contains constants shared by the server and Vite configuration.

## Invite links

The [public multiplayer preview](https://reactor-rescue.onrender.com) launched on Render Free at revision `b7c15a0`. On November 30, 2026, HTTPS `GET /health` returned HTTP 200 and `{"status":"ok"}`. One Colyseus SDK client created a room and a second joined by code. Both connected over WSS and received the same roster and role update. The test room's code expired after both clients disconnected. See [hosted verification](docs/render-hosting.md#public-transport-preview).

Render Free can spin down after 15 idle minutes. Allow about a minute for the first request to wake the service. Restarts and spin-downs clear active rooms and invite codes. [Render Free plan](https://render.com/docs/free)

Choose a **Crew size** of two, three, or four, then select **Create room** and **Copy invite link**. Invitations use `/?invite=ABCD23` on the application's current origin and contain only the public six-character room code. Open the link in another browser or tab and select **Join room**. Codes are case-insensitive. A full room or a room with an active round rejects new players. A room's invitation expires when its last connection leaves and the room is disposed.

The invite URL uses the page origin. In development, invitations use the Vite origin. In production, the page, room-code lookup, matchmaking, and WebSockets share the Node server's origin.

## Production build and startup

```sh
npm ci
npm run build
npm start
```

Open the URL printed by the server, normally `http://127.0.0.1:3000`. Keep `dist/client`, `dist/server`, and `dist/shared` together with the runtime dependencies. Leave `VITE_COLYSEUS_ENDPOINT` unset for the shared-origin build. Vite bundles the client at build time. At runtime, Node serves the built files and handles multiplayer connections.

## Server runtime

For owner-operated public playtest setup and live verification, see [Render hosting](docs/render-hosting.md).

| Variable | Default | Accepted values |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | A hostname or IP address. Use `0.0.0.0` to bind all IPv4 interfaces when the host requires it. |
| `PORT` | `3000` | A decimal integer from 0 to 65535. Use a fixed port with Vite or a hosting proxy. Port 0 picks an available port for direct backend testing and prints the assigned port. |

Set these in the process environment before running `npm start` or `npm run dev`. The Vite health proxy shares the backend host and port settings. Set `VITE_COLYSEUS_ENDPOINT` as well when the browser should connect to a different endpoint.

On SIGINT or SIGTERM, the server stops accepting connections, drains the Colyseus rooms and their WebSocket connections, and waits for the HTTP listener to close. Shutdown waits for room disposal and in-flight HTTP requests. Rooms live in memory and are cleared on restart.
