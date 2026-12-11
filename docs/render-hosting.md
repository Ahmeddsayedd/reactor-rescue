# Render hosting

Render is the preferred candidate for the project's public playtest. A native Node Web Service supports Node.js 24 and serves the production build and Colyseus from one public origin. Render terminates TLS and forwards HTTP requests and WebSocket upgrades to the same Node listener. Clients use HTTPS and WSS on the assigned `onrender.com` hostname. Render imposes no fixed WebSocket duration limit. Idle spin-down, network failures, deploys, and instance replacement can still end a connection. [Node versions](https://render.com/docs/node-version) · [Web Services](https://render.com/docs/web-services) · [WebSockets](https://render.com/docs/websocket)

The [Blueprint](../render.yaml) specifies one Free instance with automatic application deploys disabled. It installs build dependencies with `npm ci --include=dev`, runs `npm run build`, and starts the compiled server with `npm start`. Node binds to `0.0.0.0` and reads the provider's `PORT` environment variable, which defaults to `10000` on Render. Render probes `GET /health` for HTTP readiness. That probe checks the listener. The two-browser test below verifies multiplayer. [Blueprint reference](https://render.com/docs/blueprint-spec) · [Health checks](https://render.com/docs/health-checks)

## Owner setup

1. Sign in to the owner-controlled Render workspace or create an account. Connect GitHub and grant Render access to `Ahmeddsayedd/reactor-rescue`. Use a workspace without a payment method for a no-charge playtest.
2. In the Render Dashboard, choose **New → Blueprint**, then **Connect** for the repository. Set the Blueprint name to `reactor-rescue`, choose `main` once it contains the reviewed configuration, and keep the Blueprint path at `render.yaml`. To verify before merge, the owner can select the reviewed PR branch for the initial playtest.
3. Before clicking **Deploy Blueprint**, confirm the preview lists one Node Web Service on the **Free** plan. Keep autoscaling disabled and the instance count at one. Use the root directory, the commands and health check from the Blueprint, and Render's injected `PORT`. Leave `VITE_COLYSEUS_ENDPOINT` unset so the compiled client uses its own origin.
4. Follow the build and deploy logs. Confirm Node 24, successful build, and the server listening on `0.0.0.0` at the assigned port. Copy the public HTTPS service URL from the Dashboard. Future application releases can use the service's **Manual Deploy** control. Schedule them outside playtests. [Blueprint setup](https://render.com/docs/infrastructure-as-code) · [Deploy controls](https://render.com/docs/deploys)

For release baselines, rollback authorization, and incident verification, see the [deployment recovery runbook](deployment-recovery.md).

## Live verification

1. Open the public HTTPS URL and verify `/health` returns HTTP 200 and `{"status":"ok"}`. Allow the service to wake if the browser shows a loading page.
2. Create a two-seat room and copy its invite link. Open the link in a second browser and join. Verify both browsers see the same roster. In the network inspector, confirm that room-code lookup uses HTTPS on the same origin and both WebSocket upgrades return 101 on WSS.
3. Keep the two connections open for at least 20 minutes during an active test session. Verify later changes to roles or readiness still propagate over the same connections, then launch the round. Record the service URL, deploy commit, one-instance setting, test duration, and results in issue #97. Account authorization, provisioning, and this live check are owner-operated.

## Deployment smoke command

Run from the repository root with Node 24 and the locked dependencies installed.

```sh
npm run smoke:deployment -- https://reactor-rescue.onrender.com
```

The command requires the target origin explicitly. Use HTTPS for deployed services and HTTP only for loopback testing. It checks the health response, homepage, one JavaScript and one CSS asset, and matching-origin WSS. It creates one dedicated two-seat lobby, resolves its code, joins as a second independent SDK client, and verifies both clients see distinct human seats and the server's accepted Engineer selection.

The default version comes from the checkout's shared protocol. For a known earlier deployed release with the same lobby contract, append `--protocol-version N` using the version from that revision. The command reports a protocol incompatibility on HTTP 409. It never negotiates a version automatically.

Health warm-up makes at most three attempts, each bounded at 25 seconds, with waits of four and six seconds after a request failure or HTTP 502, 503, or 504. Other HTTP requests and WebSocket handshakes have eight-second deadlines. Room creation and join each run once. The check phase has a 120-second deadline, with up to four additional seconds for cleanup. The process watchdog allows one final second for shutdown. [Render Free service wake-up](https://render.com/docs/free#spinning-down-on-idle)

Each check prints a result. Exit `0` means the smoke check passed, `1` identifies a failed hosting, transport, protocol, application, or cleanup check, and `2` indicates invalid command arguments. The command asks both clients to leave and falls back to consented socket close if the SDK leave stalls. Empty rooms then follow the deployed lobby expiry policy. The run exercises lobby transport and synchronization. Browser interaction, active-round behavior, and sustained-session testing remain separate.

### Observed public run

On December 10, 2026, from **21:22:28 to 21:22:51 UTC**, the public target passed health, homepage, JavaScript, and CSS. It rejected the checkout's protocol 11 with HTTP 409, yielding exit `1` at room creation.

The [GitHub deployment record](https://api.github.com/repos/Ahmeddsayedd/reactor-rescue/deployments/8180111574) reports revision `b7c15a0d92e0746a670e9cfe81d996349e74a79b` and a [successful deployment to this public origin](https://api.github.com/repos/Ahmeddsayedd/reactor-rescue/deployments/8180111574/statuses). That revision uses protocol 1. This is the recorded deploy revision. The smoke command does not read a commit identifier from the service.

From **21:24:21 to 21:24:27 UTC**, a follow-up with `--protocol-version 1` passed health, homepage, both assets, WSS room creation, room-code lookup, independent WSS join, and synchronized Engineer selection. The command used the consented WebSocket fallback after an SDK leave deadline and confirmed both clients closed. The run exited `0`. The lobby's eventual expiry was verified in the local integration tests.

## Public transport preview

The owner reported the initial Render Free deployment at revision `b7c15a0`. The public origin is [reactor-rescue.onrender.com](https://reactor-rescue.onrender.com).

On November 30, 2026, the public HTTPS health endpoint returned HTTP 200 with `{"status":"ok"}`. Two independent Colyseus SDK clients ran outside the Render instance. The first created a two-seat lobby and obtained the room code from synchronized state. The second resolved that code over HTTPS and joined the same room ID. Both open sockets used WSS on the public host, and both clients observed the same two-seat roster and the Engineer role update.

The SDK leave handshake stalled during the smoke test. Both sockets were closed directly with reconnection disabled. A follow-up lookup returned HTTP 404 with `expired-room-code`, confirming room disposal. This preview check covered connection, synchronization, and cleanup. The sustained-session check above is a separate procedure.

## Free plan limits

- As of November 30, 2026, Free web compute costs **$0/month** and includes 512 MB RAM. Render allows only one instance on Free. This suits playtests with in-memory rooms. [Pricing](https://render.com/pricing) · [Free services](https://render.com/docs/free)
- After 15 minutes without inbound traffic, including WebSocket messages, a Free service can spin down. The next HTTP request or new WebSocket connection wakes it, typically in about a minute. Instance restarts, deploys, maintenance, and spin-down lose all rooms and invite codes. Players must create a new room and share a new invitation. Free local storage is ephemeral. [Free services](https://render.com/docs/free) · [WebSockets](https://render.com/docs/websocket)
- The workspace gets 750 Free instance hours per calendar month. Exhausting them suspends its Free services until the next month. Internet-bound WebSocket traffic counts toward outbound bandwidth, and builds consume pipeline minutes. With no payment method, exceeding included bandwidth suspends Free services and exceeding included pipeline minutes disables new builds for the rest of the month. A workspace with billing enabled can incur overage charges. Check **Billing → Monthly Included Usage** before a playtest. [Free services](https://render.com/docs/free) · [WebSockets](https://render.com/docs/websocket)
