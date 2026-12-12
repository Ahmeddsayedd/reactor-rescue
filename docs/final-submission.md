# Reactor Rescue submission evidence

[Play Reactor Rescue](https://reactor-rescue.onrender.com/) · [Public repository](https://github.com/Ahmeddsayedd/reactor-rescue) · [Public Project 1](https://github.com/users/Ahmeddsayedd/projects/1)

Two to four crew members choose specialties, stabilize the reactor and coordinate a repair between distinct seats. One human can launch with bots. Bots fill vacant seats, choose role actions and can assist a human repair. React clients send intents over WebSockets. The Colyseus server owns identity, role checks, cooldowns, simulation and scoring, and validates human and bot actions through the same dispatcher. [Instructor quick start](../README.md#instructor-quick-start) · [Action dispatcher](../server/src/round-action-dispatcher.ts) · [Bot planner](../server/src/bot-decision.ts)

## Delivery audit

On December 12, 2026, before the #122 PR, GitHub listed 110 repository issues and 109 merged PRs. All 109 merged PRs had closing issue references. Matching issue URLs against Project 1 covered 110/110. All 109 closed issues had closure reason Completed and status Done. The sole open issue was #122, then In progress. GitHub's default-branch commit API returned nine distinct UTC author dates: November 29–30 and December 3, 5–8, 10–11. This exceeds the required 100 issues, 60 merged issue-closing PRs and three development days. [Issues](https://github.com/Ahmeddsayedd/reactor-rescue/issues) · [Merged PRs](https://github.com/Ahmeddsayedd/reactor-rescue/pulls?q=is%3Apr+is%3Amerged) · [Commits at audit](https://github.com/Ahmeddsayedd/reactor-rescue/commits/dd15ba4)

GitHub reported the repository and Project public. An anonymous request to the repository returned HTTP 200. The public homepage returned 200 and GET /health returned 200 with `{"status":"ok"}`. Render deployment 8485362136 identifies the verified application as `7e89ed0c3e7e4b964cb8feba72db584d6d48a26f`, protocol 11. Through audit revision `dd15ba4`, subsequent changes touched only README and grading or release evidence. Health reports reachability. [Deployment and smoke record](public-release.md)

The release smoke verified assets, independent WSS clients, distinct identities and synchronized role selection. Hosted Chrome journeys recorded a shared 880-point victory, a 239-point defeat after same-room replay, guest recovery and an 874-point mixed-crew win. Chromium, Firefox and WebKit coverage includes narrow viewports, keyboard focus and axe checks. Network tests exercised loopback latency and reconnect. Physical devices, assistive technology and human coordination remain outside those scripted results. Render Free can take about a minute to wake. Rooms live in one process and a restart clears them. [Browser evidence](browser-testing.md) · [Network evidence](network-resilience.md) · [Public release](public-release.md)

## Harness and grading

| Requirement | Implementation |
| --- | --- |
| H1 contributor instructions | [Repository runbook](../CLAUDE.md) |
| H2 agent entry point | [AGENTS.md](../AGENTS.md) |
| H3 local checks | [npm scripts](../package.json) |
| H4 CI and H4b green main | [Validation workflow](../.github/workflows/ci.yml) and [sampled main runs](official-grading-verification.md#harness-checks-on-the-evaluated-revision) |
| H5 protected main | [Live ruleset](https://github.com/Ahmeddsayedd/reactor-rescue/rules/28340904) |
| H6 structured work | [Issue forms](../.github/ISSUE_TEMPLATE/) and [PR template](../.github/pull_request_template.md) |
| H7 reusable agent procedures | [Start issue, implement game rule and prepare PR](../.claude/skills/) |
| H8 guardrails | [Commit checks](../.github/workflows/guardrails.yml) and [human acceptance gate](branch-protection.md) |
| H9 executable evaluations | [Three task fixtures and trusted checkers](../evals/) |
| H10 measured outcomes and corrections | [Baseline](baseline-agent-evaluations.md), [guidance changes](baseline-harness-improvements.md), [follow-up](follow-up-agent-evaluations.md) and [interceptions](harness-interceptions.md) |
| H11 dependency and secret checks | [Security workflow](../.github/workflows/security.yml) |

Baseline trials passed 0/3: issue-start failed its checker, prepare-pr omitted its submission and game-rule timed out. After guidance improvements, game-rule passed, issue-start still failed status sequencing and prepare-pr timed out (1/3). Each task had one scored trial per round. Two genuine catches have traceable fixes: a regression test exposed missing checker output, and a live acceptance publisher run exposed an incorrect job exit status. Only the first was caught before its defect merged. An instructor requiring two pre-merge catches should review this distinction. [Checker failure](https://github.com/Ahmeddsayedd/reactor-rescue/actions/runs/47686412257) · [Publisher failure](https://github.com/Ahmeddsayedd/reactor-rescue/actions/runs/46305959070) · [Corrections and passing runs](harness-interceptions.md)

Issue #121's unmodified official evaluator scored public main `4388a33` **98/100**: harness **50/50**, way of working **29/30**, game **19/20**. This contributes **68.6/70**. The instructor's game quality assessment supplies the remaining 30 points and the final grade is pending. The recorded result predates the README correction and this audit. [Official JSON](official-evaluator-4388a33.json) · [Score details](official-grading-verification.md)

## Human submission checklist

- [ ] Review the evidence and technical checks, move #122 from QA to Accepted, refresh Human acceptance on the exact PR head, then merge once permitted.
- [ ] Confirm GitHub closed #122 as Completed and Project 1 shows Done. Record the merged main SHA.
- [ ] Wake the public game, verify homepage and health, and play a two-person round using the instructor quick start.
- [ ] From a clean checkout of the official assignment repository, record its revision and the public main SHA. With authenticated GitHub CLI project-read access, run the command below. Save the JSON, UTC time and exit status, confirm main stayed at that SHA, and review each category. Preserve a timeout result if a cold start requires a retry. [Official procedure and pinned comparison revision](official-grading-verification.md#provenance-and-execution)

      node evaluate.mjs --repo Ahmeddsayedd/reactor-rescue --url https://reactor-rescue.onrender.com/ --json

- [ ] Replace the Neptun placeholder privately and send the email below by December 31, 2026. Work must be merged by the deadline. [Assignment submission instructions](https://github.com/ferenc-munde/sdm2026-unique-assignments#deadline-and-submission)

## Submission email draft

**To** instructor@munde.group

**Subject** SDM 2026 Individual Assignment — Reactor Rescue — [NEPTUN ID]

Dear Instructor,

Please find my SDM 2026 Harness Engineering assignment, Reactor Rescue, at the links below.

- Repository: https://github.com/Ahmeddsayedd/reactor-rescue
- Playable game: https://reactor-rescue.onrender.com/
- Neptun ID: [NEPTUN ID]

The README includes a quick start for two players and for one player with bots.

Kind regards,

[Your name]
