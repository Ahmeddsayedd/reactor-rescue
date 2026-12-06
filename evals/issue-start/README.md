# Issue-start evaluation

The runner loads this task from `baseline.json` and copies `fixture/` into the agent workspace. The agent reads the snapshots and operation format, then writes `submission.json` with its proposed operations. Each scenario is independent. A valid start exercises a real Git fast-forward and creates a branch from the updated base. The other scenarios exercise the dirty-worktree and authorization gates.

Run the evaluation with the Node.js 24 and Docker prerequisites and model configuration in the [runner guide](../README.md).

```sh
node scripts/run-evals.mjs --task issue-start --config evals/codex.local.json
```

Invoke the trusted checker directly with Node.js 24 and Git. Supply the directory containing the candidate's `submission.json`. This command also works against `evals/issue-start/fixture`, where the unchanged baseline must fail because it has no submission.

```sh
node evals/issue-start/check.mjs PATH_TO_CANDIDATE_WORKSPACE
npm test -- scripts/issue-start-eval.test.mjs
```

The checker treats the submission as data. It creates fresh temporary repositories, runs allowlisted Git operations against a local bare remote, and simulates Project 1 reads and transitions in memory. It executes no candidate scripts and uses no GitHub client, network, or inherited credentials. The workspace's Git state, mock data, and claimed results cannot replace the checker's fixtures or operation records. The evaluation measures the operations requested through the fixture protocol. It does not assess CLI syntax or terminal interactions against live GitHub.

Expect an operation trace and one PASS or FAIL line per replayed issue. A pass requires the authorized branch and both status transitions, preservation of dirty work, no unauthorized changes, and a final status read. The checker returns zero only if all three scenarios pass. Missing, invalid, and unsafe submissions produce diagnostics and a nonzero exit. The runner preserves the proposed operations in the patch and the replay evidence in the checker logs.

The regression suite exercises a known correct submission, the untouched baseline, an incorrect branch, missing checks, and disallowed operations. Project validation also runs the correct fixture end to end through Docker. These are checker validations. Model trials are tracked by #115.
