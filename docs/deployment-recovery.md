# Deployment rollback and recovery

The public [Render service](https://reactor-rescue.onrender.com/) runs the browser build and Colyseus on one Node 24 process. The [Blueprint](../render.yaml) specifies one Free instance, manual deploys, `npm ci --include=dev && npm run build`, `npm start`, `HOST=0.0.0.0`, Render's injected `PORT`, and `/health`. Keep the client on the same origin with `VITE_COLYSEUS_ENDPOINT` unset. The owner must explicitly authorize each production rollback, redeploy, or restart before it is triggered. Authorization to work on an issue or accept a PR is separate. Follow [protected main and human acceptance](branch-protection.md) for all changes to Git.

## Identify the live and recovery revisions

1. In the Render Dashboard, open **reactor-rescue → Deploys**. Record the full SHA and deploy ID or link marked live, and the candidate or failed deploy's SHA, state, and UTC timestamps. Confirm the plan, linked repo and branch, configuration, and auto-deploy status in the Dashboard. Compare the live record with the [hosting evidence](render-hosting.md#observed-public-run) or your release log. Health and smoke output cannot identify the live SHA. [Render deploy history](https://render.com/blog/deploys-page)
2. Select the most recent prior successful deploy with recorded passing health, admission and synchronization smoke, and any relevant manual gameplay checks. Record its full SHA, deploy link, protocol version, and verification evidence. A Render success alone covers readiness. The public protocol-1 result in the hosting guide is historical evidence. Confirm that it is still suitable, including security fixes and compatibility with current settings, before selecting it.
3. Before releasing a new revision, run `npm run build` and `npm start`, then `npm run smoke:deployment -- http://127.0.0.1:3000` from a second terminal with the default local settings. An authorized preview is also suitable. Run the [same smoke command](render-hosting.md#deployment-smoke-command) against the current public revision before cutover to establish a baseline. Use the checkout matching the target protocol, or the documented `--protocol-version N` option for an earlier revision with a compatible lobby contract. Save the SHA, origin, UTC time, exit code, and results.

## Decide whether to recover

| Signal | Diagnose and act |
| --- | --- |
| Failed build | Open the failed deploy's build log and locate the first failing command. Check Node 24, the lockfile and dev dependencies, package download failures, pipeline quota, and typecheck or bundle errors. Reproduce with `npm ci --include=dev` and `npm run build`. Confirm the previous deploy is still live and smoke it. If it passes, keep serving it and fix the candidate through a PR. |
| Startup failure | Inspect runtime logs for the startup error and listening line. Check that the build contains the compiled server and browser assets, the start command runs that build, and the listener binds `0.0.0.0` on Render's injected port. If the candidate never became live and the previous deploy passes smoke, leave it in service. |
| Health failure or apparent outage | Compare Deploys state and runtime logs with `GET /health` (expect HTTP 200 and `{"status":"ok"}`). A Free instance can sleep after 15 idle minutes and normally wakes in about a minute. Allow the smoke command's bounded warm-up retries. A loading page or transient gateway response during wake-up alone does not justify rollback. Investigate persistent failures after warm-up, repeated process exits, provider incidents, suspension and quota. If the new live revision is responsible for a persistent health failure, request rollback. |
| Multiplayer smoke failure | Find the first failing stage. Check the homepage and assets, HTTPS room-code lookup, and same-origin WSS upgrades (101 in the browser inspector). Check stale browser assets, client endpoint overrides, network restrictions, and the deployed protocol. HTTP 409 can indicate a smoke checkout or browser using the wrong protocol. A reproducible create, join or synchronization failure with the matched protocol after warm-up warrants rollback if release-related. |
| Significant application regression | Reproduce on the confirmed live SHA using fresh browser sessions and compare with known-good evidence. Blocked launch, incorrect authoritative state, or an access-control regression warrants rollback even when health and lobby smoke pass. Retest the affected flow after recovery. Keep any incident evidence free of tokens and session identifiers. |

Render gates the new instance on health and keeps the previous deployment if the replacement fails to come up. Verify which revision is actually live before requesting another deploy. Escalate provider outages or quota exhaustion to the owner. Rebuilding the same code cannot resolve those conditions. [Health checks](https://render.com/docs/health-checks) · [Troubleshooting deploys](https://render.com/docs/troubleshooting-deploys) · [Free services](https://render.com/docs/free)

## Recover with owner authorization

1. Record the incident, current SHA, chosen recovery SHA, reason and expected room loss. Notify players and get explicit owner authorization for the production action and target. Schedule the change outside playtests when possible.
2. If the known-good deploy is eligible, choose **Rollback** beside that successful deploy and confirm its SHA before submitting. Render reuses the saved artifact and some target settings, including the start command and health path. Some settings use current values. Check the confirmation and compatibility before proceeding. Free web services can roll back to the two most recent previous deploys, subject to artifact availability. Dashboard rollback disables automatic deploys. The Blueprint already specifies off. If the live setting differs, stop for separate owner authorization for that change. [Render rollbacks](https://render.com/docs/rollbacks) · [Free services](https://render.com/docs/free)
3. If the artifact is unavailable, choose **Manual Deploy → Deploy a specific commit** and enter the verified full SHA from the linked repository. This rebuilds using current configuration and available build quota. Verify the commit and settings first. This Dashboard action also turns off automatic deploys, so apply the same authorization check. If the commit cannot be built or deployed directly, prepare a forward fix or revert on a feature branch, pass required checks and human acceptance, and have the owner deploy the reviewed merge SHA with explicit authorization. Never rewrite main or use **Deploy latest commit** as a substitute for selecting the verified SHA. [Render manual deploys](https://render.com/docs/deploys#manual-deploys)
4. For an instance fault on an otherwise verified revision, the owner can explicitly authorize **Manual Deploy → Restart service**. It replaces the running process using its current commit and deployed configuration, so it can clear a process fault. Use a rollback or specific-commit deploy for a confirmed code regression. If a rollback or rebuild fails, preserve its logs and verify the actual live state before proposing another action. [Render restarts](https://render.com/docs/deploys#restarting-a-service)
5. Confirm the recovery deployment is live at the intended SHA and check the listening line. Run the same production smoke command with a matching protocol. Require exit zero, then retry the affected browser/gameplay flow and share a fresh invite. Record the actual recovered SHA and deploy link, health and smoke results, player impact, remaining issues, and follow-up PR. If smoke or the affected flow still fails, keep the incident open.

```sh
npm run smoke:deployment -- https://reactor-rescue.onrender.com
```

## Room loss and shutdown

Each process owns its in-memory rooms, round state, seats, invite mappings and reconnection credentials. A process replacement, including restart, successful rollback or idle spin-down, ends existing rooms and active rounds. The replacement cannot resume old sessions, including reconnects attempted within the normal 30-second hold. Old invitations no longer identify the original room. Players should reload the application, create a new room and share its new invite. The [network resilience results](network-resilience.md#recovery-cooperation-and-replay) cover a transport interruption while the same process and round remain alive.

Render sends SIGTERM during replacement and defaults to a 30-second shutdown delay. [The server entry point](../server/src/index.ts) handles SIGTERM and SIGINT through [the shared stop path](../server/src/http.ts), which stops admissions and closes sockets, rooms, timers and the listener. A new process starts with empty room state. Render can switch healthy HTTP traffic while existing sockets and rooms are still lost during replacement. [Render shutdown behavior](https://render.com/docs/deploys#graceful-shutdown)

## Local rehearsal on December 11, 2026

The rehearsal ran on Windows with Node 24.23.0. It built the known-good revision `ce8d64d3be154a39f15dc27303d873a46f11c37c` from an isolated Git archive with the locked dependencies and built candidate `d016b97f3a5fea8900ee3e61b0e2f791cfcd70ec` separately. The candidate adds network resilience coverage. Both revisions use protocol 11 and generated the same browser assets.

| Step run on one loopback port | Observed result |
| --- | --- |
| Start the known-good compiled entry point with `--serve-client` and run the #99 smoke command against loopback. | At 21:02:58 UTC, health, homepage, JS/CSS, WebSocket create and join, code lookup, synchronized action and client cleanup passed. Exit 0. |
| Stop it, start the candidate and join with two SDK clients. Select roles, ready both clients and launch. Stop the candidate with the clients connected. | Both clients observed the same active round and received `SERVER_SHUTDOWN`. The process logged clean shutdown, exited 0 and stopped answering health. |
| Launch the candidate with deliberately invalid `PORT`. | Logged `Server startup failed: Invalid PORT` and exited 1 before listening. The configuration fault was injected for the rehearsal. |
| Start the known-good build again on the same origin with valid configuration. Look up the old invite and attempt to resume with the previous guest credential. Run the same smoke again. | Old invite lookup returned HTTP 404 and reconnect was rejected. At 21:03:04 UTC the full smoke passed with exit 0. The restored process subsequently shut down cleanly. |

The rehearsal invoked the compiled command behind `npm start` and the script behind `npm run smoke:deployment`. It delivered the Node SIGTERM event over Windows IPC as in the [runtime entry-point tests](../server/src/runtime.test.ts). Those tests and the [production suite](../server/src/production.test.ts) cover signal-handler execution, shutdown with clients and timers, listener closure, and production assets and admissions. The local run exercised a clean replacement and exact-revision rebuild. Its scope was loopback HTTP/WS and the Node signal handler. Render artifact retrieval, Linux signal delivery, hosted cutover, TLS/WSS, and quota behavior had no live rehearsal.

## Release checklist

- [ ] Record the live deploy, candidate SHA, known-good SHA, protocol versions and verification evidence.
- [ ] Smoke the candidate and the current release. Confirm the recovery target and available mechanism.
- [ ] If recovery is needed, capture the failing stage and confirm the live SHA after allowing Free wake-up.
- [ ] Notify players of room loss and obtain explicit owner authorization for the selected action and SHA.
- [ ] Confirm the restored deploy is live. Smoke health, assets and multiplayer, retest the affected flow, and share fresh invites.
- [ ] Record the outcome and track the fix through protected main and human acceptance.
