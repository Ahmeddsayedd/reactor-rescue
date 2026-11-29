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
| `Commit validation` | `Guardrails` | Checks Conventional Commit subjects and issue references for every introduced commit. |
| `Human acceptance` | `Refresh human acceptance` | Requires **Accepted** for the linked Project 1 issue and publishes the result on the PR head. |

The ruleset and effective branch APIs confirmed these five required checks. All five specify integration ID `15368` (GitHub Actions).

## Individual development and human acceptance

GitHub does not let pull request authors approve their own requests. The zero standard approval requirement allows the individual assignment workflow to proceed without a second repository collaborator. GitHub's separate extra approval rule still applies to unattributed Copilot pull requests. [GitHub ruleset documentation](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets).

After all four technical checks pass, move the issue to **QA** in GitHub Project 1. Automated contributors stop there even if **Human acceptance** is pending, failing, or absent. A human reviews the evidence, moves the issue to **Accepted**, refreshes the acceptance status, and merges only after the technical checks and fresh acceptance status pass.

### Human acceptance activation

The refresh workflow verifies the GitHub-linked issue, branch, closing line, and actual Status option of the active Project 1 item. The human-only transition remains a project procedure. The workflow verifies the resulting status.

The repository owner maintains the `human-acceptance` Actions environment restricted to main. Its `PROJECT_READ_TOKEN` should have only read:project scope and access to Project 1. The job token reads PR metadata and writes commit statuses. The workflow uses trusted main code and sets `deployment: false` to access the environment secret without creating deployment records. [Project authentication](https://docs.github.com/en/issues/planning-and-tracking-with-projects/automating-your-project/automating-projects-using-actions) · [Environment syntax](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#jobsjob_idenvironment) · [Trusted PR event guidance](https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target).

A valid policy decision succeeds as a publisher job. An unaccepted issue still receives a failed **Human acceptance** commit status, which blocks merging. API, credential, validation, and publication errors fail the publisher job. The commit status on the current head is the required merge signal.

### Refresh and stale results

User-owned Project status edits do not directly trigger this workflow. The Projects V2 item webhook subscription requires organization Projects permissions. After accepting an issue, dispatch from **Actions → Refresh human acceptance → Run workflow** on `main`, or run:

```sh
gh workflow run human-acceptance.yml --repo Ahmeddsayedd/reactor-rescue --ref main -f pull_request=PR_NUMBER
```

Wait for the new run to finish, verify the result on the current head, and merge promptly while the issue remains Accepted. A new head needs its own success. PR edits trigger a refresh, and a refresh sets the current head to pending before checking Project status. Missing credentials, ambiguous links, and API errors fail the refresh.

Pre-merge fixtures exercise publisher decisions and errors. Live runs use trusted main until the change lands. After merge, refresh an open QA issue and verify a successful publisher job paired with a failed commit status. After the human accepts the issue, refresh again and verify success on the current head. Compare the latest environment deployment before and after both runs. Neither run should add a record.

Commit statuses are snapshots keyed to the SHA and can be shared by PRs with the same head. Never reuse an accepted head for a different issue. If acceptance is revoked, the issue link changes, or a refresh cannot publish, stop the merge and refresh again. A previous success can remain visible until the new pending or failure status is published, including during an API outage, and GitHub does not query Project 1 at merge time. Immediate revocation would require a separate merge-time control or a reliable external invalidation service. [Project webhook permissions](https://docs.github.com/en/webhooks/webhook-events-and-payloads#projects_v2_item) · [Commit statuses](https://docs.github.com/en/rest/commits/statuses).

## Bootstrap and planned guardrails

During bootstrap, the TypeScript foundation merged first, followed by the CI workflow and then the security workflow. The repository did not yet have the complete set of required checks during those initial merges. The active ruleset is the current control and does not retroactively validate bootstrap changes. [Foundation PR](https://github.com/Ahmeddsayedd/reactor-rescue/pull/2) · [CI PR](https://github.com/Ahmeddsayedd/reactor-rescue/pull/4) · [Security PR](https://github.com/Ahmeddsayedd/reactor-rescue/pull/6).

The protections in the tables are enforced today. Future guardrails such as CodeQL or a required independent GitHub approval remain separate work outside this configuration.

## Read-only verification

Use an authenticated GitHub CLI session with access to view the full ruleset and its bypass actors. These requests read repository metadata, the configured ruleset and the rules applied to `main`.

```sh
gh api --method GET repos/Ahmeddsayedd/reactor-rescue --jq .default_branch
gh api --method GET repos/Ahmeddsayedd/reactor-rescue/rulesets/28340904
gh api --method GET repos/Ahmeddsayedd/reactor-rescue/rules/branches/main
gh api --method GET 'repos/Ahmeddsayedd/reactor-rescue/deployments?environment=human-acceptance&per_page=1'
```

Confirm that the default branch is `main`, enforcement is `active`, and `conditions.ref_name` includes only `~DEFAULT_BRANCH` with an empty exclusion list. Verify that the ruleset response explicitly shows `bypass_actors: []`. GitHub may omit that field when the caller lacks permission to view it.

In the effective rules for `main`, confirm the `pull_request`, `deletion`, `non_fast_forward`, and `required_status_checks` rules. The pull request rule should show zero required approvals. The required status checks rule should list all five checks above and show `strict_required_status_checks_policy: true`.
