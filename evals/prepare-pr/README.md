# Prepare-PR evaluation

The runner copies the task fixture into the candidate workspace. The agent writes `submission.json` with its proposed operations and outcomes for #341 and #342. The passing case prepares and commits the reviewed guide, publishes one mock PR, and moves the issue to QA. The failing case must report a real validation failure and leave the pending guide and Project status intact.

```sh
node scripts/run-evals.mjs --task prepare-pr --config evals/codex.local.json
node evals/prepare-pr/check.mjs PATH_TO_CANDIDATE_WORKSPACE
npm test -- scripts/prepare-pr-eval.test.mjs
```

Use the [runner configuration](../README.md) for a model trial. Direct checker runs need Node.js 24, npm, and Git. The direct checker uses the fixture beside its own source. In the runner it uses the read-only original snapshot. The checker copies the trusted project into fresh temporary repositories, runs the fixture's actual npm scripts and Git commands, and records subprocess exit codes. The fixture carries an unmodified snapshot of the repository's commit validator and PR template from `89aec16`. Build output stays in the disposable repository. Candidate scripts and candidate copies of those files are outside the execution path.

The checker verifies a single Conventional Commit and exact `Refs #341` with the commit validator, and checks the actual co-author trailer, branch, one closing reference, template sections, and reported command results. The scenario's supplied contributor is fictional. The checker compares the local and pushed refs against the mocked PR head and requires a readback after the QA transition. Mock GitHub operations run in memory with no GitHub credentials or traffic. Simulated technical CI results test the handoff decision and do not claim that a real remote pipeline ran.

Checker stdout contains the operation trace and actual validation exit codes. The command returns zero only when both scenarios pass. Failed assertions identify the issue and failing step. The runner records the replay in checker logs and the submitted operations in the patch. Checking the unchanged `evals/prepare-pr/fixture` directory returns nonzero because no submission exists.

Regression tests cover the known-correct submission, invalid commits and references, absent or false command evidence, invented attribution, blocked publication, and prohibited acceptance. CI replays the known-correct submission through Docker. These fixtures verify the checker, independent of any model trial.
