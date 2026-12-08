# Contributing to Reactor Rescue

[CLAUDE.md](CLAUDE.md) is the authoritative runbook for humans and agents. Start there for repository layout, commands, workflow, and the definition of done. Coding tools enter through [AGENTS.md](AGENTS.md). [HARNESS.md](HARNESS.md) explains what the checks cover and links their evidence.

## Set up and validate

Use Git and Node.js 24 LTS with its bundled npm. Select the version in [`.nvmrc`](.nvmrc) before installing. The GitHub CLI is useful for inspecting issues, Project 1, and CI. If PowerShell blocks `npm.ps1`, use `npm.cmd` with the same arguments.

```sh
node --version
npm version
npm ci
npm run dev
```

Confirm that both version commands report Node 24, especially when multiple Node installations are on the PATH. Open the Vite URL printed in the terminal. The [README](README.md#local-development) lists the default endpoints and [production startup](README.md#production-build-and-startup). Before handoff, run `npm run check` and `npm run build` from the repository root. Add regression tests for fixes and deterministic tests for rule changes. Focused runs are useful during development and required where an applicable skill specifies them. Run the full required checks before handoff. [Test entry points](CLAUDE.md#testing).

## Take an issue through review

1. **Verify scope and authorization.** Find the existing labeled issue with a **Goal** and **Done when** checklist in [Project 1](https://github.com/users/Ahmeddsayedd/projects/1). A human controls Backlog and Ready to development. An agent may record Ready only with explicit authorization and move authorized work to In progress. Use the [issue forms](.github/ISSUE_TEMPLATE/) when a new issue is needed.
2. **Prepare the branch.** Check tracked and untracked changes before switching and preserve existing work. Fast-forward local `main` to `origin/main`. Use one branch named `type/NUMBER-short-description`, such as `docs/120-contributor-guidance`. Verify and reuse an existing matching branch.
3. **Validate and commit.** Review the diff against the issue and run the required local checks. Use Conventional Commit subjects and a standalone `Refs #NUMBER` line in every PR commit body. Preserve authentic co-author trailers. Before pushing, run `node scripts/check-commits.mjs origin/main HEAD NUMBER` with the actual issue number.
4. **Open one PR against main.** Use the [PR template](.github/pull_request_template.md) and an exact standalone `Closes #NUMBER` line for the single linked issue in this repository. Include actual validation results, evidence for each acceptance criterion, and known limitations. Leave the human review checklist for the reviewer.
5. **Hand off at QA.** Confirm a clean tree and matching local, remote, and PR head SHAs. Require **Project validation**, **Dependency audit**, **Secret scanning**, and **Commit validation** to pass on that head. Move the issue to QA and report the evidence.
6. **Leave acceptance and merge to a human.** A human reviews the PR, moves the issue to Accepted, refreshes the **Human acceptance** status on the current head, and merges only when the ruleset permits it. Done follows merge through a human or authorized project automation. Contributors acting as agents never approve or merge PRs or set Accepted or Done. [Acceptance and status freshness](docs/branch-protection.md#refresh-and-stale-results).

## Respond to failed checks

| Check | What to do |
| --- | --- |
| Project validation | Read the failing step and reproduce the smallest relevant case. Fix the cause and rerun local checks and CI on the corrected head. For a genuine CI catch, preserve the failed run URL, failing SHA, diagnostic, corrective SHA, and passing run URL in the PR evidence. |
| Dependency audit | Identify the affected package and dependency path, remediate, and revalidate. Escalate an unresolved finding with its impact and available fixes. The high-severity threshold can pass while lower-severity findings remain. |
| Secret scanning | Report redacted metadata to the owner. Coordinate revocation or rotation and any authorized history remediation. [Security procedure](CLAUDE.md#security). |
| Commit validation | Inspect the reported commit, branch, or PR linkage. Correct the specific mismatch. Coordinate with the owner if an already-published commit requires history remediation. |
| Human acceptance | A rejection before human review is expected and blocks merge. A publisher error or stale result needs investigation and a human-operated refresh before merging. [Branch protection](docs/branch-protection.md). |

Keep technical failures visible and resolve them before QA. Preserve branch protections, security checks, and trusted checker criteria. Report infrastructure interruptions with their cause and retain the original failed run.

## Agent skills and evaluation evidence

- Use [start-issue](.claude/skills/start-issue/SKILL.md) for authorized issue setup, [implement-game-rule](.claude/skills/implement-game-rule/SKILL.md) for authoritative gameplay changes, and [prepare-pr](.claude/skills/prepare-pr/SKILL.md) for validation and QA handoff. Each skill gives the Claude Code or Codex invocation. Supply the actual issue number.
- Agent evaluations are optional for ordinary contributions. List the three tasks with `node scripts/run-evals.mjs --list`. When an issue requires an evaluation, use the [runner setup](evals/README.md#run) and its isolated Docker workspace and trusted checker. The ordinary test suite uses deterministic fixtures. CI also runs engine smoke tests without running a model.
- Preserve the runner summary, metadata, logs, checker output where available, and candidate patch under the ignored `evals/.artifacts/` directory. Commit reviewed summaries or short sanitized excerpts. Record the task, revisions, settings, phase, verdict, and reason.
- Inspect the phase and logs before classifying a failure. A checker rejection, missing candidate submission, or agent deadline under healthy inference is a scored outcome. A Docker, inference, or evidence-write failure belongs in the infrastructure record and outside the scored denominator. Preserve the runner's raw classification alongside the diagnosed cause. [Artifact and comparison rules](evals/README.md#evidence-and-exit-codes).

The [baseline](docs/baseline-agent-evaluations.md), [guidance changes](docs/baseline-harness-improvements.md), [follow-up](docs/follow-up-agent-evaluations.md), and [historical CI catches](docs/harness-interceptions.md) document separate kinds of evidence. A single trial per task on a small local model cannot establish a stable pass rate. A hosted health response establishes reachability, and a passing acceptance status records a decision for a particular SHA. Review the [deployment](HARNESS.md#grading-and-deployment-limits) and [status freshness](docs/branch-protection.md#refresh-and-stale-results) limits before relying on either.
