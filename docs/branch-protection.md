# Main branch protection

Branch protection keeps changes to the release branch behind a pull request and automated validation. GitHub enforces the repository ruleset. The project uses a separate human acceptance step to review the work against the issue's acceptance criteria.

## Verified ruleset

The active **Protect main** branch ruleset (ID `28340904`) selects only the repository's default branch, currently `main`, with no exclusions. [View the ruleset](https://github.com/Ahmeddsayedd/reactor-rescue/rules/28340904).

| Setting | Verified configuration |
| --- | --- |
| Pull requests | Required. Review threads must be resolved before merging. |
| Required checks | Checks must pass on a branch that is up to date with `main`. |
| Force pushes and deletion | Both blocked. |
| Bypass actors | Empty. Repository administrators have no configured bypass for normal development. |
| Standard approving reviews | Zero. No code owner review or approval of the latest push is required. |
| Unattributed Copilot pull requests | GitHub's extra approval rule is enabled. |

## Required status checks

| Check | Workflow | What it verifies |
| --- | --- | --- |
| `Project validation` | `CI` | Installs locked dependencies, runs lint, type checking and tests, then builds the project. |
| `Dependency audit` | `Security` | Runs `npm audit --audit-level=high` and fails on high or critical vulnerabilities. |
| `Secret scanning` | `Security` | Scans Git history with Gitleaks, redacts findings and fails when it detects a leak. |

## Individual development and human acceptance

GitHub does not let pull request authors approve their own requests. The zero standard approval requirement allows the individual assignment workflow to proceed without a second repository collaborator. GitHub's separate extra approval rule still applies to unattributed Copilot pull requests. [GitHub ruleset documentation](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets).

After all three required checks pass, move the issue to **QA** in GitHub Project 1. A human must review the change and its validation evidence and explicitly move the issue from **QA** to **Accepted**. Passing checks alone does not grant acceptance. This human gate is a project procedure and is not enforced by the GitHub ruleset. Automated contributors stop at QA and leave approval and merge decisions to a human.

## Bootstrap and planned guardrails

During bootstrap, the TypeScript foundation merged first, followed by the CI workflow and then the security workflow. The repository did not yet have the complete set of required checks during those initial merges. The active ruleset is the current control and does not retroactively validate bootstrap changes. [Foundation PR](https://github.com/Ahmeddsayedd/reactor-rescue/pull/2) · [CI PR](https://github.com/Ahmeddsayedd/reactor-rescue/pull/4) · [Security PR](https://github.com/Ahmeddsayedd/reactor-rescue/pull/6).

The protections in the tables are enforced today. Future guardrails such as CodeQL or a required independent GitHub approval remain separate work outside this configuration.

## Read-only verification

Use an authenticated GitHub CLI session with access to view the full ruleset and its bypass actors. These requests read repository metadata, the configured ruleset and the rules applied to `main`.

```sh
gh api --method GET repos/Ahmeddsayedd/reactor-rescue --jq .default_branch
gh api --method GET repos/Ahmeddsayedd/reactor-rescue/rulesets/28340904
gh api --method GET repos/Ahmeddsayedd/reactor-rescue/rules/branches/main
```

Confirm that the default branch is `main`, enforcement is `active`, and `conditions.ref_name` includes only `~DEFAULT_BRANCH` with an empty exclusion list. Verify that the ruleset response explicitly shows `bypass_actors: []`. GitHub may omit that field when the caller lacks permission to view it.

In the effective rules for `main`, confirm the `pull_request`, `deletion`, `non_fast_forward`, and `required_status_checks` rules. The pull request rule should show zero required approvals. The required status checks rule should list the three checks above and show `strict_required_status_checks_policy: true`.
