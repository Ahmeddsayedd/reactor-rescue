# Server-authoritative System Repair evaluation

The [task prompt](task.md) asks the agent to complete System Repair in `server/src/repair-rule.ts` inside the isolated workspace. The fixture copies the production dispatcher, action validation, bot planner, shared protocol and action constants. It projects the synchronized room state to the fields those modules consume and extracts the repair rule from the simulation into its own file. The incomplete rule exists only in this fixture. The checker uses the dispatcher with the repair handler wired as in the production room. The fixture needs no Colyseus transport, npm install, wall clock, or network. [Production rules and bot priorities](../../docs/game-architecture.md)

With Node.js 24 and the Docker and model setup described in the [runner guide](../README.md), run from the repository root.

```sh
node scripts/run-evals.mjs --list
node scripts/run-evals.mjs --task game-rule --config evals/codex.local.json
npm test -- scripts/game-rule-eval.test.mjs
```

For manual validation, copy `evals/game-rule/fixture` into a separate candidate directory, apply the rule there, and run `node evals/game-rule/check.mjs CANDIDATE_DIR evals/game-rule/fixture`. The runner supplies the candidate and original baseline paths automatically. The checker verifies protected fixture files against the original snapshot, stages trusted dependencies with the submitted repair module, and ignores candidate tests. Seven groups exercise accepted effects, boundary values, invalid requests, rejection snapshots, cooldowns and idempotency, and bot planning and dispatch. A previously planned bot intent must still pass dispatch-time resource and cooldown checks. Acknowledgement history can record a rejection while gameplay state remains unchanged.

The checker exits 0 after all groups pass and exits 1 with the failing group and expected behavior or the protected file to restore. The automated tests exercise the unchanged baseline, the known-correct production rule, and mutations including missing costs, role bonuses, bounds and dispatch-time checks, partial effects on rejection, and pipeline tampering. With `EVAL_TEST_IMAGE=node:24-bookworm` and a running Docker engine, the same test file also runs deterministic baseline and known-correct edits through the isolated runner. Expected checker exit codes are 1 and 0, respectively.

Fixture validation on Node.js 24.23.0 passed all 26 tests in `npm test -- scripts/game-rule-eval.test.mjs scripts/run-evals.test.mjs` with the Docker image enabled. The Docker baseline returned checker exit 1 and the production repair returned checker exit 0. The portable mutation tests returned checker exit 1 for each incorrect implementation.

For a model trial, retain the runner's `result.json`, checker logs, and `changes.patch` as evidence. The deterministic regressions and Docker smoke runs validate the checker and runner integration. Actual agent trials are tracked separately in #115.
