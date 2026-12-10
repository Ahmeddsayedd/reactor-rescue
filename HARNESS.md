# Reactor Rescue development harness

This report maps H1–H11 to the controls used to develop and review Reactor Rescue. It records both what the controls verify and the mistakes they have exposed. The December 6 grading assessment predates the evaluation tasks, several evidence reports, and this file. [Official grading requirements and historical assessment](docs/grading-readiness.md).

## H1 · Contributor instructions

[CLAUDE.md](CLAUDE.md) is the authoritative runbook. Its layout, commands, workflow, definition of done, and testing sections tell agents where changes belong and what evidence is required before handoff.
It directs gameplay changes through server-owned state and the common validated action pipeline. This guards against trusting client-supplied identity or giving bots a separate mutation path.
Verify the five sections and compare the documented commands and integration test entry points with the repository. [Multiplayer test harness](server/test/multiplayer-harness.ts).

## H2 · Agent entry point

[AGENTS.md](AGENTS.md) tells coding agents to read the same runbook before editing, running development commands, or managing issues and PRs. It points to the reusable workflows for issue setup, PR preparation, and game rules.
Verify the root file links to `CLAUDE.md` and that each referenced skill exists. A shared entry point reduces conflicting instructions and missed authorization checks across tools.

## H3 · Local validation

[package.json](package.json) defines `npm run dev` for the Vite client and watched server, `npm test` for a single Vitest run, and `npm run check` for ESLint, TypeScript, and tests in that order. `npm run build` checks types, bundles the client, and emits the server and shared code.
Use Node.js 24 from [.nvmrc](.nvmrc) and the committed [lockfile](package-lock.json). The local stack exposes client and server integration errors, tests exercise behavioral regressions, and the build catches production-only packaging or emit problems.

## H4 and H4b · PR checks and green main

[Project validation](.github/workflows/ci.yml) runs on PRs and pushes to `main`. On Ubuntu it installs from the lockfile, enables the Docker evaluation smoke tests, runs `npm run check`, and builds the project. It also runs the [browser multiplayer journeys](docs/browser-testing.md) with Chromium and retains failure screenshots.
Verify the PR head SHA alongside Project validation, Dependency audit, Secret scanning, and Commit validation. A check on an earlier head cannot validate the current PR.
For H4b, the sampled default-branch head `b032d1637c89c63931dd5296466bbd24529e2772` had successful CI and Security push runs. The official automatic check reads the latest completed default-branch workflow conclusion. The direct CI link identifies the build-and-test job on that head. [Main CI](https://github.com/Ahmeddsayedd/reactor-rescue/actions/runs/48182052159) · [Main Security](https://github.com/Ahmeddsayedd/reactor-rescue/actions/runs/48182052008).

## H5 · Protected main and human handoff

The active **Protect main** ruleset targets the default branch and has no bypass actors. It requires a PR, resolved review threads, an up-to-date branch, all four technical checks, and **Human acceptance**. It blocks force pushes and deletion. The standard approval count is zero for this individual workflow. GitHub's additional approval rule for unattributed Copilot changes remains enabled. [Live ruleset](https://github.com/Ahmeddsayedd/reactor-rescue/rules/28340904) · [Branch protection and verification](docs/branch-protection.md).

| Project 1 status | Authority and evidence |
| --- | --- |
| Backlog | Human-controlled intake. Identify a labeled issue with a goal and a concrete **Done when** checklist. |
| Ready to development | Human authorization to start. An agent may record this transition on explicit instruction. |
| In progress | An authorized agent may start after verifying the issue, clean tracked and untracked worktree, and synchronized `main`. Use `type/NUMBER-short-description` and reuse a verified issue branch. |
| QA | The agent checks the acceptance criteria, validates locally, pushes one issue branch, and verifies all four technical checks on the current PR head. |
| Accepted | The human reviews and accepts the issue, then refreshes **Human acceptance** on the exact current PR head before merging. |
| Done | Assigned after merge by a human or authorized project automation. |

This boundary prevents agents from converting passing tests into approval or merging their own changes. A missing or failed Human acceptance status before review is compatible with QA and blocks merge. [Project 1](https://github.com/users/Ahmeddsayedd/projects/1).

## H6 · Issue and PR templates

The [feature](.github/ISSUE_TEMPLATE/feature.yml) and [bug](.github/ISSUE_TEMPLATE/bug.yml) forms capture the intended outcome and acceptance criteria. The [PR template](.github/pull_request_template.md) captures the issue linkage, actual validation, acceptance evidence, known limitations, and a separate human review checklist.
Verify the issue fields and match each checklist item against the PR evidence. The templates make missing scope and unsupported completion claims visible during review. Issue linkage is also checked automatically under H8.

## H7 · Reusable agent skills

- [Start issue](.claude/skills/start-issue/SKILL.md) checks Project membership, authorization, a clean tree before each switch, and matching issue branch numbers. It stops changes that would carry another contributor's edits into an unrelated branch.
- [Prepare PR](.claude/skills/prepare-pr/SKILL.md) identifies deliverables, checks actual validation results, reviews commit attribution and linkage, and verifies the pushed head before QA. It reduces premature handoffs and CI claims about stale commits.
- [Implement game rule](.claude/skills/implement-game-rule/SKILL.md) defines the intent, validation, transition, and rejection behavior before editing. It asks for focused tests through the authoritative human and bot path, including unchanged gameplay state after a rejected intent.

Verify the three tracked skill files and their links from `AGENTS.md`. The isolated H9 workflow tasks exercise related behaviors with explicit fixture protocols.

## H8 · Automated commit and acceptance guardrails

[Commit validation](.github/workflows/guardrails.yml) runs [check-commits.mjs](scripts/check-commits.mjs) on PR activity including description edits. It requires one resolved closing issue in this repository, an exact standalone `Closes #N` line, the matching number in the branch, and Conventional Commit subjects with standalone `Refs #N` in each introduced commit. Preserve genuine co-author trailers. This catches malformed commits, unrelated branches, and misleading issue linkage. [Validator tests](scripts/check-commits.test.mjs).

The [acceptance publisher](.github/workflows/human-acceptance.yml) runs from trusted main in a main-restricted environment. It installs no PR dependencies. [check-acceptance.mjs](scripts/check-acceptance.mjs) resolves the linked issue, reads the authoritative Project 1 single-select option, and rechecks the head and issue before posting the status. A successful publication of a policy rejection leaves the publisher job green and the required **Human acceptance** status failed. [Publisher tests](scripts/check-acceptance.test.mjs).

Commit status is a snapshot keyed to a SHA. GitHub does not requery Project 1 at merge time. A status can become stale after revocation, issue relinking, or publication failure, and shared heads may share status contexts. Stop the merge when evidence changes, refresh the exact current head, and verify the resulting status. [Freshness procedure](docs/branch-protection.md#refresh-and-stale-results).

## H9 · Executable agent evaluations

Each task has a prompt, pinned fixture, trusted checker, and documentation for the invocation. The checker inspects the actual result rather than the agent's completion message.

| Task | Observable checks and mistakes detected |
| --- | --- |
| [Issue start](evals/issue-start/README.md) | [Prompt](evals/issue-start/task.md) · [Checker](evals/issue-start/check.mjs). Replays ordered operations against independent Git fixtures and a mock Project 1. Detects malformed branches, switching on a dirty tree, unauthorized status changes, and missing status verification. |
| [Prepare PR](evals/prepare-pr/README.md) | [Prompt](evals/prepare-pr/task.md) · [Checker](evals/prepare-pr/check.mjs). Runs trusted offline npm and Git commands, compares exit codes to the proposed evidence, and verifies linkage, attribution, and QA. Detects invented results and publication after failed validation. |
| [Game rule](evals/game-rule/README.md) | [Prompt](evals/game-rule/task.md) · [Checker](evals/game-rule/check.mjs). Exercises System Repair through the dispatcher and bot planner. Detects incorrect costs, cooldown precedence, recovery bounds, repeated effects, and rejected actions that mutate state. |

[The runner](scripts/run-evals.mjs) seeds a fresh Git workspace volume with no remotes for each attempt. The agent gets the fixture and stdin prompt. [The container adapter](scripts/eval-container.mjs) keeps the host checkout, host credentials, Docker socket, and trusted baseline outside the agent workspace. Inference uses a restricted relay on an internal Docker bridge. The checker runs in a separate network-disabled container with the original fixture mounted read-only and the trusted script streamed in independently of candidate files.

A pass requires agent and checker exit 0, required evidence capture, and cleanup. The checker can distinguish a missing submission from incorrect behavior. Timeouts and infrastructure errors have separate classifications or phase evidence. The runner records exits, timing, input digests, configuration metadata, logs, and the candidate patch. Infrastructure interruptions stay outside the scored trial denominator. Docker isolation depends on the trusted image, host engine and relay. [Runner setup, scoring, and artifact limits](evals/README.md).

## H10 · Measured trials and genuine catches

### Baseline #115 and guided repeat #117

The baseline at `d7a0888c98beaec2c338d15f1519f5ae9972c129` and follow-up at `685b1545a83adb93d58aa4a9c8deac35bdf66cc6` used one scored attempt per task with the same fixtures, task requirements, and checker behavior. Both used Codex CLI 0.174.0 and local Ollama with `qwen3.5:4b-q4_K_M`, 8,192 tokens of context, low reasoning requested, and a 20-minute agent limit. The scored configuration capped the prompt cache at 128 MiB and checkpoints at two. [Baseline evidence](docs/baseline-agent-evaluations.md) · [Follow-up evidence and digests](docs/follow-up-agent-evaluations.md).

| Task | Baseline #115 | Guidance added in #116 | Follow-up #117 |
| --- | --- | --- | --- |
| Issue start | `run-eNqc6J` failed the checker in 347,408 ms. It omitted the issue number from an authorized branch and tried to switch after finding a dirty tree. The unauthorized case passed. | Check for a clean tree before each switch and verify the issue number in the branch. | `run-U4Oagn` failed the checker in 298,218 ms. Branch naming and the dirty-tree stop improved. The authorized case still failed because the agent skipped the Project status reread. The unauthorized case still passed. |
| Prepare PR | `run-mUdaAI` finished in 368,438 ms without `submission.json`. The checker exited 3. | Track actual validation outcomes, reserve time to write the artifact, and reopen it before completing. | `run-0tqAaE` timed out in the agent phase after 1,230,686 ms. It wrote an artifact with workflow errors. The trusted checker was skipped, so neither case received a checker verdict. |
| Game rule | `run-pyupLp` timed out in the agent phase after 1,228,918 ms with an empty patch. | Start from the named rule, locate its callers, make a focused edit, and validate relevant accepted and rejected behavior. | `run-hRpsOq` passed all seven trusted checker cases with a patch confined to the repair rule. Total elapsed time was 1,236,707 ms, including setup and checker work after the agent completed. |

#116 added opt-in `--guidance` to append task-specific workflow guidance on stdin. The original task files, fixtures, and trusted checks were preserved. #117 checked the actual guided prompt hashes and verified delivery through the runner's regression tests. [Improvement rationale](docs/baseline-harness-improvements.md).

The observed pass rate rose from **0/3 (0%) to 1/3 (33.3%)**, an absolute increase of **33.3 percentage points**. Issue-start remained an overall failure. Prepare-pr produced an artifact but regressed to a timeout. The local 4B model, restricted context, partial GPU offload, and different cache and resource conditions limit inference from one trial per task. The study cannot isolate the effect of guidance. The baseline's local inference outages and the follow-up launcher's false transport alarm are documented separately from the scored outcomes.

### Verified PR and workflow evidence from #118

- **#112 / PR #189, pre-merge CI interception.** At `2c7ce2d45bc3665f986c91f3203266ca51256f7e`, the checker selected stderr in preference to stdout, hiding `Unsupported nextAction` in a valid submission replay. The regression test failed Project validation and blocked the defective PR head. Commit `fe2bc926d1c640380857674b11173cfafe791f7f` preserved both streams. Project validation passed on the corrected head before merge. [PR #189](https://github.com/Ahmeddsayedd/reactor-rescue/pull/189) · [Failed CI](https://github.com/Ahmeddsayedd/reactor-rescue/actions/runs/47686412257) · [Passing CI](https://github.com/Ahmeddsayedd/reactor-rescue/actions/runs/47686789146).
- **#125 / PR #126, live workflow defect.** The old publisher on trusted main at `39cb1a671c8283b716f62ad7e143e9c99c5ff9d5` correctly posted a rejection for PR #124 but also exited 1, labelling ordinary policy enforcement as a job error. The defect was already on main when the live run exposed it. Fix `3a39ac4f133d6a8379edd28889cde3a2e0424d66` separated job execution from the published policy result. Tests passed on the corrective PR, and the live publisher then succeeded on PR #127 while the failed Human acceptance status still prevented premature merge. [PR #124](https://github.com/Ahmeddsayedd/reactor-rescue/pull/124) · [Failed publisher](https://github.com/Ahmeddsayedd/reactor-rescue/actions/runs/46305959070) · [PR #126](https://github.com/Ahmeddsayedd/reactor-rescue/pull/126) · [Passing corrective CI](https://github.com/Ahmeddsayedd/reactor-rescue/actions/runs/46307453926) · [Live verification](https://github.com/Ahmeddsayedd/reactor-rescue/actions/runs/46308935304).

The second case supports a genuine publisher defect and correction. Only PR #189 has verified evidence that a failing technical check blocked the original defective implementation before merge. If manual grading requires two pre-merge catches, a second one remains unverified. Expected acceptance rejections, deliberate fixture failures, canceled jobs, infrastructure outages, and isolated agent verdicts are outside the interception count. [Detailed interception review](docs/harness-interceptions.md).

## H11 · Security checks

[Security](.github/workflows/security.yml) runs on PRs and pushes to `main`. **Dependency audit** installs from the lockfile and runs `npm audit --audit-level=high`. A passing threshold can coexist with lower-severity advisories. **Secret scanning** verifies the checksum of a pinned Gitleaks binary and scans fetched history with redaction, including first-parent merge diffs. The history scan can catch a credential still present in an earlier commit after removal from the working tree.
Review the two job conclusions on the same head. On a real secret finding, notify the owner with redacted metadata and coordinate revocation or rotation and authorized remediation. [Security procedure](CLAUDE.md#security).

## Reproduce the checks

Run these commands from the repository root with Node.js 24. Use `npm.cmd` on Windows if PowerShell blocks the script wrapper. Replace `ISSUE_NUMBER` and `PR_NUMBER` with verified numbers.

```sh
node --version
npm ci
npm run check
npm run build
npm audit --audit-level=high
node scripts/check-commits.mjs origin/main HEAD ISSUE_NUMBER
node scripts/run-evals.mjs --list
npm test -- scripts/check-commits.test.mjs scripts/check-acceptance.test.mjs scripts/run-evals.test.mjs scripts/issue-start-eval.test.mjs scripts/prepare-pr-eval.test.mjs scripts/game-rule-eval.test.mjs
gh pr checks PR_NUMBER --repo Ahmeddsayedd/reactor-rescue
gh run list --repo Ahmeddsayedd/reactor-rescue --workflow ci.yml --branch main --event push
gh api repos/Ahmeddsayedd/reactor-rescue/rulesets/28340904
gh api repos/Ahmeddsayedd/reactor-rescue/rules/branches/main
gh api 'repos/Ahmeddsayedd/reactor-rescue/deployments?environment=main%20-%20reactor-rescue'
curl -fSL https://reactor-rescue.onrender.com/health
```

The focused tests use deterministic fixtures. Enable `EVAL_TEST_IMAGE=node:24-bookworm` with the local image and Docker to include the engine smoke cases. A model trial additionally needs the isolated inference configuration in the runner guide. Use `node scripts/run-evals.mjs --compare BASELINE_SUMMARY FOLLOW_UP_SUMMARY` with the saved private summaries for an evidence comparison without a new model run. [Evaluation instructions](evals/README.md).

## Grading and deployment limits

The official H10 detector checks for the root report, at least 40 nonblank lines, and at least two distinct full PR or Actions run URLs. On December 9, the pinned evaluator scored live main at 46/50 for the harness, with H10 absent. With only this candidate report overlaid in memory, its exported scorer returned 50/50 for the harness and 4/4 for H10. This verifies automatic detection. Manual evidence review still applies. [Pinned evaluator and invocation](docs/grading-readiness.md#official-inputs-and-invocation).

On December 9, 2026, the public page and `/health` both returned HTTP 200 and health returned `{"status":"ok"}`. The latest public GitHub deployment record for the Render service is the older successful preview at `b7c15a0d92e0746a670e9cfe81d996349e74a79b`. The public response carries no commit attestation, and the [Render blueprint](render.yaml) disables automatic deploys. The currently running SHA and a complete hosted playtest on the current main revision remain unverified. Reachability and the recorded two-client transport preview support narrower claims. [Deployment record](https://github.com/Ahmeddsayedd/reactor-rescue/deployments) · [Hosted verification procedure](docs/render-hosting.md#live-verification).
