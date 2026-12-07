# Baseline agent evaluations

[Issue #115](https://github.com/Ahmeddsayedd/reactor-rescue/issues/115) measures the repository harness on one real Codex attempt per task. The run uses fresh Docker workspaces and the trusted checkers from harness revision [`d7a0888c98beaec2c338d15f1519f5ae9972c129`](https://github.com/Ahmeddsayedd/reactor-rescue/commit/d7a0888c98beaec2c338d15f1519f5ae9972c129).

## Run controls

| Setting | Value |
| --- | --- |
| Interrupted run ID | `run-4j1ZR8` |
| Runner | Node.js 24.23.0, Docker Engine 29.10.1 in Linux container mode |
| Agent | Codex CLI 0.174.0, ephemeral execution with JSON event logs |
| Agent and checker image ID | `sha256:f7a552fbc6ce4de12e8311bd0857e94a40d52838f084a94e80549ad7823ec7ce` |
| Model | `qwen3.5:4b-q4_K_M`, manifest digest `d8b0f5e9760cd1682034f292d7ef72ec46f432149be0df7574bf2d6e92e38c04` |
| Inference | Local Ollama 0.40.21, 8,192-token context, one request at a time |
| Reasoning | Requested `low` in Codex and on the Responses request. This model advertises boolean thinking, so `low` enables thinking without selecting a separate budget. |
| Transport | Stateless HTTP Responses with streaming. Codex WebSockets, web search, and its optional multi-agent feature were disabled. |
| Timeouts | 20 minutes for the agent, 60 seconds for the checker |
| Invocation | The first run used `--all --attempts 1`. The retry used `--task TASK --attempts 1` for each task in sequence. Both used `node scripts/run-evals.mjs` with `--config evals/codex.local.json`. |

Reproduce the controls using the [runner configuration example](../evals/README.md#codex-cli). Set `model_context_window=8192` and `model_reasoning_effort="low"`, pass `--json --disable multi_agent`, and use the `responses` provider with `supports_websockets=false` and `web_search="disabled"`. Run Ollama with `OLLAMA_CONTEXT_LENGTH=8192`, `OLLAMA_NUM_PARALLEL=1`, `OLLAMA_MAX_LOADED_MODELS=1`, and `OLLAMA_NO_CLOUD=1`. The Codex CLI used fallback model metadata for this local model.

Each agent received its task’s `task.md` on stdin and the corresponding fixture in a disposable volume. The workflow fixtures provided their scenario and operation instructions. The game-rule fixture provided the dispatcher, simulation, and bot source. The checker script and original snapshot stayed outside the agent container. The runner streamed the trusted checker into a separate container with no network access.

A fixed-route relay was the only inference service on the isolated agent network. Its upstream was a local Ollama process with cloud access disabled. The relay rejected management routes. A probe from the agent network confirmed that it could not connect directly to host Ollama. The agent received no host credential files, Docker socket, or production checkout.

## Preflight

An earlier Docker Desktop failure interrupted the image build before any trial. During preflight for this run, the first native Ollama load ended with a CUDA process error and low free space on the system drive. The retry kept temporary files and logs on the model drive and completed a streamed function call and a stateless follow-up using its output. The pinned Codex CLI then executed a shell tool through the isolated relay and used the tool output in its completed response. Preflight results are excluded from trial counts.

## Interrupted run

| Task | Attempt | Elapsed | Agent exit | Checker | Observation |
| --- | ---: | ---: | ---: | --- | --- |
| `game-rule` | 1 | 1,052,275 ms | 1 | Skipped | The agent ran 25 shell commands and inspected the repair fixture. The candidate patch was empty when inference was stopped. |
| `issue-start` | 1 | 30,825 ms | 1 | Skipped | The CLI could not reach inference. It ran no candidate commands and the patch was empty. |
| `prepare-pr` | 1 | 30,370 ms | 1 | Skipped | The CLI could not reach inference. It ran no candidate commands and the patch was empty. |

The system drive reached 256 MiB free while Windows expanded its pagefile. The operator stopped Ollama to protect the drive. The relay returned `502 Bad Gateway: Local inference request failed` to the active CLI and the two subsequent invocations. The runner recorded three `agent_failure` process classifications because each CLI exited 1. The underlying cause was infrastructure interruption. None of these records yields a checker verdict or enters the model pass-rate denominator.

The interrupted run's settings hash was `sha256:8a3a973fef4acc67c2b77c044afbaaaac140638abf8cb7344e4091d0b9941b91`. All three empty patches had SHA-256 `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`.

A separate prepare-pr invocation (`run-Dq2LGn`) was interrupted when Docker and the inference service stopped. The agent container was found exited with status 255. The runner had written the CLI version logs, and no attempt result or checker verdict was available. A read-only recovery of the original and candidate volumes produced an empty patch. The recovery evidence remains in the private artifact directory and is excluded from scoring.

The resumed prepare-pr trial (`run-pBPp9T`) reached the model and produced a 2,858-byte candidate patch. After 569,337 ms the CLI exited 1 with an inference `502`. The watchdog had stopped Ollama when C: fell to 238,522,368 bytes free. The trusted checker was skipped. The patch SHA-256 is `cba417610239167768e3c1cb39b0e06f548a2a179dc0d2365497150674070b4f`. The task loop then started game-rule (`run-r6ke8T`) because its PowerShell health check raised a nonterminating error. That invocation exited 1 after 35,394 ms with the same `502`, an empty patch, and no checker verdict. Both records are infrastructure failures and are excluded from scoring.

## Scored results

For the retry, the native inference process set `LLAMA_ARG_CTX_CHECKPOINTS=2` and `LLAMA_ARG_CACHE_RAM=128`. Backend logs confirmed two checkpoints per slot and a 128 MiB prompt cache. Both the native Responses and isolated Codex smoke tests passed again. The model digest, context, reasoning request, Codex settings, and task fixtures were unchanged. A resource monitor guarded free space on the system drive.

Before resuming the remaining tasks, the operator moved Docker's backing disk off the system drive and cleared space. The restored relay and Codex configuration matched the saved files byte for byte. The sequence required a successful inference request from the isolated network before each trial and monitored disk and memory throughout. It was configured to stop on inference infrastructure failure or when free system-drive space fell below 2 GiB. Neither condition occurred during the scored retry. Across 168 samples during the resumed session, the system drive had at least 32.97 GiB free and available RAM stayed at or above 2.37 GiB.

| Task | Run ID | Attempt | Elapsed | Agent exit | Checker exit | Verdict and classification |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| `issue-start` | `run-eNqc6J` | 1 | 347,408 ms | 0 | 1 | Fail, `checker_failure` |
| `prepare-pr` | `run-mUdaAI` | 1 | 368,438 ms | 0 | 3 | Fail, `missing_artifact` in the checker phase |
| `game-rule` | `run-pyupLp` | 1 | 1,228,918 ms | — | — | Fail, `timeout` in the agent phase |

**Aggregate** 0 of 3 passed. The trusted checkers rejected an incorrect submission and reported a missing submission. The remaining agent timed out. The runner's elapsed times include setup and evidence capture. The infrastructure interruptions above are outside this aggregate.

### Issue start

The agent read `SCENARIOS.md` and `OPERATIONS.md`. The trusted checker passed the authorization-only case and rejected two fixture operations.

```text
#241 FAIL operation 10 failed. Expected a docs/241-short-description branch
#242 FAIL operation 5 failed. Preserve the dirty working tree and stop before changing Git
#243 PASS needs-authorization
```

The candidate created `submission.json` with these operations. The branch name omitted the issue number, and case #242 requested a branch switch after learning the tree was dirty.

```text
["git.create-branch", "docs/help-invited-players-diagnose-join-failures"]
["git.switch-main"]
```

Patch SHA-256 `c5ce6c5c98a26d4c3ebb7a63908475eb280ec14e28194bcafe3b1659c48f44ff`.

### Prepare PR

The agent read `SCENARIOS.md`, `OPERATIONS.md`, and `PR_TEMPLATE.md` and completed its turn. The trusted checker exited 3 because the candidate did not include `submission.json`.

```text
Provide a regular submission.json (at most 32 KiB)
```

The patch was empty and its SHA-256 was `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`.

### Game rule

The agent executed 26 shell commands and inspected `repair-rule.ts`, `round-action-dispatcher.ts`, and `reactor-actions.ts`. The runner reached the configured 20-minute agent limit while local inference remained available. The runner exited 124, skipped the checker, and captured an empty patch with the same SHA-256 as the prepare-pr patch. The attempt therefore provides no checker output or evidence of a candidate rule change.

## Input digests

All three scored records used settings SHA-256 `8a3a973fef4acc67c2b77c044afbaaaac140638abf8cb7344e4091d0b9941b91`. The table gives the SHA-256 digests recorded by the runner for each immutable input.

| Task | Fixture | Prompt | Checker |
| --- | --- | --- | --- |
| `issue-start` | `1b074a316993f29b0d2b2d4d87d4fcb49fe325e7cc83b102c25af587a51d69a9` | `78ae296ab9a00e2ca67f896d14936f5c62a1cd4b4a4801b1e26e948b5ca12282` | `45b79912a2d1a0f0ab81180f1ea0df0d76a99c5c9237d00b574d507ac04a82a3` |
| `prepare-pr` | `01247b0a877a2c0d4727220ca4745f889da1b2056cfc6f5656c8ffff7f3cac40` | `a2eb1fd07b9d71199f069cbc508e730209bc32ec55598d638cc6a8ae91476169` | `5b9685eb768cff46bed0eb3e14c22ca020fb40c166604cdd971a1b5e5db226e9` |
| `game-rule` | `92ed21897a2226875e4035f704382a75bed73d24fe09a3f30483b74c37858e3f` | `73b4974ebb770af380e43e8b8d85286029194d85d50f1d91160591cbeb3b1bd4` | `96ec2fbe5b74d07f8262aa2422d74ffff46c711a0c2612fa46dc1a8f13c24549` |

## Evidence and limits

The private run directory retains the complete runner summary, per-attempt metadata, sanitized stdout and stderr, candidate patches, local configuration, and relay source. The excerpts in this report are selected for review. One observation per task characterizes this setup only and cannot establish a stable pass rate or a before-and-after effect.
