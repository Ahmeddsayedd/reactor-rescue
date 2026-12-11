# Official grading verification

The instructor's self-check returned **98/100 automatic points** for [main at 4388a33](https://github.com/Ahmeddsayedd/reactor-rescue/tree/4388a3349b1948d145885bf9852a69042435b56a) and the [public game](https://reactor-rescue.onrender.com/). This contributes **68.6/70** toward the final grade. The report left instructor quality and final grade unset and returned a provisional grade range of 3–5. See the [complete evaluator JSON](official-evaluator-4388a33.json).

| Area | December 6 baseline | December 11 result | Change |
| --- | ---: | ---: | ---: |
| Harness | 37/50 | 50/50 | +13 |
| Way of working | 29/30 | 29/30 | 0 |
| Game | 16/20 | 19/20 | +3 |
| Total | 82/100 | 98/100 | +16 |
| Weighted automatic contribution | 57.4/70 | 68.6/70 | +11.2 |

With the verified 98/100, reaching the grade-5 threshold of 85 requires instructor game quality of at least `(85 − 68.6) / 3 = 5.4666…` out of 10 (5.47 at two decimal places, or 6 if only whole points are awarded). Instructor playtesting covers cooperation, the complete game loop, stability, and clarity and polish. The instructor can also review the substance of the automatic evidence. [Historical 82/100 result](grading-readiness.md) · [Assignment grading](https://github.com/ferenc-munde/sdm2026-unique-assignments/blob/161e9f80ee6dfb68afc712c16bf7eaf48ec15494/README.md#grading)

## Provenance and execution

The official repository's default branch resolved to `161e9f80ee6dfb68afc712c16bf7eaf48ec15494`, the same evaluator and rubric revision as the baseline. The checkout was clean. SHA-256 for the LF source matched the previous download, `bbba5e5b73a8bf7e37959eddde32877c445dfcd5b0ec4752fda986335eff8560`. The unmodified Windows CRLF checkout hashed to `d72d11c60da34563b657607ec79ec8490d18c7b8be10455b72bc58680e3ed68f`. The documented CLI requires Node 18+ and authenticated `gh` with project read access. This run used Node 26.13.1. [Assignment and self-check instructions](https://github.com/ferenc-munde/sdm2026-unique-assignments/blob/161e9f80ee6dfb68afc712c16bf7eaf48ec15494/README.md#self-check) · [Official evaluator source](https://github.com/ferenc-munde/sdm2026-unique-assignments/blob/161e9f80ee6dfb68afc712c16bf7eaf48ec15494/evaluate.mjs)

```sh
git clone https://github.com/ferenc-munde/sdm2026-unique-assignments.git
cd sdm2026-unique-assignments
git checkout --detach 161e9f80ee6dfb68afc712c16bf7eaf48ec15494
node evaluate.mjs --repo Ahmeddsayedd/reactor-rescue --url https://reactor-rescue.onrender.com/ --json
```

| Attempt | UTC | Result |
| --- | --- | --- |
| Public HTTP preflight 1 | December 11, 2026 23:33:09 | Homepage 200 and `/health` 200 with `{"status":"ok"}`. Each request had a 25-second cap, with up to three probe pairs available for a cold start. |
| Official CLI 1 | December 11, 2026 23:33:10–23:33:27 | Exit 0, normal progress message on stderr, no repository error in JSON. Evaluator independently received 200 on both routes. |

The remote default branch resolved to `4388a3349b1948d145885bf9852a69042435b56a` immediately before and after the run. The CLI read live GitHub metadata without a deadline filter or instructor quality input. No retry was needed. If a repeat encounters Render's idle wake-up, wait for both preflight routes to respond and preserve each official attempt, including any timed-out result. The evaluator's HTTP requests cap at 15 seconds. The release record maps the deployed application to `7e89ed0c3e7e4b964cb8feba72db584d6d48a26f` (Render deployment `8485362136`, protocol 11). The evaluated GitHub revision differs only in README and release documentation. HTTP health alone cannot identify the serving SHA. The existing hosted win, loss, same-room replay, reconnect and bot browser results, plus browser compatibility, accessibility and network evidence, were reused. [Release verification](public-release.md) · [Browser testing](browser-testing.md) · [Network resilience](network-resilience.md)

## Harness checks on the evaluated revision

| Check | Points | Verified evidence |
| --- | ---: | --- |
| H1 | 7/7 | Root [CLAUDE.md](../CLAUDE.md) has all five required sections and concrete commands and paths. |
| H2 | 2/2 | Root [AGENTS.md](../AGENTS.md) points to the authoritative runbook. |
| H3 | 4/4 | [Scripts](../package.json) define dev, test and check. Check runs lint, types and tests. |
| H4 | 4/4 | [CI](../.github/workflows/ci.yml) runs check and build on PRs and pushes to main. |
| H4b | 3/3 | The latest completed run sampled by the evaluator was [Security](https://github.com/Ahmeddsayedd/reactor-rescue/actions/runs/48898306240). [Project validation on the same SHA](https://github.com/Ahmeddsayedd/reactor-rescue/actions/runs/48898306210) was still running during the initial audit. |
| H5 | 5/5 | [Protect main](https://github.com/Ahmeddsayedd/reactor-rescue/rules/28340904) requires PRs, up-to-date status checks including both security jobs and Human acceptance, and blocks force pushes and deletion. |
| H6 | 3/3 | Two [issue forms](../.github/ISSUE_TEMPLATE/) and a [PR template](../.github/pull_request_template.md). |
| H7 | 5/5 | Three reusable [skills](../.claude/skills/) for starting issues, preparing PRs and implementing rules. |
| H8 | 4/4 | [Guardrail CI](../.github/workflows/guardrails.yml) names the Conventional Commits and issue-reference check and executes the existing validator. The unchanged evaluator now detects “commit check in CI” on public main, up from 0/4. The trusted Human acceptance publisher provides a separate merge gate. [H8 correction #185](https://github.com/Ahmeddsayedd/reactor-rescue/issues/185) |
| H9 | 5/5 | Three tracked prompts and executable checkers. [Issue start](../evals/issue-start/README.md) exercises clean, dirty and unauthorized workflows. [Prepare PR](../evals/prepare-pr/README.md) checks actual validation results, linkage and QA. [Game rule](../evals/game-rule/README.md) tests repair costs, cooldowns, bounds, rejection and the bot path. The runner listed all three. Existing scored trials show that checkers can reject candidate work. |
| H10 | 4/4 | [HARNESS.md](../HARNESS.md#h10--measured-trials-and-genuine-catches) describes what each control prevents, actual baseline and follow-up verdicts, and guidance improvements. The scored trials went from 0/3 to 1/3 under limited local-model conditions. [PR #189's failing CI](https://github.com/Ahmeddsayedd/reactor-rescue/actions/runs/47686412257) blocked an output-handling defect before merge and [passed after the fix](https://github.com/Ahmeddsayedd/reactor-rescue/actions/runs/47686789146). A [real live publisher failure](https://github.com/Ahmeddsayedd/reactor-rescue/actions/runs/46305959070) led to [PR #126](https://github.com/Ahmeddsayedd/reactor-rescue/pull/126) and a [successful live verification](https://github.com/Ahmeddsayedd/reactor-rescue/actions/runs/46308935304). The latter defect was already on main. If an instructor requires two pre-merge blocks, only one has been verified. |
| H11 | 4/4 | Required [Security workflow](../.github/workflows/security.yml) runs dependency audit and redacted Gitleaks on PRs. [CLAUDE.md](../CLAUDE.md#security) specifies response to failures. |

## Workflow checks and game checks

| Check | Points | Verified evidence |
| --- | ---: | --- |
| W1 | 6/6 | 110 actual issues, excluding pull request records. All 110 have a label, goal, Done when heading and checklist. Minimum 100. |
| W2 | 5/5 | 108 merged PRs into main. Each has one standalone `Closes #N` matching GitHub's resolved issue reference. Minimum 60. |
| W3 | 3/3 | 106/108 branches matched the evaluator's type allowlist. [#146](https://github.com/Ahmeddsayedd/reactor-rescue/pull/146) and [#218](https://github.com/Ahmeddsayedd/reactor-rescue/pull/218) use `ops/`, outside the allowlist. The numeric issue field matched the closing reference in the GitHub sample. |
| W4 | 5/5 | 116/117 non-merge commits on main follow Conventional Commit syntax and include a standalone issue reference. The initial commit `0890780` is the exception. |
| W5 | 1/2 | 25/117 (21.37%) have an existing Codex co-author trailer. Full credit requires 50%. The tool checks trailer syntax, and Git history verifies recorded attribution. Individual authorship cannot be independently established from trailers alone. Preserve authentic attribution on future work. |
| W6 | 6/6 | GitHub confirmed all 110 issues on [Project 1](https://github.com/users/Ahmeddsayedd/projects/1), all six required options, three in use, and the human QA gate documented in CLAUDE.md. |
| W7 | 3/3 | Nine UTC author dates: Nov 29–30 and Dec 3, 5–8, 10–11. Minimum three. |
| G1 | 7/7 | Public game and health both answered HTTP 200 in the evaluator. |
| G2 | 2/3 | The sampled README had the How to play heading and explicit controls. Its seat and crew terminology omitted the evaluator's exact `player` or `players` term. The #121 README correction explicitly describes the number of human players, browser sessions and bot-filled seats. A local call to the unchanged exported scorer with the corrected README returned **G2 3/3**. The official live result remains 98/100 until another public run. |
| G3 | 3/3 | Evaluator found `@colyseus/sdk`. |
| G4 | 3/3 | Evaluator found 53 test files. The [harness](../HARNESS.md) and [release report](public-release.md) identify actual gameplay tests and observed results. |
| G5 | 4/4 | README covers adding, removing and auto-filling bots, and the [planner](../server/src/bot-decision.ts) sends intents through the shared authoritative action path. |

## Remaining work

At evaluation, Project 1 contained 108 Done issues, #121 In progress, and [#122](https://github.com/Ahmeddsayedd/reactor-rescue/issues/122) Backlog. All #121 dependencies (#102, #107, #108, #119 and #120) were Done. Issue #122 owns the final handoff reconciliation. After human acceptance and merge of #121, rerun the public self-check against the new default-branch SHA to confirm the README correction in the live result. The remaining automatic deduction for co-author coverage reflects the existing history. Resolve any stricter interpretation of the second H10 catch with the instructor and preserve genuine evidence from ordinary work.

The user still owns human acceptance, the acceptance status refresh on the current PR head, merge, and submission. A human two-player playtest before submission can reuse the documented quick start. No application deployment change is needed for this documentation correction. Instructor playtesting and the awarded grade remain pending.
