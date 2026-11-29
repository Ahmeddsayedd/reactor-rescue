# Reactor Rescue contributor instructions

This file is the single source of repository-specific working instructions for AI coding agents and human contributors.

## Repository layout

- `client/src/` contains the React landing page and styles. Root `index.html` is the browser entry point, and `vite.config.ts` configures the client build and proxies `/health` in development.
- `server/src/` owns HTTP handling and process startup. `http.ts` shares one listener between `GET /health` and Colyseus and owns shutdown. `runtime-config.ts` validates `HOST` and `PORT`, and `index.ts` handles SIGINT and SIGTERM. The default bind is loopback. See [runtime configuration](README.md#server-runtime).
- `shared/src/` holds code that can be shared across application boundaries. `health.ts` defines the health route and default port used by the server and Vite. Keep browser-specific code in the client and Node-specific code in the server.
- Root `package.json` and `package-lock.json` define a single npm project. The TypeScript configurations define strict checking and server emit, `eslint.config.js` configures linting, and `.nvmrc` identifies the supported Node major. `dist/` contains generated client, server, and shared output.
- `.github/workflows/ci.yml`, `.github/workflows/security.yml`, and `.github/workflows/guardrails.yml` define project validation, security, and commit checks. `README.md` covers local setup and [branch-protection.md](docs/branch-protection.md) documents the active ruleset and read-only verification.

The current application has a landing page, an HTTP health endpoint, and a Colyseus transport. Game rooms, gameplay rules, and bots are planned functionality.

## Commands

Use Node.js 24 LTS and its bundled npm on Windows or Linux. Select Node 24 before installing or running checks, using `.nvmrc` if your version manager supports it. Verify the active runtime with `node --version`. Run commands from the repository root. The npm scripts work in PowerShell and Linux shells. Keep scripts portable and avoid Unix-only shell commands, environment assignment syntax, and machine-specific paths.

| Command | Purpose |
| --- | --- |
| `npm install` | Install local dependencies. Review lockfile changes when changing dependencies. |
| `npm ci` | Install exactly from the committed lockfile. CI uses this command. |
| `npm run dev` | Start Vite and the watched Node HTTP server. Open the URL Vite prints. |
| `npm run build` | Type-check, bundle the client, and compile the server and shared modules. |
| `npm start` | Start the compiled HTTP server after building. Use Vite to serve the landing page in development. |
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

Agents must never independently set **Accepted** or **Done**, approve a PR, or merge a PR. Passing checks provide validation evidence for human review. Only the four technical checks gate the agent handoff to QA. The ruleset also requires the separate Human acceptance commit status for merging. Expect it to be pending or failing until human review. The human reviews the PR, moves the issue to Accepted, and refreshes the acceptance status on the current head before merging. See [activation and freshness](docs/branch-protection.md#human-acceptance-activation).

Start from a clean working tree and synchronize local `main` with `origin/main` using a fast-forward-only update. Branch from `main` using `type/issue-number-short-description`, for example `docs/9-agent-instructions`. Keep changes within the issue scope and review the diff before committing.

Use meaningful incremental Conventional Commits and push completed increments regularly to the feature branch. Every agent-created commit must contain `Refs #N` on its own line in the body, using the actual issue number. Preserve authentic AI co-authorship trailers. Open one PR per issue targeting `main`, and include `Closes #N` with the actual issue number. Report actual validation results and monitor the required checks on the latest PR commit.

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

The commit validator tests live in `scripts/check-commits.test.mjs` and run as part of `npm run check`. Multiplayer integration tests use [the harness](server/test/multiplayer-harness.ts). Pass test room classes to `startMultiplayerHarness` to bind an ephemeral loopback port. Use `createRoom` and `joinRoom` to connect independent real SDK clients. Use `waitForRoomState` with a predicate to await the current snapshot or a later patch with a bounded timeout. Always await `close` in a test's `finally` or the suite's teardown. Colyseus shares one matchmaker per worker, so close the current harness before starting another in that worker.

Run the focused suites with `npm test -- server/src/http.test.ts server/src/room-state.test.ts server/src/multiplayer-harness.test.ts`. They cover the health endpoint, real WebSocket connectivity, synchronization, and room and server isolation. `npm run check` includes all tests.

Run `npm test -- server/src/runtime-config.test.ts server/src/runtime.test.ts` for configuration, signal handling, and shutdown with active clients. The multiplayer harness uses the same stop path as the server.

Add regression tests for bug fixes and meaningful automated tests for game rules as they are introduced. For future server-authoritative gameplay, the server must validate actions before applying state changes. Human and bot actions must enter the same validated action pipeline. Cover valid actions and representative rejected actions in tests.
