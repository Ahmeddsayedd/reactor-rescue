# SDM 2026 grading readiness

For the submission candidate, see the [official grading verification on 4388a33](official-grading-verification.md).

Snapshot from December 6, 2026 for [issue #108](https://github.com/Ahmeddsayedd/reactor-rescue/issues/108), with project `main` at `8e236b4623499dcf6c48f7aaf71e4c64d980c5e1`. The unchanged official self-check returned **82/100 automatic points** on a repeat run. H8 has an implemented guardrail that this revision missed. H9 and H10 remain open, and instructor playtesting is pending.

## Official inputs and invocation

The official assignment and evaluator were inspected at revision `161e9f80ee6dfb68afc712c16bf7eaf48ec15494`. The downloaded `evaluate.mjs` SHA-256 was `bbba5e5b73a8bf7e37959eddde32877c445dfcd5b0ec4752fda986335eff8560`. [Assignment specification](https://github.com/ferenc-munde/sdm2026-unique-assignments/blob/161e9f80ee6dfb68afc712c16bf7eaf48ec15494/README.md) · [Evaluator source](https://github.com/ferenc-munde/sdm2026-unique-assignments/blob/161e9f80ee6dfb68afc712c16bf7eaf48ec15494/evaluate.mjs)

From a separate checkout of that revision, use Node.js 18+ and authenticated GitHub CLI on PATH with repository and linked Projects V2 read access. The source documents `gh auth login` and `gh auth refresh -s read:project` when needed. The evaluator requires network access to the GitHub API and the public game. It has zero npm dependencies. Reactor Rescue itself uses Node.js 24.

```sh
node evaluate.mjs --repo Ahmeddsayedd/reactor-rescue --url https://reactor-rescue.onrender.com/ --json
```

Omit `--json` for Markdown. Use `--submissions submissions.json` for a JSON array with `repo` and `url` per submission and optional `name` and instructor-provided `quality`. Single-repository mode also accepts `--quality 0-10`. Leave quality unset for a self-check. Check the report for per-repository errors even when the process exits successfully. An explicit URL avoids the README link heuristic.

The assignment deadline is December 31, 2026. The CLI has no default cutoff. For a deadline-filtered run, provide the official cutoff instant with `--deadline` as an ISO date and time with offset. The cutoff filters issue creation, PR merges, commit committer dates, and CI run creation. Files and settings are still collected live from the default branch. The collector caps issues, pulls and commits at 1,000 each, looks at 30 workflow runs and up to 10 linked projects, and reads up to 15 package manifests.

Submit the repository and public game URLs per the official instructions. GitHub reports this repository as public. A private submission requires instructor read access.

## Harness evidence on main

| Check | Official points | Repository and GitHub evidence |
| --- | ---: | --- |
| H1 | 7/7 | Root `CLAUDE.md` has the layout, commands, workflow, definition of done and testing headings, plus 69 nonblank lines. The checker awards a point at 40. |
| H2 | 2/2 | Root `AGENTS.md` directs agents to `CLAUDE.md`. |
| H3 | 4/4 | Root `package.json` defines `dev`, `test`, and `check`. The latter runs lint, type checking and tests. The evaluator checks script presence. |
| H4 and H4b | 7/7 | `.github/workflows/ci.yml` runs `npm ci`, `npm run check` and `npm run build` on PRs and pushes to `main`. GitHub confirmed successful [CI](https://github.com/Ahmeddsayedd/reactor-rescue/actions/runs/47679424246) and [Security](https://github.com/Ahmeddsayedd/reactor-rescue/actions/runs/47679424423) runs on the sampled SHA. The evaluator scans workflow text and takes the newest completed run on the default branch, which was Security. |
| H5 | 5/5 | GitHub's effective branch rules and ruleset API confirm active [Protect main](https://github.com/Ahmeddsayedd/reactor-rescue/rules/28340904), default branch only, with no bypass actors. It requires PRs, resolved threads and an up-to-date branch with Project validation, Dependency audit, Secret scanning, Commit validation and Human acceptance. It blocks force pushes and deletion. |
| H6 | 3/3 | Two issue forms under `.github/ISSUE_TEMPLATE/` and `.github/pull_request_template.md`. |
| H7 | 5/5 | Three reusable `.claude/skills/<name>/SKILL.md` workflows for starting issues, preparing PRs and implementing game rules. The minimum is two. |
| H8 | 0/4 | `.github/workflows/guardrails.yml` invokes `scripts/check-commits.mjs --github` to enforce PR linkage, branch naming and commit format. Trusted-main `human-acceptance.yml` publishes the Project 1 acceptance decision on the PR head. The evaluator searches workflow text for `commitlint`, `conventional`, `commit-?msg` or `Refs #`, or recognizes specific Git hooks, agent hooks or commitlint config. The controls missed those patterns at the sampled revision. See the [H8 follow-up](#h8-detection-follow-up). |
| H9 | 0/5 | No tracked `evals/<task>/task.md` and checker pairs. |
| H10 | 0/4 | Root `HARNESS.md` is absent. |
| H11 | 4/4 | `.github/workflows/security.yml` runs dependency audit at the high threshold and a full-history Gitleaks scan with redacted output on PRs and main pushes. Both jobs are required and succeeded on the sampled SHA. `CLAUDE.md` documents remediation and escalation. Code scanning is optional in the assignment. |

### H8 detection follow-up

[Issue #185](https://github.com/Ahmeddsayedd/reactor-rescue/issues/185) names the existing step **Validate Conventional Commits and Refs # issue linkage**. The description matches the validator's subject syntax and its requirement for a standalone issue reference matching the branch and linked PR. The job still reports **Commit validation**, and the workflow continues to run the same validator.

The full unchanged evaluator returned **H8 0/4** on public `main` at `7dda7802a9eb110245c761ab5693999e1b005189`. Calling the unchanged evaluator's exported `score` function with the actual base tree and workflow files reproduced **0/4**. With the candidate workflow files it returned **H8 4/4** with the detail `commit check in CI`. The public CLI reads the default branch and offers no PR-ref input. The candidate result verifies detection locally. A public result for the correction requires a run after it lands on `main`.

## Workflow and delivery evidence

Paginated GitHub REST queries for `issues?state=all` and `pulls?state=all` gave **109 issues** (41 + 68 after filtering PR records) and **73 merged PRs** (filtering on `merged_at`). The evaluator found a label and checklist on all 109 issues and closing text in all 73 merged PRs. It checks text patterns rather than verifying the goal, the exact checklist heading, or GitHub's resolved issue linkage on every item. The 100-issue and 60-merge minima are met. Continue all mandatory implementation and evidence work after those thresholds.

Of the 73 merged PRs, 72 matched the branch naming pattern. Of 76 non-merge commits on `main`, 99% matched Conventional Commit syntax and 99% had issue-reference text. Twenty-five had a co-author trailer (33%, W5 received 1/2, with full credit at 50%). The evaluator counts trailer syntax. Preserve genuine attribution as work continues. GitHub and local `git log main --no-merges` using UTC author dates both confirmed five development days, November 29 and 30 and December 3, 5 and 6, above the three-day minimum.

GitHub independently confirmed all 109 issues in [Project 1](https://github.com/users/Ahmeddsayedd/projects/1) and the configured Backlog, Ready to development, In progress, QA, Accepted and Done options. At sampling, 73 items were Done, 35 Backlog and one In progress. The evaluator saw three statuses in use and awarded W6 full credit. Work starts from a labeled issue with a goal and checklist, one issue branch and one PR into `main`. Agents hand off at QA after the four technical checks pass. Only a human accepts and refreshes the merge status. [Branch protection and acceptance procedure](branch-protection.md)

## Remaining agent evaluation evidence

- **H9.** Add three distinct task directories under root `evals/`. Each needs a real agent prompt at `evals/<task>/task.md` and an executable-in-practice sibling `check.mjs`, `check.sh` or `check.py` with its invocation and prerequisites documented. The source also recognizes `check.js` and `check.ts`, while the rubric lists the first three. Scoring counts filename pairs (one pair earns 1, two earn 3, three earn 5). It checks neither mode bits nor the outcome of running the checker.
- Each prompt needs a defined starting revision or fixture and observable acceptance criteria. The checker must exercise the result through its relevant entry point, exit zero for correct work, and exit nonzero with actionable output for missing or incorrect work. Show it rejects an unchanged or deliberately incorrect baseline and accepts a known correct result. Keep the checker trusted and independent of the agent's submitted patch, use isolated workspaces, and record the actual commands and exit codes. A constant success script fails the substantive rubric.

| Task directory | Checker evidence required by the follow-up issue |
| --- | --- |
| `evals/issue-start/` | Verify correct setup for an authorized issue and no prohibited branch or status changes in dirty or unauthorized fixtures. [#111](https://github.com/Ahmeddsayedd/reactor-rescue/issues/111) |
| `evals/prepare-pr/` | Verify issue linkage and actual validation evidence. Reject invalid references, false check claims and unauthorized acceptance in fixtures. [#112](https://github.com/Ahmeddsayedd/reactor-rescue/issues/112) |
| `evals/game-rule/` | Assert accepted and rejected actions through the server-authoritative shared pipeline, unchanged state on rejection, and the bot path. [#113](https://github.com/Ahmeddsayedd/reactor-rescue/issues/113) |

The runner issue specifies isolated fixtures with redacted artifacts and no live status mutations. It records task ID, revision, agent and tool version, attempts, duration and verdict. [#110](https://github.com/Ahmeddsayedd/reactor-rescue/issues/110)

- **H10.** Add root `HARNESS.md`, covering each harness component and the agent mistake it prevents. The evaluator expects at least 40 nonblank lines and two distinct full GitHub PR or Actions run URLs. The instructor needs two genuine catches. For each, record the attempted change, the control and failing job or status on the linked revision, what was blocked, and the correcting patch or outcome. A green run, a deliberately failing fixture, or an unexplained historical failure alone does not establish a real interception.
- Record the agent and baseline revision, per-task pass/fail, checker output and resulting patch or revision for each real trial. For an actual failure, describe the observed cause, link the subsequent harness change, and rerun the same task under comparable conditions to show the outcome. Keep any recurring failure visible. No agent trial or causal before/after improvement was verified in this assessment. The inspected GitHub Actions failure metadata showed zero failed `pull_request` runs and four failed `pull_request_target` acceptance publisher runs, which need corroboration before counting as genuine catches.

## Game and preliminary results

The automatic rubric allocates 50 points to the harness, 30 to development workflow and 20 to game evidence. The repeat run returned **37/50 harness, 29/30 workflow and 16/20 game**, contributing 57.4/70 toward the final grade. The first run returned **79/100** because the game page returned no HTTP status in the evaluator, which uses a 15-second request timeout, while `/health` returned 200. Separate HTTP requests with a longer timeout returned 200 for both paths, and the unchanged repeat evaluator also got 200 for both. Render's documented idle behavior makes a cold start plausible. The evaluator follows redirects and requires a 2xx page and exactly 200 at origin-root `/health`.

The evaluator recognized `@colyseus/sdk`, 39 test filenames and bot source. It awarded only 1/3 for README gameplay guidance because the `How to play` heading and controls guidance were missing, and 2/4 for bots because the README did not explain how to add them. The repo contains server-authoritative room and action logic, invite joins, cooperation, round outcomes, replay and bot behavior. Local Node 24 validation passed with 277 tests and a production build. [Game architecture](game-architecture.md)

The HTTP check establishes reachability, and the historical hosted preview establishes two SDK clients joined and synchronized on its recorded revision. This assessment did not establish the running deployment revision or verify a complete round with two live browsers. Instructor playtesting covers 2–4 human players, invite joining, interdependence, win/loss, replay, reconnect stability and clarity. The sampled architecture describes disconnects as departures rather than reconnect holds. Capture current deployed browser evidence before submission. [Hosted preview evidence](render-hosting.md)

The evaluator reads metadata, files and HTTP status codes. Student tests and eval checkers run independently of it. The instructor supplies the remaining 30 points through game quality (cooperation 3, complete and fun 3, stability 2, clarity and polish 2) and reviews whether the automatic evidence is substantive. Final score is 0.7 × automatic points + 3 × instructor quality out of 10. Grade thresholds are 85, 70, 55 and 40. The repeat report left the final grade pending and gave a provisional range of 3–5.
