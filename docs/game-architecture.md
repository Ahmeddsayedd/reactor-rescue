# Reactor Rescue game architecture

Reactor Rescue uses TypeScript, React, Vite, Node.js 24, and Colyseus. One Node process owns the simulation and its in-memory rooms. Colyseus carries player intents and replicates public state. The [shared multiplayer types](../shared/src/multiplayer.ts) define the wire contract. React displays server state and sends intents. Scope ends at one room's lifecycle and round rules. Accounts, persistent storage, and multi-instance coordination are outside this design.

## Room and round lifecycle

The production Node listener serves the built browser app, health endpoint, room-code lookup, matchmaking, and WebSocket upgrades from one origin. See [production build and startup](../README.md#production-build-and-startup).

The server registers the `reactor-rescue` room type. Each room starts with a fresh lobby snapshot and the initial reactor readings. An empty lobby has a 60-second grace period, measured on the server's monotonic clock from creation or the last human's final departure. A human admitted strictly before the deadline cancels it. Bots and unconsumed reservations do not keep a lobby alive. A later departure starts a fresh grace period. Active and ended rooms retain Colyseus empty-room disposal behavior.

The initial room snapshot includes `roomCode`, a server-issued six-character code. To join, call `GET /room-code?code=...` and pass the returned `roomId` to the Colyseus SDK's `joinById`. The endpoint trims surrounding whitespace and accepts either ASCII letter case. It returns `400` with `invalid-room-code`, or `404` with `unknown-room-code` or `expired-room-code` in the JSON `error` field. The resolver only returns public room IDs. The SDK still handles seat reservations and connection credentials.

The landing page offers separate forms to create a room with a selected crew size or join one by code. An invitation link opens the join form with its code supplied. Both paths use the same connection adapter, which permits one pending connection attempt. The forms retain their inputs on failure and let the player retry.

The room's patch loop checks the deadline and retires the code before starting Colyseus disposal, which stops its clock and clears reservation and room timers. Code lookup also checks the deadline so a lookup at the boundary returns `expired-room-code` even before the next patch. Matchmaking and reservation consumption both enforce the deadline. A room can still close between lookup and join, in which case the existing room-unavailable handling applies. The server keeps issued codes in memory until restart so an expired code cannot resolve to another room during that process lifetime.

The [Colyseus room schema](../server/src/room-state.ts) carries the public roster, phase, reactor readings, and server clock. On join, the server assigns distinct public player and seat IDs, an increasing per-room `joinOrder`, and a default name such as `Player 1`. A private, per-room mapping binds the connection to its seat. New admissions always get fresh identities. Session IDs, reconnect credentials, and reservation deadlines stay outside the schema.

The browser adapter exposes `orderedSeatIds` alongside the `crew` lookup, ordered by the server's `joinOrder`. The roster displays occupied seats in that order, then one empty row for each remaining seat in the synchronized crew capacity. It identifies the local seat and current host and shows each seat's role, readiness, and connection status in text. Bots are server-controlled and have no client connection. A temporarily disconnected human keeps a roster entry with `connected: false`. An empty row represents a vacant slot. Names and status changes do not reorder seats.

An unconsented WebSocket close with code 1000, 1001, 1005, 1006, or the SDK's network-change code holds an acknowledged human seat for **30 seconds** on the server's monotonic clock. The hold preserves the seat and player IDs, display name, order, and role. A lobby hold clears readiness, retains role ownership, counts against capacity along with pending join reservations and bots, and blocks launch. Held seats cannot act. Intentional leave through the room protocol, server shutdown, and protocol errors bypass the hold. Duplicate drop notifications leave the original deadline intact. [Controlled-clock seat tests](../server/src/disconnected-seats.test.ts).

The browser adapter retries a dropped connection using its in-memory Colyseus session ID and the random reconnect credential issued privately during the room handshake. It offers the credential in the WebSocket subprotocol header, and the server negotiates a fixed subprotocol name. The credential stays out of URLs, synchronized state, and application diagnostics. Production uses WSS, and infrastructure that captures request headers must redact the reconnect subprotocol offer. The server verifies the credential against the original session's live reservation in the target room. Names, room codes, and public seat or player IDs confer no reconnect authority.

Colyseus consumes the reservation once. The room clears its hold, rotates the credential, and marks the original seat connected. Colyseus sends a fresh authoritative snapshot, and the adapter accepts new actions after synchronizing it. The round clock, resources, cooldowns, and action history belong to the same server room throughout. A host who returns within the grace period regains authority over the held host seat. Final departure transfers authority under the existing join-order rule, and a returning player fills a host vacancy if no connected human had been available to inherit it.

### Browser reload recovery

The browser saves one recovery record in `sessionStorage`, scoped to the page origin and tab and checked against the configured server endpoint and multiplayer protocol version. It contains the process, room and session IDs needed to route the socket and the current reconnect credential. The browser does not persist the roster, seat or player identity, role, clock, resources, or objective state. Credentials rotate after both automatic transport recovery and reload recovery, and the adapter replaces the saved record.

On page exit the adapter closes the transport without sending an intentional leave. On startup it validates the saved record and opens a new WebSocket to the configured endpoint using the same private subprotocol offer. The entry forms wait while recovery is in progress. If the previous socket is still closing, the adapter retries a reservation rejection briefly. The server checks its 30-second hold and sends the current snapshot and original seat ID on success. A rejected or unreachable session clears the saved record and offers a return to room entry. Malformed or out-of-scope records are discarded. Storage errors leave ordinary create, join and in-page reconnect available. Selecting **Leave room** clears the record immediately. Stopping automatic reconnection cancels local retries, and the server releases the seat at its deadline.

Recovery depends on the original server process and a live seat reservation. The deadline starts when the server observes the disconnect, so the browser leaves expiry decisions to the server. An independent tab that has no valid record can only enter through ordinary matchmaking. Browsers can copy session storage when duplicating a tab or opening a same-origin page with an opener. A copied credential can only consume a live reservation once, and rotation invalidates it. Same-origin scripts can read session storage, so this policy does not protect against script injection or access to the browser profile. Production requires WSS and redaction of the reconnect subprotocol offer in any infrastructure that captures headers.

The connection status region announces when a room is connected, when an in-page drop triggers automatic reconnection, and when reload recovery checks a saved seat. During automatic reconnection, room actions are withheld and an active round shows only the last received reactor readings, labeled stale. The UI displays the server's 30-second hold policy without a countdown because the browser has no authoritative deadline. After the adapter receives both fresh state and the local seat confirmation, it announces restoration and focuses an available round, lobby, or replay control, with the current screen heading as a fallback. If recovery ends unsuccessfully, focus moves to **Return to room entry**. The server can reject a reservation without reporting whether a bot took over, so the interface explains that possibility conditionally. Returning to room entry enables ordinary matchmaking and any resulting admission creates a new session.

#### Manual verification

1. Create a two-seat room and join from a separate browser profile or independently opened tab. Set roles and ready both players, then launch.
2. Cool the reactor and open or complete a coordinated repair. Reload the player tab within the seat hold. Verify the same player and role return, the same round keeps ticking, and the reactor and objective state agree with the other player's view. Reload again and send a new action to check credential rotation and subscriptions.
3. Interrupt the player tab's network transport using browser developer tools or a local proxy that closes the WebSocket while leaving the other player's connection open. Verify the automatic reconnection announcement, the stop button's keyboard focus, the stale readings, and the absence of gameplay and join actions. Restore connectivity within the server hold. Verify the restoration announcement, focus on a useful control, updated readings and timer, and successful submission of a new action. Repeat from the lobby and verify readiness reflects the server's current state.
4. In the production build, navigate the player tab to the same origin's `/health` URL. Wait more than 30 seconds, then enter the app URL in the address bar. Verify **Session unavailable** and activate **Return to room entry** with the keyboard. Reload and verify the expired session is no longer attempted. If the round remains active, check the other player's roster for the permanent bot replacement.
5. Choose **Leave room** and reload. Verify room entry opens without attempting recovery. Try the invite in an independent browser session during an active round and verify it cannot take the held seat.
6. In browser developer tools, replace the recovery record with malformed data, without copying its values into reports. Reload and verify room entry still works. If storage is blocked, verify create, join and leave still work.
7. Check the outage and restored layouts at narrow and wide viewport widths with reduced motion enabled. With a screen reader, confirm that status changes are announced and stale readings are clearly labeled. Confirm no reconnect credential appears in page text, the address bar, or application diagnostics.

At the deadline, the server revokes the reservation and private session mapping. The patch loop and active round clock expire holds, and lobby lookup and admission check deadlines before using a held seat. Active rounds continue ticking during a hold. A reconnect must reach the server's restoration hook before the deadline. The hook consumes the hold and rotates the credential synchronously. An expired credential cannot restore the seat even if the client reached WebSocket admission before the deadline. Normal matchmaking cannot reclaim a held seat.

An eligible active seat passes to a bot on permanent departure while a connected or held human remains. Intentional leave is permanent immediately. The public roster patch keeps the seat ID, join order and specialty, and publishes a new server-generated player ID, bot name and `takeover` origin. The bot has no client connection or private session. The same seat retains cooldowns and cooperation references, so its replacement controller cannot confirm a request opened by that seat. Resources, elapsed time, incidents and cooperation progress continue in the same round. The existing bot scheduler evaluates takeover bots on its normal cadence. The dispatcher tracks bot requests separately from the former human's requests so old IDs or a full human request history cannot block bot actions.

Permanent departure transfers host authority to the first eligible connected human. If only held humans remain, a successful reconnect can restore human host authority. When the last human permanently leaves an active or ended room, the server retires its code and disposes the room, stopping the round timer and clearing private state. In the lobby, the last human departure starts the existing 60-second abandonment grace. A departure in the ended phase removes the live human seat and leaves the launch roster and finalized summary intact.

The existing crew roster shows the seat as server-controlled after takeover. The browser has no separate takeover notification or handback control. Room and takeover state are held in memory for the life of the server process.

#### Room disposal and server shutdown

The room retires its code and stops round work as soon as disposal starts. The round timer also drives bot decisions, and the room patch loop checks the lobby expiration deadline. Disposal clears that deadline, drops the private simulation and action history, and releases session, generation, and traffic records. Colyseus rejects held reconnection reservations and clears reservation and room timers. Repeated disconnect callers share the same completion, and delayed action, patch, and tick callbacks cannot update a disposing room. Retired codes remain reserved for the process lifetime so old invites cannot resolve to a different room.

On SIGINT or SIGTERM, the listener stops accepting new work and cancels incomplete matchmaking bodies. The server settles matchmaking requests that already entered the router before Colyseus disposes rooms. HTTP sockets that fail to drain are closed after five seconds. The WebSocket transport closes any sockets left after room disposal, gives them one second to complete the close handshake, and terminates any stragglers. The process reports completed shutdown without including session credentials. Repeated stop calls await the same result.

The [cleanup tests](../server/src/room-cleanup.test.ts) compare live room and timer counts with their baseline across repeated create, play, depart, and expire cycles. They also check reservation timer cancellation and invoke captured callbacks after disposal begins. The [runtime tests](../server/src/runtime.test.ts) cover incomplete and in-flight admissions, socket closure, and shutdown messages on both signals. The measurements cover tracked resources in a single local process. Heap retention and hosted process termination require separate validation.

#### Automated recovery coverage

The [seat lifecycle suite](../server/src/disconnected-seats.test.ts) connects independent clients to the production server on loopback. Lobby scenarios verify that a held seat retains identity, order, and role, clears readiness, counts against capacity, and restores the host across repeated reconnects. Separate cases exercise invalid, cross-room, expired, and consumed credentials, including two sockets racing to claim a single hold.

The three-client round scenario drops the host and a guest together while a cooperative repair is open. The observer sees both reservations and receives the next reactor tick. Both recovered clients converge with the observer on the current round, resources, and cooperative request. The scenario then completes the repair, expires a second host hold, verifies bot takeover and host transfer, and continues through round completion and replay. The old credential cannot reclaim the bot seat. An action retry after recovery has no extra effect, a prior-round action is rejected, and its request ID can produce exactly one effect in the new round.

The [traffic tests](../server/src/multiplayer-traffic.test.ts) verify that action budgets survive reconnect while another player keeps acting. The [adapter tests](../client/src/room-connection.test.ts) cover in-page drop and reload recovery through the client adapter. Tests use controlled clocks for grace deadlines, action budgets, and simulation ticks. Socket acknowledgements and bounded state predicates synchronize the clients. These checks cover one process and SDK transports over loopback. Browser, proxy, and hosted network behavior are covered separately by the manual verification steps.

The issue #94 focused run passed all 39 tests across the seat lifecycle, traffic, and adapter suites on Node 24.

### Multiplayer traffic

| Surface | Server policy |
| --- | --- |
| Matchmaking POST | The server reads at most 1 KiB of UTF-8 before parsing JSON, including chunked requests. The body must arrive within five seconds. Production room options are limited to the protocol version, optional crew size, and optional seat-ID flag. |
| Admission | Room-code lookups and matchmaking POSTs share a budget of 60 requests in a burst, refilling at 10 per second per socket peer address. WebSocket upgrades, including reconnects, use a separate budget with the same rates. Each peer can have at most eight HTTP matchmaking requests in progress. HTTP limits return `429` with `Retry-After: 1`. Oversized bodies return `413`. |
| WebSocket transport | Colyseus caps incoming messages at 4 KiB and disconnects a connection if it exceeds the 120-message-per-second backstop. This leaves space for protocol traffic and any legal action with maximum-length IDs and Unicode text. |
| Human intents | Each admitted session has a 24-action burst and refills at eight actions per second. It can have at most eight lobby actions in progress. The server charges malformed actions and duplicate IDs as well as valid actions. A correlatable over-limit action receives a targeted `rate-limited` acknowledgement. A second correlatable over-limit action within one second closes that client's connection. Payloads without usable correlation fields receive no acknowledgement. |

Supported gameplay actions have cooldowns measured in seconds, and cooperative confirmations and lobby edits can happen back-to-back. The burst accommodates a sequence of rapid edits or a short retry burst, while the sustained rate leaves headroom for several independent controls. The HTTP allowance accommodates a full crew joining together, each with a code lookup, a reservation, and a WebSocket handshake. The limits are fixed server constants in [traffic-limits.ts](../server/src/traffic-limits.ts).

The action budget survives reconnect and replay. Existing per-round deduplication retains up to 256 IDs per actor, preserving earlier outcomes at capacity. Excess traffic never enters the dispatcher, and held seats retain their history until final departure or round end. Permanent departure deletes the human's budget and history. Room disposal clears remaining session tracking. Server-scheduled bots still enter the authoritative dispatcher and use their own action history.

Each admission table holds up to 2,048 peer entries and reclaims entries idle for 60 seconds when processing new traffic. Work in progress keeps its entry alive. HTTP and WebSocket admission limits use the TCP peer address and ignore client-supplied forwarding headers. People behind the same NAT or reverse proxy share admission capacity. When a table is full, new peer addresses must wait for an idle entry to expire. These process-local limits bound application work per peer or session. Hosting-layer controls are still needed for distributed floods, connection exhaustion and network saturation.

In the lobby, `set-display-name` updates the sender's own seat and returns a typed acknowledgement to that connection. The server normalizes names to Unicode NFC, trims and collapses spaces, and bounds the normalized name to 24 Unicode code points. Inputs over 128 UTF-16 code units are rejected before normalization. Names allow letters, marks, numbers, spaces, periods, apostrophes, and hyphens, with at least one letter or number. Names are labels and may repeat. Matchmaking and lobby actions reject explicitly submitted player, seat, session, or reconnection identifiers with `identity-claim-not-allowed`. Clients correlate acknowledgements using a nonempty request ID of at most 128 UTF-16 code units.

Hosts can choose two, three, or four seats when creating a room. The default is four. The first admitted human seat becomes host. A held host keeps its designation but cannot act. On final departure, the connected human with the lowest `joinOrder` becomes host. If none qualify, `hostSeatId` is cleared until a human joins. The browser labels the synchronized host. The server authorizes host-only actions using `isHost(client)`, which resolves the actual connection to its current seat. A fresh connection from a former host has no inherited authority.

The host can use `set-crew-size` in the lobby. A reduction below connected humans, held humans, pending reservations, and configured bots is rejected. Colyseus reserves seats against the current capacity, and the room checks the lobby phase again when a client consumes a reservation.

Matchmaking reports `room-full` (460), `invalid-capacity` (461), or `admission-unavailable` (462). The invite flow resolves the room code before admission, so a valid code can still lead to a full or closed room. Capacity edits report `invalid-capacity`, `host-required`, `wrong-phase`, or `capacity-below-occupancy` through the lobby action acknowledgement.

| Phase | Server behavior |
| --- | --- |
| Lobby | The human host selects a capacity of two, three, or four seats and can add or remove bot seats. Removing a bot frees its seat for a human. Slots cannot be overbooked. Humans select distinct specialties and mark themselves ready. |
| Launch | Only the host can launch. At least one human must be connected, and every human seat must be connected, assigned a specialty, and ready. The server fills remaining seats with bots and assigns them unused specialties in table order. The server allocates one new round ID and resets the simulation. |
| Active | The server advances one logical tick per simulated second. The round ends on a hard loss or after tick 180. Disconnected humans retain their seats and specialties through the grace period. Permanent vacancy passes the seat to a bot while humans remain. The round summary uses the captured launch roster. |
| Victory or defeat | The server finalizes exactly once and publishes the result and reason alongside the final synchronized readings and cooperation state. Ticks and gameplay actions stop. |
| Replay | Only the host can return the room to the lobby. The room code, capacity, human seats and their specialties, and explicitly configured bots carry over. Launch-fill and takeover bots are discarded and human readiness resets. Unexpired human holds retain their original deadlines. A later launch takes a fresh round ID and starts with fresh resources, cooldowns, requests, and cooperation state. |

In the lobby, `select-role` assigns Engineer, Operator, Technician, or Commander to the sender's own seat. The server checks availability and changes the assignment together. A successful role change clears readiness and releases the previous role. Selecting the same role leaves readiness as it was. Conflicts return `role-unavailable`, unrecognized roles return `invalid-role`, and requests outside the lobby return `wrong-phase`. Any two distinct specialties are valid for a two-seat crew.

In the lobby, `set-ready` accepts a Boolean for the sender's own connected human seat. Marking ready requires a valid specialty and otherwise returns `role-required`. Marking not ready is allowed before choosing a specialty. The server publishes `lobbyReady` when at least one human seat exists and every human seat is connected, assigned a valid specialty, and ready. Bots do not contribute. Launch checks the live `isLobbyReady()` condition.

The lobby shows the specialty bonuses, the local selection, and specialties held by other seats. Readiness controls reflect the local seat, and the launch panel explains which human readiness requirement remains. The current host sees the launch and bot management controls. Lobby preparation actions wait for server acknowledgement, and an accepted launch stays pending until the server synchronizes the active phase.

`launch-round` requires the current connected host and a ready lobby. The occupied crew must fit its selected capacity and assigned specialties must be distinct. The server assigns one fresh round ID and changes the phase to active at tick zero in a single synchronous transition. Later launch requests receive `wrong-phase`. Fresh joins and outstanding reservations can no longer admit players. The server fills all remaining seats from the unused specialties in table order. Configured bots keep their identities and specialties.

After victory or defeat, the connected host can send the lobby intent `replay` with the finished round's `roundId`. A non-host receives `host-required`, a replay outside the ended phase receives `wrong-phase`, and an ID for a different finished round receives `wrong-round`. A successful replay returns the same room and invite code to the lobby, resets human readiness, and keeps connected and held humans and configured bots with their specialties. Existing holds retain their deadlines. Launch-fill bots leave the live roster, and configured bots stay ready.

Replay discards the old simulation and resets the live telemetry while preserving the previous summary in the lobby. The room clock stays stopped until the host launches through the normal readiness checks. Launch clears the old summary and initializes a fresh simulation, round ID, and clock. Round actions and clock callbacks carrying the previous round ID cannot advance or alter the new round.

The connected host may send `add-bot` or `remove-bot` in the lobby. A configured bot takes the first unused specialty in table order and starts ready. Bot seats count toward capacity alongside connected humans and outstanding reservations. Removing a bot frees its specialty and admission slot. Both configured and launch-fill bots have public server-generated identities and are marked by their origin. Bots have no client connection or host authority.

The browser opts in to a targeted `your-seat` message containing its public seat ID. It uses that ID with the synchronized host and readiness fields to present launch eligibility. The server still authorizes the command against the actual connection.

The room marks the seat matching `your-seat` as the local player. The display-name form keeps the draft on rejection and associates the server's validation feedback with the field. The room code and lobby invite URL are copyable from labeled, read-only fields. If clipboard access fails, the browser selects the field contents for manual copying. Invite URLs use the application origin and public room code.

An accepted launch starts one room-scoped timer. Each scheduled second advances the server by one logical tick, and the client displays `durationTicks - elapsedTicks` from the synchronized snapshot. The server evaluates the outcome after each complete tick. A hard defeat or the evaluation at tick 180 enters the terminal `ended` phase and clears the timer. Room disposal also clears the timer.

### Lobby race coverage

[Lobby race integration tests](../server/src/lobby-races.test.ts) exercise independent SDK clients over the production HTTP and WebSocket listener. Human reservations and a host's bot addition compete for the last slot. Removing a bot during concurrent joins frees only one slot. Competing role claims followed by readiness requests produce one ready specialist. Launch competes with a readiness withdrawal, duplicate requests, and a fresh join. A host transfer is checked while both remaining clients request host-only edits.

The tests compare acknowledged outcomes with the authoritative roster and synchronized client snapshots. They require capacity and role uniqueness, a connected human host, and one timer and round ID after a successful launch. Separate [expiration tests](../server/src/reactor-rescue-room.test.ts) use a controlled clock to cover admission before expiry and concurrent fresh and reserved joins at the deadline.

The checks allow either legal order across connections and use bounded acknowledgement and state waits. They cover selected single-server races over loopback, including concurrent reconnect claims, deadline enforcement and active-round resynchronization.

The server initializes a fresh simulation after validating launch. It publishes temperature 40, energy 70, integrity 90, and elapsed tick zero in the launch snapshot. Each round owns its empty action queue, seat cooldowns, acknowledgement history, and cooperation state. A rejected launch leaves the current state intact.

## Protocol compatibility

The browser passes the shared `MULTIPLAYER_PROTOCOL_VERSION` as `protocolVersion` in Colyseus matchmaking options for creation and joining, including invite joins. The production room requires an exact numeric match before matchmaking reserves a seat. Missing, malformed, and unsupported versions all return matchmaking code `409` with the reason `protocol-incompatible`. Room-code lookup remains public and does not reserve a seat. Bump the shared version when changing the wire contract incompatibly, and deploy the browser and server together.

The adapter reports `protocol-incompatible`, `invalid-room-code`, `room-unavailable`, `network-unavailable`, or `unexpected-server-error` with user-facing guidance. Unknown and expired invite codes share `room-unavailable` and display distinct messages. The adapter displays its own messages so upstream details stay out of the UI.

## Reactor rules

These integer values are initial defaults for playtesting.

The current heat step adds 1 per active tick and clamps the result to 0–100. The server counts consecutive ticks whose resulting temperature is 80 or higher. A resulting temperature below 80 resets the exposure count, so recovery is evaluated after drift. Sustained heat below 100 never independently ends the round. The existing heat-based integrity damage still applies. Temperature is synchronized to clients.

The active tick also consumes 1 energy from the shared reserve, starting at 70 and clamping to 0–100. Clients receive the resulting reserve in the room snapshot. The server's expenditure helper accepts whole, nonnegative costs only when the reserve covers the full cost. Rejected expenditures leave the simulation intact. Gameplay action handlers can use the helper after validating other preconditions.

After both drift steps, heat at 80 or above costs 2 integrity and an empty energy reserve costs 1. The server adds the damage, clamps integrity to 0–100, and uses the resulting integrity to evaluate the outcome before synchronizing the readings.

| Resource | Initial | Range | End-of-step behavior |
| --- | ---: | --- | --- |
| Temperature | 40 | 0–100 | Rises by 1 each tick. A resulting temperature of 80 or more deals 2 integrity damage. |
| Energy | 70 | 0–100 | Falls by 1 each tick. A resulting energy of 0 deals 1 integrity damage. |
| Integrity | 90 | 0–100 | Takes the sum of heat and energy damage in the same tick. Repairs restore it up to 100. |

Clamp each resource change immediately. A cost requires the full amount before any effects. An action at the cap follows its stated effects, including any costs. Each cooldown belongs to a seat and action kind. An action accepted at tick `t` with cooldown `n` is eligible again at `t + n`. A rejected action leaves cooldowns and gameplay state intact.

| Action | Cost | Effect | Cooldown |
| --- | --- | --- | --- |
| Cool | 6 energy | Lower temperature by 10. | 4 ticks |
| Route power | 0 energy | Restore 18 energy and raise temperature by 1. | 6 ticks |
| Repair | 8 energy | Restore 10 integrity. | 5 ticks |
| Request coordinated repair | 0 energy | Open one crew-wide request through tick `t + 8` inclusive. Reject if a request is open or cooperation is already complete. | 6 ticks |
| Confirm coordinated repair | 8 energy | A different seat confirms the current request, restores 16 integrity, and marks cooperation complete for the round. A valid confirmation records completion even if integrity is already full. | Once per round |

All seats can use every action. A specialty changes one parameter, so unused specialties never block a two-seat crew.

| Specialty | Advantage |
| --- | --- |
| Engineer | Cool lowers temperature by 12. |
| Operator | Route power restores 20 energy. |
| Technician | Repair restores 14 integrity. |
| Commander | A coordinated repair request opened by this seat stays open through tick `t + 10`. |

The server records the requesting seat ID. A confirmation must reference that request and come from a different seat before it expires. Reconnect or bot takeover preserves seat identity and cannot satisfy the distinct-seat condition by itself. Humans and bots can open requests. The bot policy confirms human requests and leaves bot-opened requests for humans to confirm. A stable reactor without a completed coordinated repair loses at the deadline.

### Emergency shutdown

All specialties may arm and confirm during an active round. At temperature 80 or higher, a seat may arm the room's single emergency shutdown request for zero energy, starting a 10-tick arming cooldown for that seat. The request remains eligible through tick `t + 6` inclusive, or `t + 9` inclusive for a Commander. A pending shutdown can coexist with a pending coordinated repair.

A different eligible seat may confirm the matching request while temperature is at least 80 and at least 12 energy is available. Confirmation atomically spends 12 energy, reduces temperature by 30 within the resource bounds, and preserves integrity. The server clears the pending request and records shutdown usage once per round. Rejected confirmations preserve gameplay state. Retries use round action deduplication.

The room synchronizes the pending request and its deadline, requesting seat, and shutdown usage. The round clock clears pending requests on the first tick past their deadline or at round termination. Fresh rounds reset usage, requests, and cooldowns. Shutdown leaves the round active and the mandatory coordinated repair objective still applies.

### Station incidents

Each active round uses the same fixed schedule, independent of room and crew size. At tick zero no incident is active. Each modifier applies on every tick from activation inclusive until expiration exclusive. The windows are disjoint, and activation and expiration have no separate effects. Crew actions remain available throughout and cannot alter the schedule.

| Incident | Active ticks | Duration | Expiration tick | Extra heat per tick | Extra energy consumed per tick | Direct integrity damage per tick |
| --- | --- | --- | --- | --- | --- | --- |
| `cooling-malfunction` | 40–49 | 10 | 50 | 1 | 0 | 0 |
| `power-fluctuation` | 90–101 | 12 | 102 | 0 | 2 | 0 |
| `structural-instability` | 140–154 | 15 | 155 | 1 | 1 | 1 |

After advancing elapsed time the server resolves the incident for the new tick. Add incident heat to ordinary drift, clamp temperature, and then evaluate critical exposure. Next apply ordinary and incident energy consumption together and clamp the reserve. Finally add direct incident integrity damage to the threshold-based damage from the resulting readings and clamp integrity.

The room publishes the incident kind and expiration tick alongside elapsed ticks and reactor readings. Clients can derive remaining ticks by subtracting elapsed ticks from the expiration tick. The room clears the active incident on termination and initializes incident state for each fresh round. [Round pressure measurements](round-pressure-playtests.md) record the effects of these windows and their limits.

## Deterministic step and outcome

The round dispatcher checks request shape, the current round and phase, and the eligibility and specialty of the server-resolved seat. For human actions the server binds the exact live connection to a generation on admission and rotates it on successful restoration. The browser receives the generation in a targeted message and attaches it to every round action. The server verifies both the connection's control of the seat and the submitted generation before looking up request history. An old generation returns `seat-not-eligible`, including for messages the SDK flushes over a restored socket. Actions outside an active round return `wrong-phase`. An earlier round ID during an active replay returns `wrong-round`. Drops revoke the old connection immediately. Permanent departure revokes the human session before bot takeover. The round scheduler supplies server-owned bot seats to the same dispatcher.

Round acknowledgements echo the request ID and submitted round ID. The server records each dispatched intent and its result under the authoritative seat, controller kind and current round. A retry of the same request ID and intent using the current generation returns the prior result without applying the action again. A different valid intent with the same ID returns `request-id-conflict`. The current human seat retains its history across restoration. The takeover bot has its own history. Each seat can record up to 256 IDs per controller kind per round. After that, new IDs return `action-history-full` while recorded IDs remain retryable. The server keeps records until the round ends or the room is disposed.

The browser drops pending gameplay feedback on recovery or a round change and waits for the restored seat, generation and authoritative snapshot before sending new gameplay actions. It does not automatically retry unresolved actions. A disconnect can leave the sender unsure whether an action applied before the drop. The restored snapshot shows current state, and an explicit retry can recover the recorded outcome while the same round remains active. Deduplication is in memory and keyed by request ID. Two submissions with distinct IDs are evaluated separately, and a process restart discards the room and its history.

1. Advance the logical tick and expire any request whose last eligible tick has passed.
2. Apply drift, including any incident modifiers, and then damage using the resulting temperature and energy plus any direct incident damage. Resolve outcomes in this order:
   - Temperature at 100 means defeat by meltdown.
   - Otherwise, integrity at 0 means defeat by system failure.
   - If neither hard loss applies, continue until tick 180. An empty reserve contributes integrity damage and never independently ends the round.
   - At tick 180, victory requires temperature at most 65, energy at least 20, integrity at least 60, and completed cooperation. If any resource fails, record an unstable-reactor defeat. If all three pass but cooperation is incomplete, record a cooperation defeat.
3. If the round remains active, evaluate bots once every two logical ticks, starting at tick 2. Visit bot seats in ascending authoritative `joinOrder`. Each seat can attempt one action and sees the effects of earlier accepted actions at the same tick. The existing room clock drives the pass. There are no independent bot timers.
4. Publish the resulting state. Terminal cleanup stops the clock and clears pending cooperative requests, the active incident, and per-round dispatch state. The bot pass stops on finalization, including before any bot can act at the deadline. The same initial state, ordered intents, and tick sequence give the same result.

## Final team score

The server calculates one team score when the round ends, using the terminal reactor readings, elapsed ticks, cooperation progress, and authoritative outcome. Human and bot actions contribute to the same team state.

| Component | Points |
| --- | --- |
| Survival | `floor(elapsedTicks / 180 × 300)` |
| Integrity | `final integrity × 2` |
| Energy | `final energy` |
| Temperature stability | `100 − final temperature` |
| Cooperation | 100 if mandatory coordinated repair was completed, otherwise 0 |
| Victory | 200 for an authoritative victory, otherwise 0 |

Elapsed ticks are clamped to 0–180 and each resource to 0–100. The sum is bounded to 0–1000 and rounded down to an integer. The outcome is decided before scoring. The room synchronizes `finalScore` with the terminal state and keeps it fixed for the rest of that round. A fresh round starts without a score.

## Round summary

The room publishes an optional `roundSummary` with the ended state. It contains the round ID, outcome and reason, elapsed ticks, final temperature, energy and integrity, mandatory cooperation status, final team score, and the six score components. The score and its breakdown come from the same calculation.

The summary lists seats in join order, with their public seat and player IDs, display names, specialties, and human or bot classification. The server captures the roster after launch fills the remaining seats, so departures during or after the round do not remove participants from the summary.

Finalization creates one frozen snapshot per round and publishes a detached copy through the room schema. Later clock callbacks, rejected actions, and live roster changes leave the published summary intact. The room keeps it in memory through the ended phase and replay lobby. The next launch clears it and captures a new roster.

The browser opens mission results when the synchronized phase becomes ended and waits for a summary with the same round ID. The summary supplies the outcome, final readings, score breakdown and participating crew. The connected host can select Play Again to send the replay intent for that round. Every client returns to the lobby when the server synchronizes the phase change.

## Bot decisions

During an active round, the server can evaluate a bot seat against the current simulation. Cooling is a candidate from temperature 60. It has normal priority through 79 and becomes urgent at 80. Cooling requires at least 6 energy and an expired or absent seat cooling cooldown. The decision reports the expected reduction using the seat's assigned specialty, 12 for an Engineer and 10 for any other specialty.

The bot considers routing at energy 45 or lower and treats energy 20 or lower as urgent. Routing is a candidate only when the seat's routing cooldown has expired or is absent and the temperature after the 1-point heat penalty would be strictly below 80. The decision reports the expected energy recovery, 20 for an Operator and 18 for other specialties.

The bot considers system repair at integrity 75 or lower and treats integrity 40 or lower as urgent. Repair requires 8 energy and an available seat cooldown. The expected recovery is 14 for a Technician and 10 for other specialties. The bot considers initiating coordinated repair when integrity is 75 or lower or the round objective is incomplete. An open request, a completed objective, or a request cooldown blocks initiation under the existing rules. The bot considers arming emergency shutdown at temperature 90 or higher. For either confirmation, it uses the matching pending request and checks the authoritative requesting seat, inclusive deadline, resources, and other existing eligibility rules.

The policy selects the first eligible action in this order.

1. Confirm emergency shutdown.
2. Cool urgently.
3. Arm emergency shutdown.
4. Confirm coordinated repair.
5. Route power urgently and safely.
6. Repair urgently.
7. Initiate coordinated repair.
8. Cool at normal priority.
9. Route power safely at normal priority.
10. Repair at normal priority.
11. Wait.

The same snapshot, seat ID, and caller-supplied request ID produce the same decision. The room derives bot request IDs from the round ID, seat ID, and logical decision tick. A fresh round starts at tick zero with a fresh round ID and empty request history. The dispatcher revalidates each bot action against live state, handles deduplication, and publishes accepted effects through the usual room synchronization. Bot strategy thresholds apply at decision time. The existing costs, cooldowns, role effects, confirmation windows, and once-per-round limits apply at execution.

## Live reactor telemetry and events

The room snapshot publishes authoritative temperature, energy, integrity, elapsed and duration ticks, and consecutive critical exposure ticks. Round time remaining is the duration minus elapsed ticks while active, and zero after termination. The active incident and expiration tick provide the incident countdown. Coordinated repair and emergency shutdown each expose their pending request, public requesting seat, and inclusive confirmation deadline. The snapshot also carries cooperation completion, shutdown usage, and the final outcome and reason.

The browser switches to the reactor dashboard when the synchronized phase becomes active. The sticky header shows the round clock and mandatory repair progress, including the requester, deadline and distinct-seat reminder while a request is open. The dashboard also shows exact readings, the incident countdown, critical heat exposure, and the crew roster. Resource indicators show Warning outside the deadline stability targets and Critical for temperature at 80 or above, empty energy reserves, or zero integrity. All display values update from room snapshots.

The reactor diagram uses the synchronized temperature for its heat arc and the same resource thresholds as the labeled meters for its condition. The timer and critical condition labels stay at the top while the player scrolls through controls. The diagram and controls honor reduced-motion preferences.

Each crew seat publishes the server's next eligible tick for each action on cooldown. The dashboard compares those ticks with the synchronized round clock and submits typed intents for the current round. It waits for the matching acknowledgement and, on acceptance, the corresponding state patch before unlocking submissions. Cooperative prompts use the synchronized requester and inclusive deadline, with confirmation available to a different seat.

The snapshot retains the 32 newest round events in sequence order. A fresh round resets the feed. Events mark round start and end, incident start and end, entry into and recovery from critical exposure, and the opening, expiration, or completion of cooperative requests. Terminal cleanup clears pending state, with the round-ended event identifying the outcome. Repeated acknowledgements and unchanged telemetry do not add events. The feed carries only public round data. Action acknowledgements, including rejection reasons and client request IDs, stay on the originating connection.

The active dashboard shows incident modifiers beside the synchronized countdown and explains critical resource damage. Its mission feed shows up to ten entries drawn from public events and the local player's acknowledgements. Public entries display the server event tick, while private results display the last synchronized tick at receipt. The feed itself is quiet for assistive technology. The action feedback status announces local results.

Keyboard focus moves to the destination heading when the room screen changes. Pending or unavailable action buttons retain focus and describe their state. The room status announces new incidents, critical heat exposure, cooperative requests from other seats, and the final outcome once per event or round. Countdown and meter updates remain available on demand.

## Example timelines

The following values are measured after each tick and shown as temperature / energy / integrity.

| Scenario | Timeline | Result |
| --- | --- | --- |
| Two human seats | At ticks 5, 15, and every ten ticks through 175, an Engineer routes power and then cools. At tick 60 the Engineer requests coordinated repair. At tick 63 the other seat confirms, and the reactor reaches 47 / 71 / 100. | At tick 180, 47 / 59 / 85 and cooperation complete produces victory. |
| Stable actions from one human | An Engineer follows the same routing and cooling sequence. The other human stays idle. | At tick 180, 47 / 67 / 75 passes all resource thresholds. The incomplete cooperation objective causes defeat. |
| Human Engineer and bot Operator | The Engineer requests coordinated repair at tick 1. The Operator confirms at tick 2. The Engineer routes and then cools every ten ticks from 5 through 175 while the bot makes its normal decisions. | Victory at tick 180. |
| Unattended human crew | The crew sends no actions. Heat damage starts at tick 40. | At tick 50, 100 / 20 / 68 causes a meltdown before the deadline. |

The full multiplayer scenario also uses emergency shutdown at tick 40, followed by an Operator routing power and an Engineer cooling every ten ticks from 41 through 171. The Engineer repairs at tick 42 and opens a coordinated repair at tick 60. The Operator confirms at tick 63 and routes again at tick 177. This route finishes at 62 / 39 / 85. Replacing the confirmation with a standard repair at tick 63 spends the same energy and caps integrity at the same value, but produces a cooperation defeat. Skipping the final power route after completing cooperation finishes at 61 / 19 / 85 and produces an unstable-reactor defeat.
