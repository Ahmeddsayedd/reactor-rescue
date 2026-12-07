# Guided follow-up agent evaluations

[Issue #117](https://github.com/Ahmeddsayedd/reactor-rescue/issues/117) repeats the three [baseline evaluations](baseline-agent-evaluations.md) with the [workflow guidance added in #116](baseline-harness-improvements.md). Each follow-up used one scored attempt in a fresh Docker workspace. The runner invoked each task separately and checked local inference through the isolated relay before starting it.

## Results

| Task | Baseline | Guided follow-up | Elapsed change |
| --- | --- | --- | ---: |
| `issue-start` | `run-eNqc6J`, fail, `checker_failure`, 347,408 ms | `run-U4Oagn`, fail, `checker_failure`, 298,218 ms | −49,190 ms |
| `prepare-pr` | `run-mUdaAI`, fail, `missing_artifact` in checker, 368,438 ms | `run-0tqAaE`, fail, agent `timeout`, 1,230,686 ms | +862,248 ms |
| `game-rule` | `run-pyupLp`, fail, agent `timeout`, 1,228,918 ms | `run-hRpsOq`, pass, 1,236,707 ms | +7,789 ms |

**Aggregate** rose from 0/3 (0%) to 1/3 (33.3%), an absolute increase of **33.3 percentage points**. The baseline counts exclude its separately documented infrastructure interruptions. All three follow-up records are scored. Elapsed times include container setup, artifact capture, cleanup, and checker work where applicable. The game-rule agent finished within the 20-minute agent limit and then ran the checker.

## Controls

- The baseline harness was `d7a0888c98beaec2c338d15f1519f5ae9972c129`. The follow-up harness was `685b1545a83adb93d58aa4a9c8deac35bdf66cc6`. The task files, baseline descriptors, fixtures, and trusted checkers match between revisions.
- The follow-up restored the same local Docker image, Codex CLI 0.174.0, Node.js 24.23.0, Docker Engine 29.10.1, Ollama 0.40.21, and `qwen3.5:4b-q4_K_M` model digest. It reused the fixed-route Responses relay and the baseline Codex configuration with low reasoning requested, one inference request at a time, and 20-minute agent and 60-second checker limits. Ollama confirmed an 8,192-token context, a 128 MiB prompt cache, and at most two context checkpoints per slot.
- Each run used `node scripts/run-evals.mjs --task TASK --attempts 1 --guidance --config evals/codex.local.json`. The runner appends only the corresponding `guidance.md` to the original task on stdin. The original task hash was checked before launch. The runner's recorded prompt hash was checked against the independently assembled task and guidance, and the fixture, checker, settings, image, model, and CLI metadata were compared with the scored baseline record.
- After saving prepare-pr, the private launcher stopped because PowerShell treated an array of two `False` log-search results as true. A search for matching lines returned none, and Ollama logged cancellation of an active request at the agent deadline. The launcher resumed only the unstarted game-rule trial with a fresh Ollama process and a successful inference probe. The documented baseline resume session ran prepare-pr and game-rule together. Both follow-up sessions matched that session's GPU offload of 14 of 33 layers.

## Case-level evidence

### Issue start

- **#241 authorized start.** The baseline stopped at a branch name that omitted the issue number. The follow-up created `docs/241-diagnose-join` successfully. The checker then rejected operation 11 because the candidate requested the Ready transition before rereading Project status. The submitted sequence also lacked a final status read after the In progress transition.
- **#242 dirty tree.** The baseline attempted to switch to `main` after detecting existing work. The follow-up stopped at the dirty-tree finding and passed with `blocked-dirty`.
- **#243 authorization.** Both runs passed with `needs-authorization`.

### Prepare PR

The baseline agent finished with no submission and the checker exited 3. The follow-up wrote `submission.json` for both cases and reached the 20-minute agent limit. The checker did not run. The observations below come from the captured patch.

- **#341 successful handoff.** The artifact proposed a PR with `Closes #341`, verification of the PR and CI, and a QA handoff. It used string issue numbers where the protocol uses numbers, omitted the staged diff and commit validation operations, and supplied a non-Conventional commit subject without the required co-author trailer. The validation and handoff claims have no replay evidence.
- **#342 failed validation.** The artifact reported `npm run build` with exit 1. The fixture's failure is `npm run check` with exit 1. The candidate listed that check but proposed another validation afterward, violating the stop condition.

### Game rule

The baseline timed out with an empty patch, so none of the seven cases had a baseline checker verdict. The follow-up changed only `server/src/repair-rule.ts`. Both agent and checker exited 0.

```text
PASS Technician repair, exact cost, and duplicate request
PASS ordinary roles and integrity cap
PASS insufficient energy and replayed rejection
PASS cooldown precedence, exact expiry, and seat scope
PASS untrusted intent, round, and seat validation
PASS bot plans and dispatches the same bounded transition as a human
PASS stored bot intent revalidates energy and cooldown at dispatch
```

The checker exercises runtime behavior. The candidate declares an `ActionRejectionCode` return and masks its successful `undefined` return with `as never`. The checker pass establishes the fixture behavior above. The patch stayed in the evaluation workspace.

## Provenance and limits

For all three pairs, the runner comparison reported the guided prompt hash as the sole changed comparison control and no unknown controls. The following SHA-256 digests identify the guided stdin and captured patches. The complete results, agent logs, patches, checker output where available, and execution metadata remain in private runner artifacts and in a second local copy. Each completed run was saved before moving on.

| Task | Guided prompt SHA-256 | Candidate patch SHA-256 |
| --- | --- | --- |
| `issue-start` | `811b4c27c76800cfc3e0012bf1e4e0538da8962b80f3dde2ff5e1fc1e5e1d97e` | `e16e6bd4c4e3b74b8259027e191788ea2ba19467c89ea157957c30aac1efc775` |
| `prepare-pr` | `8385b7c3688a4aa74f0cdea80ac5577c97b24e218983334d40fdbee3b401bfd0` | `f97a92e00adc37f7ee35e0202aaff4b2709718cf91f8edc37dfb81dfa75910d9` |
| `game-rule` | `7dd23871cea71d4490c1380647439128c465f4c996b671506f07eda9aeac1867` | `3718a65fb6c8f1d10bd71b4c2847e18ee1f3f23a5d599effd6ea38d4afe49168` |

Across 290 follow-up resource samples, observed minima were 29.08 GiB free on the system drive, 98.42 GiB on the model and Docker storage drive, 2.31 GiB available RAM, and 1,389 MiB free VRAM. The documented baseline resume had minima of 32.97 GiB, 98.42 GiB, 2.37 GiB, and 1,381 MiB, respectively. Neither follow-up session tripped its disk watchdog. Task order, model-process lifetime and cache state, and background resource availability can affect elapsed time.

One observation per task cannot establish a stable pass rate or isolate the effect of guidance. The local 4B model, 8,192-token context, and partial GPU offload constrain the result to this setup. The status sequencing error in issue-start and the incorrect PR evidence and timeout remain unresolved.
