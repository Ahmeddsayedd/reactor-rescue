# Reactor Rescue contributor instructions

This file is the authoritative source of repository-specific working instructions for AI coding agents and human contributors. The [contributor guide](CONTRIBUTING.md) summarizes the workflow, and [HARNESS.md](HARNESS.md) records its verification and evaluation evidence.

## Repository layout

- [client/src/main.tsx](client/src/main.tsx) mounts the React app, and [invite-controls.tsx](client/src/invite-controls.tsx) renders the room flow and lobby. Root `index.html` is the browser entry point, and `vite.config.ts` configures the client build and proxies `/health` in development.
- [server/src/index.ts](server/src/index.ts) starts the server and handles SIGINT and SIGTERM. [server/src/http.ts](server/src/http.ts) registers the production room and owns the shared HTTP and Colyseus listener and its shutdown.
- [shared/src/](shared/src/) contains the multiplayer wire contract, room-code helpers, and health route and port defaults. Keep browser-specific code in the client and Node-specific code in the server.
- Root `package.json` and `package-lock.json` define a single npm project. The TypeScript configurations define strict checking and server emit, `eslint.config.js` configures linting, and `.nvmrc` identifies the supported Node major. `dist/` contains generated client, server, and shared output.
- `.github/workflows/ci.yml`, `.github/workflows/security.yml`, and `.github/workflows/guardrails.yml` define project validation, security, and commit checks. `README.md` covers local setup and [branch-protection.md](docs/branch-protection.md) documents the active ruleset and read-only verification.

## Multiplayer development

- **Room lifecycle.** One Node process owns the in-memory `reactor-rescue` rooms. [reactor-rescue-room.ts](server/src/reactor-rescue-room.ts) creates a lobby and assigns each admitted connection distinct public player and seat IDs and a stable join order. The first human is host. Intentional leave ends human control immediately. A recoverable transport drop holds the human seat and role for 30 seconds. Permanent vacancies during an active round pass to bots while connected or held humans remain. A held host cannot act, and the earliest remaining connected human inherits host authority after final departure. A lobby with no connected or held humans expires after a 60-second grace period. Active and ended rooms are disposed after the final human departure. [room-codes.ts](server/src/room-codes.ts) keeps retired codes from being reused until process restart. Invite joins resolve the public code via `GET /room-code?code=...` and then use the SDK's `joinById` for admission.
- **Protocol and authority.** [multiplayer.ts](shared/src/multiplayer.ts) defines room and message names, matchmaking errors, typed intents and acknowledgements, and the protocol version. Create and join require an exact `protocolVersion` before a seat can be reserved. Bump the shared version for incompatible wire changes and deploy both sides together. The server owns the public [room schema](server/src/room-state.ts) and derives the actor and host privileges from the connection's private seat mapping. Clients render synchronized state and submit intents. Matchmaking and lobby actions reject client-supplied identity claims.
- **Lobby actions.** Send typed requests on `action` and correlate `action-acknowledgement` replies using the request ID. Humans use `set-display-name`, `select-role`, and `set-ready` for their own seats. Marking ready requires a specialty, and changing specialty clears readiness. The host uses `set-crew-size` to choose two, three, or four seats, with a default of four. Capacity must cover connected humans, held humans, pending reservations, and configured bots. The host can add or remove a lobby bot. Bots claim unused specialties in table order. The host alone can send `launch-round` once every human seat is connected, assigned a specialty, and ready. Launch allocates a fresh round ID, switches to active at tick zero, and blocks further admissions, including outstanding reservations. Launch fills remaining seats with bots. The authoritative round clock schedules bot actions every two active ticks after evaluating the outcome. The host can return an ended round to the lobby with a replay intent. See [game architecture](docs/game-architecture.md) for rule design.
- **Browser adapter.** Create one adapter per room-flow owner with [createRoomConnection](client/src/room-connection.ts) and subscribe with `useRoomConnection`. Use `create(crewSize)`, `join(roomId)`, or `joinByCode(roomCode)` to connect, `sendAction(request)` to submit intent, and `leave()` to exit. The adapter supplies the protocol version, exposes connection errors and snapshots with `orderedSeatIds`, and uses the targeted `your-seat` message to identify the local seat. The adapter retries recoverable transport drops and resumes the same room and seat after authoritative synchronization. The last subscriber's cleanup releases the room. [invite-link.ts](client/src/invite-link.ts) builds frontend links using the public room code.
- **Active-round dispatch.** The room derives the human source from its connection-to-seat map and the bot source from its scheduler. Both use [dispatchRoundAction](server/src/round-action-dispatcher.ts), which checks the intent shape, phase, round, seat and role, and remembers request outcomes per seat. Accepted intents invoke handlers in [reactor-simulation.ts](server/src/reactor-simulation.ts) against current server state. Rejected actions preserve gameplay state. The room publishes public readings, cooldown eligibility and cooperation state through the schema. Private simulation state and request history stay on the server.
- **Runtime.** [runtime-config.ts](server/src/runtime-config.ts) validates `HOST` and `PORT`, which default to `127.0.0.1` and `3000`. Use a fixed port with Vite or a proxy. Port `0` is supported for direct backend testing. The adapter connects directly to the default backend in Vite development and uses the page origin in production. Set `VITE_COLYSEUS_ENDPOINT` for a different endpoint, including when a custom development port changes the browser's backend address. See [runtime configuration](README.md#server-runtime) and [invite deployment routing](README.md#invite-links).
- **Deployment.** `npm run build` and `npm start` serve the built client and multiplayer backend from one origin. The [Render configuration](render.yaml) disables automatic deployments. The owner operates public deploys and records the deployed revision and playtest results. [Hosting and live verification](docs/render-hosting.md#live-verification).

## Commands

Use Node.js 24 LTS and its bundled npm on Windows or Linux. Select Node 24 before installing or running checks, using `.nvmrc` if your version manager supports it. Verify the active runtime with `node --version`. Run commands from the repository root. If PowerShell blocks `npm.ps1`, use `npm.cmd` with the same arguments. Keep scripts portable and avoid Unix-only shell commands, environment assignment syntax, and machine-specific paths.

| Command | Purpose |
| --- | --- |
| `npm install` | Update dependencies when the issue requires it. Review resulting lockfile changes. |
| `npm ci` | Install exactly from the committed lockfile. CI uses this command. |
| `npm run dev` | Start Vite and the watched Node HTTP server. Open the URL Vite prints. |
| `npm run build` | Type-check, bundle the client, and compile the server and shared modules. |
| `npm start` | Serve the built browser app and Colyseus backend from one Node listener after building. |
| `npm run lint` | Run ESLint. |
| `npm run typecheck` | Run TypeScript checks without emitting files. |
| `npm test` | Run Vitest once. |
| `npm run check` | Run lint, type checking, and tests in order. |
| `npm audit --audit-level=high` | Run the dependency audit with the CI failure threshold. |

## Workflow

Start with a GitHub issue. Check for an existing issue before creating one. Every issue must have a clear title, at least one label, a **Goal** section, and a **Done when** checklist with concrete acceptance criteria. Every issue must belong to GitHub Project 1.

| Status | Who moves it and when |
| --- | --- |
| Backlog | Human-controlled intake. Agents may record the status on explicit human instruction. |
| Ready to development | Human-controlled authorization to start. Agents may record the transition on explicit human instruction. |
| In progress | Agents may move an authorized issue here when they start work. |
| QA | Agents may move completed work here after the definition of done is met. |
| Accepted | Only a human may move an issue from QA to Accepted. The issue must be Accepted before its PR can be merged. |
| Done | The human or authorized project automation assigns this after merge. |

Agents must never set **Accepted** or **Done**, approve a PR, or merge a PR. Passing technical checks provide validation evidence for human review. QA also requires the local validation and review in the definition of done. The ruleset requires the separate Human acceptance commit status for merging. Expect it to be pending or failing until human review. The human reviews the PR, moves the issue to Accepted, and refreshes the acceptance status on the current head before merging. See [activation and freshness](docs/branch-protection.md#human-acceptance-activation).

Start from a clean working tree and synchronize local `main` with `origin/main` using a fast-forward-only update. Branch from `main` using `type/issue-number-short-description`, for example `docs/9-agent-instructions`. Keep changes within the issue scope and review the diff before committing.

Use meaningful incremental Conventional Commits and push completed increments regularly to the feature branch. Every introduced commit must contain `Refs #N` on its own line in the body, using the actual issue number. Preserve authentic AI co-authorship trailers. Open one PR per issue targeting `main`, and include `Closes #N` with the actual issue number. Report actual validation results and monitor the required checks on the latest PR commit.

Use `node scripts/check-commits.mjs origin/main HEAD NUMBER` before pushing, substituting the issue number. CI checks the commits reachable from the PR head and absent from its base. It requires exactly one GitHub closing issue in this repository, an exact `Closes #N` line in the PR body, and the same number in the branch and each commit body. PR description edits rerun the check.

The active **Protect main** ruleset (`28340904`) targets only the default branch, currently `main`. It requires PRs, resolved review threads, and an up-to-date branch with the four technical checks and Human acceptance passing. It blocks force pushes and deletion and has no bypass actors. The standard approval count is zero for individual development. GitHub's extra approval rule for unattributed Copilot PRs is enabled. See the [verified ruleset and inspection commands](docs/branch-protection.md).

- **Project validation** runs `npm ci`, `npm run check`, and `npm run build`.
- **Dependency audit** runs `npm ci` and `npm audit --audit-level=high`.
- **Secret scanning** scans fetched Git history with Gitleaks and redacts findings.
- **Commit validation** checks Conventional Commit subjects and standalone issue references in each PR commit. Confirm it passes before QA. The repository owner manages required checks in branch protection.

### Security

If the dependency audit fails, identify the affected package and dependency path. Fix the vulnerability and revalidate. If a fix is unavailable or a finding needs adjudication, document the finding, impact, available remediation, and reason for escalation in the issue or PR for human review. A justification does not satisfy a failing check.

If secret scanning fails, report only redacted metadata and alert the repository owner. Treat a real credential as exposed and have the owner revoke or rotate it. Remove the credential from the affected content and coordinate any history remediation with the owner through an authorized procedure. Keep security failures visible until remediated or reviewed.

Never silence, bypass, or weaken security checks. Never expose secrets in logs, reports, or messages, commit credentials, push directly to `main`, force push, or change repository administration settings without explicit authorization.

## Definition of done

- Meet the issue's acceptance criteria and review the finished diff against its scope.
- Add appropriate tests and update affected documentation.
- Run `npm run check` and `npm run build`. Report the actual outcomes.
- Leave a clean working tree and push the reviewed changes to the issue branch.
- Confirm **Project validation**, **Dependency audit**, **Secret scanning**, and **Commit validation** passed on the latest PR commit.
- Move the issue to **QA** and hand off the PR, validation evidence, and known limitations for human review. Agent completion ends at QA. Human acceptance is a separate decision.

## Testing

The commit validator tests live in `scripts/check-commits.test.mjs` and run as part of `npm run check`. Multiplayer integration tests use [the harness](server/test/multiplayer-harness.ts). Pass a map of extra room names to classes to `startMultiplayerHarness`, or pass `{}` to exercise the production room alone. The harness binds an ephemeral loopback port through the production server factory. Use `createRoom` and `joinRoom` to connect independent SDK clients over WebSockets. Both helpers supply the current protocol version when options are omitted. Include it explicitly when passing custom options for the production room. Use `waitForRoomState` with a predicate to await the current snapshot or a later patch with a bounded timeout. Always await `close` in a test's `finally` or the suite's teardown. Colyseus shares one matchmaker per worker, so close the current harness before starting another in that worker.

| Focus | Command |
| --- | --- |
| Listener, synchronization, and harness isolation | `npm test -- server/src/http.test.ts server/src/colyseus.test.ts server/src/room-state.test.ts server/src/multiplayer-harness.test.ts` |
| Room lifecycle, matchmaking, codes, and seats | `npm test -- server/src/reactor-rescue-room.test.ts server/src/room-codes.test.ts server/src/room-capacity.test.ts server/src/player-seats.test.ts` |
| Lobby roster, host checks, roles, readiness, and launch | `npm test -- server/src/lobby-roster.test.ts server/src/host-authority.test.ts server/src/role-selection.test.ts server/src/lobby-readiness.test.ts server/src/round-launch.test.ts` |
| Browser adapter, invites, and shared protocol | `npm test -- client/src/room-connection.test.ts client/src/connection-errors.test.ts client/src/invite-link.test.ts shared/src/multiplayer.test.ts` |
| Runtime configuration and shutdown with active clients | `npm test -- server/src/runtime-config.test.ts server/src/runtime.test.ts` |
| Active-round dispatch, simulation, and bot intents | `npm test -- server/src/round-action-dispatcher.test.ts server/src/reactor-simulation.test.ts server/src/bot-decision.test.ts` |
| Production browser assets and server startup | `npm test -- server/src/production.test.ts` |

`npm run check` runs the test suite. CI enables the optional Docker evaluation smoke tests with `EVAL_TEST_IMAGE`. Real model trials are separate. [Evaluation runner and evidence](evals/README.md).

Add regression tests for bug fixes and meaningful automated tests for game rules as they are introduced. For future server-authoritative gameplay, the server must validate actions before applying state changes. Human and bot actions must enter the same validated action pipeline. Cover valid actions and representative rejected actions in tests.
