# Public release verification

**Verdict as of December 11, 2026 UTC: the candidate passed local build and smoke checks. Public release is blocked on deploying and verifying the candidate.** The public origin is [reactor-rescue.onrender.com](https://reactor-rescue.onrender.com/).

| Target | Revision and evidence |
| --- | --- |
| Release candidate | Main at `7e89ed0c3e7e4b964cb8feba72db584d6d48a26f`, multiplayer protocol 11. The #102 PR records evidence and leaves the application and Render configuration unchanged. [Candidate tree](https://github.com/Ahmeddsayedd/reactor-rescue/tree/7e89ed0c3e7e4b964cb8feba72db584d6d48a26f) |
| Public deployment record | GitHub records a successful Render deploy of `b7c15a0d92e0746a670e9cfe81d996349e74a79b` on November 30 at 22:27:04 UTC. Live tests match this protocol-1 preview. The HTTP responses expose no build SHA. Use the Render Deploys page to confirm the exact live SHA. [Deployment](https://api.github.com/repos/Ahmeddsayedd/reactor-rescue/deployments/8180111574) · [Status](https://api.github.com/repos/Ahmeddsayedd/reactor-rescue/deployments/8180111574/statuses) |

## Verification on December 11, 2026

| UTC | Environment and result |
| --- | --- |
| 22:39:34–22:39:51 | Public #99 smoke with the candidate defaults. Homepage, `GET /health` (HTTP 200 and `{"status":"ok"}`), JavaScript and CSS passed. Room creation returned HTTP 409 for protocol 11. Exit 1. |
| 22:40:10–22:40:16 | Public #99 smoke with `--protocol-version 1`. Two independent SDK clients created and joined one room over WSS, obtained distinct identities and synchronized the accepted Engineer selection. Both connections closed using the smoke check's consented fallback after the SDK leave deadline. Exit 0. |
| 22:41:03 | Candidate production smoke on loopback with Node 24.23.0, `HOST=0.0.0.0`, an OS-assigned test port and no client endpoint override. The production build and all smoke stages passed with protocol 11. Exit 0. |
| 22:41:50–22:41:57 | Two independent automated Chrome processes loaded the public site, created and joined one two-seat lobby by invite and saw the same roster over same-origin WSS. The host interface lacked **Add bot** and **Start round**. This covered preview admission. The current gameplay instructions apply to the candidate build. |

Local `npm run check` passed 417 tests in 50 suites, with four optional Docker smoke tests skipped locally. `npm run build` passed. Project 1 showed all #102 dependencies **Done** (#82, #83, #85, #86, #93, #94, #95, #99 and #101) and the related recovery, browser matrix and onboarding issues #105–107 **Done**. [Issue criteria](https://github.com/Ahmeddsayedd/reactor-rescue/issues/102) · [Project 1](https://github.com/users/Ahmeddsayedd/projects/1)

The existing automated browser evidence covers roles and readiness, launch, distinct-seat repair, reload recovery, shared results, same-room replay, meltdown and a human-plus-bot win. The compatibility matrix includes Chromium, Playwright Firefox and Playwright WebKit, with narrow and touch-emulated viewports. Keyboard, focus and axe results cover the tested paths. Assistive technology, physical devices and human coordination still need human checks. Network resilience evidence covers loopback delay and reconnect. PR #217 passed browser validation, dependency audit, secret scanning and commit validation on the onboarding change included in the candidate. [Browser evidence](browser-testing.md) · [Resilience evidence](network-resilience.md) · [Round evidence](round-pressure-playtests.md) · [PR #217 checks](https://github.com/Ahmeddsayedd/reactor-rescue/pull/217/checks)

## Owner release and verification

1. Confirm the linked branch, single instance, Node 24, production build and start commands, and same-origin client in Render. The tracked Blueprint sets `autoDeployTrigger: 'off'`. Confirm the dashboard setting. With that configuration, release requires an owner-operated deploy of the exact reviewed SHA. The validated candidate is already on main, so the owner can release it before the documentation PR merges. Record the deployment ID, full live SHA and UTC time. [Render hosting](render-hosting.md#owner-setup)
2. After Render shows the intended revision live, check the homepage and health over HTTPS. Run `npm run smoke:deployment -- https://reactor-rescue.onrender.com` from the matching checkout without a protocol override. Require exit 0.
3. In two independent off-machine browsers, follow [How to play](../README.md#how-to-play). Verify **Add bot** and roster **Remove** in the lobby, invite join, specialties, readiness and round launch. Request repair from one seat and assist from the other. Reload a tab during the round and verify its original seat, objective and shared telemetry. Compare the result and score, then verify **Play Again** returns both players to the same lobby. In a separate two-seat room, start with one human, verify the automatic bot and complete coordinated repair with it. Record browsers, timestamps and observed results. Keep scripted browser runs and human playtest observations identified in the evidence.
4. Both issue criteria remain open for the final deployment. Capture the intended live SHA with a successful candidate smoke, plus the hosted bot, cooperation, reconnect and replay checks, before declaring the public game ready. A later automatic deploy, if enabled by the owner, requires the same SHA confirmation and checks on the newly deployed revision.

Render Free may sleep after 15 minutes without inbound traffic and take about a minute to wake. The official evaluator uses a 15-second HTTP timeout, so a cold request can fail while a subsequent request succeeds. Allow the service to wake and recheck the public homepage and health before an instructor session. [Render Free behavior](https://render.com/docs/free#spinning-down-on-idle) · [Evaluator observations](grading-readiness.md#game-and-preliminary-results)

If the release fails, record the affected and last-known-good deploy IDs and SHAs, verify which revision is serving, and follow the [deployment recovery runbook](deployment-recovery.md). Owner authorization is required for a redeploy, rollback or restart. Replacing the process clears in-memory rooms, rounds, invites and sessions. Create a fresh room after recovery and rerun the smoke and affected browser flow.
