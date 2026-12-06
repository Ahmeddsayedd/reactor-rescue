# Agent evaluations

The runner discovers immediate child directories with lowercase, hyphen-separated IDs. The [issue-start](issue-start/README.md), [PR preparation](prepare-pr/README.md), and [server-authoritative game-rule](game-rule/README.md) evaluations are available. Real model trials belong to #115.

```text
evals/
  Dockerfile
  README.md
  <task-id>/
    task.md          agent prompt, starting context, and observable acceptance criteria
    baseline.json    {"revision":"<full commit hash>"} or {"fixture":"fixture"}
    check.mjs        trusted Node.js checker
    fixture/         source files when the baseline uses a fixture
  .artifacts/        ignored per-attempt evidence
```

Commit baselines use the local Git object database and `git archive`. Fetch the pinned commit first. Archive attributes apply, and submodule contents and untracked files are absent. Fixture baselines contain regular files and directories and omit Git metadata. Review both kinds of baseline for credentials. Each attempt starts with a fresh local Git repository and no remotes. The synthetic local commit gives the agent a clean starting tree.

The runner executes `check.mjs` with Node inside a fresh container using `/workspace` as its working directory and first argument. The second argument is the read-only original snapshot at `/baseline`. It snapshots the checker before invoking the agent and streams the script into the checker container. Candidate imports, commands, and subprocesses run inside the checker container. Exit zero when the observable result satisfies the prompt and nonzero with actionable diagnostics otherwise. Store checker prerequisites in the trusted image or baseline if they require installation. The checker has no network access.

## Run

Use Node.js 24 LTS, Git, host `tar`, and Docker with a running local Linux engine on its default socket or named pipe. On Windows, run from PowerShell or Git Bash using Docker Desktop in Linux container mode. The same runner commands work in either shell.

```sh
node scripts/run-evals.mjs --list
node scripts/run-evals.mjs --task TASK_ID --config evals/codex.local.json
node scripts/run-evals.mjs --all --attempts 3 --config evals/codex.local.json
```

`--all` runs tasks in ID order, sequentially. `--attempts` runs 1–10 fresh attempts per selected task. `--list` works without Docker. Runs fail with an input error if no tasks match.

### Codex CLI

Build the trusted Linux image using a pinned Codex CLI version. The runner uses a local image and never pulls one during an attempt. For repeat runs, keep the same image and baseline or use an immutable image reference.

```sh
docker build --build-arg CODEX_VERSION=0.174.0 -t reactor-rescue-eval:local -f evals/Dockerfile evals
docker network create --driver bridge --internal --opt com.docker.network.bridge.gateway_mode_ipv4=isolated reactor-eval-model
```

Connect a trusted local OpenAI Responses API-compatible model server or inference-only relay to that network as `eval-model`. A hosted provider requires a separately managed relay that holds the provider credential upstream and exposes only the intended inference endpoint. Keep unrelated services off the network. The runner provides no relay and passes no provider keys, GitHub tokens, host configuration, or Docker socket into the evaluation container.

Save this example as `evals/codex.local.json` and replace `MODEL_ID` and the endpoint with your model service values. The configured command runs in the container. `args` and `versionArgs` are argument arrays, and the runner sends the prompt on stdin. The example uses Docker for isolation and disables the nested Codex sandbox. Use these flags only with the runner's isolation controls. [Codex CLI reference](https://developers.openai.com/codex/cli/reference/) · [Codex provider configuration](https://developers.openai.com/codex/config-reference/)

```json
{
  "image": "reactor-rescue-eval:local",
  "command": "codex",
  "versionArgs": ["--version"],
  "args": [
    "exec", "--ephemeral", "--dangerously-bypass-approvals-and-sandbox",
    "--model", "MODEL_ID",
    "-c", "model_provider=\"eval-model\"",
    "-c", "model_providers.eval-model.name=\"Evaluation model\"",
    "-c", "model_providers.eval-model.base_url=\"http://eval-model:8080/v1\"",
    "-"
  ],
  "model": "MODEL_ID",
  "agentNetwork": "reactor-eval-model",
  "agentTimeoutMs": 300000,
  "checkerTimeoutMs": 60000
}
```

Set `model` to the model used by the command. The runner also records an explicit `--model` or `-m` argument when present. Without a known model, the field is null. The default agent network is `none`. To contact a model, supply an internal Docker bridge with isolated gateways. The runner checks those settings before starting the agent. The model service and any necessary offline test tools must be ready before starting a run.

## Evidence and exit codes

Each attempt writes an independent directory under `evals/.artifacts/` with `result.json`, available CLI version, agent and checker stdout/stderr logs, and `changes.patch` with patch diagnostics. The result uses schema version 1 and includes the task ID, baseline kind and commit or fixture archive SHA-256, agent command, configured image, reported CLI version, model, attempt, elapsed milliseconds, both exit codes, verdict, classification, and phase. A skipped or timed-out stage has a null exit code. The runner attempts a patch after agent failure or timeout and invokes the checker after a successful agent exit and evidence capture.

The patch compares the final files against the original baseline with a separate Git index, including non-ignored untracked files. It excludes Git internals and ignored new files and records binary differences without their contents. Streams and patch output are capped at 1 MiB per stream with a truncation marker. Redaction covers known secret environment values and common token, private key, authorization, and credential formats. Redaction is best-effort, so review evidence before sharing. A redacted or truncated patch can be unsuitable for applying. Keep local evidence private according to your workstation permissions and retention practices.

| Exit | Meaning |
| --- | --- |
| 0 | All selected checkers passed, or the command listed tasks or help |
| 1 | At least one agent or checker exited nonzero |
| 2 | Invocation, baseline, Docker, artifact, or cleanup error |
| 124 | A subprocess timed out |
| 130 / 143 | Interrupted by SIGINT / SIGTERM |

Across attempts, an infrastructure error takes precedence over a timeout, which takes precedence over an agent or checker failure. Agent and checker timeouts are independently configurable up to one hour. Setup and Docker operations have separate bounded waits. After each stage, the runner force-removes its container, including descendants. On normal exit, timeout, or handled interruption it also removes its named volumes and host-side baseline archive. If the daemon is unavailable or the runner is forcibly terminated, inspect leftover resources labeled `reactor-rescue.eval=true` before removing those from the interrupted run.

## Isolation limits

Containers receive a disposable named workspace volume. The host checkout, host home, credentials, and Docker API are outside that filesystem boundary. The original baseline is mounted read-only for patch generation and checking and is absent from the agent container. The checker receives the trusted script separately from the writable candidate workspace.

The runner depends on the security of the local Docker engine, trusted image, and model relay. Treat inputs as potentially visible to the model. An inference relay must restrict upstream access to model requests and constrain its spending. The runner restricts container memory, CPU and processes. Disk quotas and protection against container-runtime vulnerabilities depend on the execution host.

## Runner tests

`npm test -- scripts/run-evals.test.mjs` runs portable tests. The CI smoke test uses a prepared local `node:24-bookworm` image and sets `EVAL_TEST_IMAGE=node:24-bookworm` before invoking the same command. It runs synthetic edits and a timeout against the Docker engine. These fixtures test runner behavior and do not count as H9 tasks or H10 evidence.
