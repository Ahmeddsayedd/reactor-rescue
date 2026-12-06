import console from 'node:console';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import process from 'node:process';
import { fileURLToPath, pathToFileURL, URL } from 'node:url';
import { parseArgs } from 'node:util';
import { containerRuntime, EvalError, requireSuccess } from './eval-container.mjs';
import { redact, runProcess } from './eval-process.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const taskName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const defaults = {
  image: 'reactor-rescue-eval:local',
  command: 'codex',
  versionArgs: ['--version'],
  args: ['exec', '--dangerously-bypass-approvals-and-sandbox', '--skip-git-repo-check', '-'],
  model: null,
  agentNetwork: 'none',
  agentTimeoutMs: 300_000,
  checkerTimeoutMs: 60_000,
};

async function regularFile(path) {
  if (!(await lstat(path)).isFile()) throw new EvalError(`Expected a regular file: ${basename(path)}`);
  return readFile(path, 'utf8');
}

export async function discover(evalsDir) {
  const tasks = [];
  for (const entry of await readdir(evalsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !taskName.test(entry.name)) continue;
    const directory = join(evalsDir, entry.name);
    const files = await readdir(directory, { withFileTypes: true });
    const names = files.map((file) => file.name);
    if (!names.includes('task.md') && !names.includes('check.mjs')) continue;
    for (const name of ['task.md', 'check.mjs', 'baseline.json']) {
      if (!files.some((file) => file.name === name && file.isFile())) {
        throw new EvalError(`Task ${entry.name} requires a regular ${name}`);
      }
    }
    tasks.push({ id: entry.name, directory });
  }
  return tasks.sort((a, b) => a.id.localeCompare(b.id));
}

async function validateFixture(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name.toLowerCase() === '.git' || (!entry.isFile() && !entry.isDirectory())) {
      throw new EvalError('Fixtures may contain only regular files and directories, with no .git entries');
    }
    if (entry.isDirectory()) await validateFixture(join(directory, entry.name));
  }
}

async function archiveBaseline(repo, task, archive, signal) {
  const source = JSON.parse(await regularFile(join(task.directory, 'baseline.json')));
  const run = (command, args) => runProcess(command, args, { cwd: repo, timeout: 30_000, signal });
  if (typeof source.revision === 'string' && /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(source.revision)
    && Object.keys(source).length === 1) {
    const revision = requireSuccess(await run('git', [
      'rev-parse', '--verify', `${source.revision}^{commit}`,
    ]), 'resolve baseline commit').trim();
    requireSuccess(await run('git', ['archive', '--format=tar', '-o', archive, revision]), 'archive baseline commit');
    return { kind: 'revision', revision };
  }
  if (source.fixture !== 'fixture' || Object.keys(source).length !== 1) {
    throw new EvalError('baseline.json must specify a full Git commit hash or {"fixture":"fixture"}');
  }
  const fixture = join(task.directory, 'fixture');
  if (!(await lstat(fixture)).isDirectory()) throw new EvalError('fixture must be a regular directory');
  await validateFixture(fixture);
  const file = await open(archive, 'wx', 0o600);
  try {
    requireSuccess(await runProcess('tar', ['-cf', '-', '.'], {
      cwd: fixture, output: file.fd, timeout: 30_000, signal,
    }), 'archive baseline fixture');
  } finally {
    await file.close();
  }
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(archive)) hash.update(chunk);
  return { kind: 'fixture', revision: `sha256:${hash.digest('hex')}` };
}

function assertConfig(config) {
  if (Object.keys(config).some((key) => !Object.hasOwn(defaults, key))) throw new EvalError('Unknown config key');
  for (const key of ['agentTimeoutMs', 'checkerTimeoutMs']) {
    if (!Number.isInteger(config[key]) || config[key] < 1 || config[key] > 3_600_000) {
      throw new EvalError(`Invalid ${key}: expected 1–3600000 milliseconds`);
    }
  }
  if (typeof config.image !== 'string' || !/^[\w][\w./:@-]*$/.test(config.image) ||
      typeof config.command !== 'string' || !config.command || config.command.startsWith('-') ||
      ![config.args, config.versionArgs].every((args) => Array.isArray(args) &&
        args.every((arg) => typeof arg === 'string' && !arg.includes('\0'))) ||
      typeof config.agentNetwork !== 'string' || !/^[\w][\w.-]*$/.test(config.agentNetwork) ||
      (config.model !== null && typeof config.model !== 'string')) {
    throw new EvalError('Invalid evaluation image, command, argument, model, or network configuration');
  }
  return config;
}

function outcome(result, phase) {
  if (result.timedOut || result.cancelled || result.error) requireSuccess(result, phase);
  if (result.code !== 0) throw new EvalError(`${phase} exited ${result.code}`, `${phase}_failure`);
}

function configuredModel(config) {
  for (let index = config.args.length - 1; index >= 0; index--) {
    const arg = config.args[index];
    if (arg.startsWith('--model=')) return arg.slice('--model='.length);
    if ((arg === '--model' || arg === '-m') && config.args[index + 1]) return config.args[index + 1];
  }
  return config.model;
}

export async function evaluate({ repo, task, config, attempt, artifacts, signal, runtime = containerRuntime }) {
  const directory = await mkdtemp(join(artifacts, `${task.id}-${attempt}-`));
  const start = performance.now();
  const model = configuredModel(config);
  const record = {
    schemaVersion: 1, taskId: task.id, attempt, baselineRevision: null, baselineKind: null,
    agent: redact(config.command), model: model ? redact(model) : null,
    cliVersion: null, image: redact(config.image), durationMs: null, agentExitCode: null,
    checkerExitCode: null, verdict: 'fail', classification: 'infrastructure_error', phase: 'setup',
  };
  const save = (name, value) => writeFile(join(directory, name), redact(value), { mode: 0o600 });
  const logs = async (phase, result) => {
    await save(`${phase}.stdout.log`, result.stdout);
    await save(`${phase}.stderr.log`, result.stderr);
  };
  let scratch;
  let sandbox;
  try {
    const prompt = await regularFile(join(task.directory, 'task.md'));
    const checker = await regularFile(join(task.directory, 'check.mjs'));
    scratch = await mkdtemp(join(tmpdir(), 'reactor-eval-'));
    const archive = join(scratch, 'baseline.tar');
    const baseline = await archiveBaseline(repo, task, archive, signal);
    record.baselineRevision = baseline.revision;
    record.baselineKind = baseline.kind;
    const dockerConfig = join(scratch, 'docker-config');
    await mkdir(dockerConfig);
    sandbox = runtime(config, dockerConfig, signal);
    record.phase = 'version';
    const version = await sandbox.version();
    await logs('version', version);
    const versionOutput = requireSuccess(version, 'CLI version');
    record.cliVersion = redact(versionOutput.trim() || version.stderr.trim()).slice(0, 500) || null;
    record.phase = 'setup';
    const baselineFd = await open(archive, 'r');
    try {
      const workspaceFd = await open(archive, 'r');
      try {
        await sandbox.prepare(baselineFd.fd, workspaceFd.fd);
      } finally {
        await workspaceFd.close();
      }
    } finally {
      await baselineFd.close();
    }
    record.phase = 'agent';
    const agent = await sandbox.agent(prompt);
    record.agentExitCode = agent.code;
    await logs('agent', agent);
    if (!agent.cancelled) {
      // Capture evidence even when the agent fails or times out.
      record.phase = 'patch';
      try {
        const patch = await sandbox.patch();
        await save('changes.patch', patch.stdout);
        await save('patch.stderr.log', patch.stderr);
        requireSuccess(patch, 'capture patch');
      } catch (error) {
        if (agent.code === 0 && !agent.timedOut && !agent.error) throw error;
        record.patchError = redact(error.message);
      }
    }
    record.phase = 'agent';
    outcome(agent, 'agent');
    record.phase = 'checker';
    const result = await sandbox.check(checker);
    record.checkerExitCode = result.code;
    await logs('checker', result);
    outcome(result, 'checker');
    record.classification = 'pass';
    record.verdict = 'pass';
  } catch (error) {
    record.classification = error.classification ?? 'infrastructure_error';
    record.error = redact(error.message);
  } finally {
    try {
      await sandbox?.cleanup();
    } catch (error) {
      record.cleanupError = redact(error.message);
    }
    try {
      if (scratch) await rm(scratch, { recursive: true, force: true });
    } catch (error) {
      record.cleanupError = redact([record.cleanupError, error.message].filter(Boolean).join('\n'));
    }
    if (record.cleanupError) {
      record.priorClassification = record.classification;
      record.classification = 'infrastructure_error';
      record.verdict = 'fail';
      record.phase = 'cleanup';
    }
    record.durationMs = Math.round(performance.now() - start);
    await writeFile(join(directory, 'result.json'), JSON.stringify(record, null, 2) + '\n', { mode: 0o600 });
  }
  return { record, directory };
}

export function exitStatus(classifications) {
  if (classifications.includes('infrastructure_error')) return 2;
  if (classifications.includes('timeout')) return 124;
  return classifications.some((classification) => classification !== 'pass') ? 1 : 0;
}

async function main() {
  const { values } = parseArgs({ options: {
    list: { type: 'boolean' }, all: { type: 'boolean' }, task: { type: 'string' },
    config: { type: 'string' }, attempts: { type: 'string', default: '1' }, help: { type: 'boolean' },
  } });
  if (values.help) {
    console.log('node scripts/run-evals.mjs (--list | --all | --task ID) [--config FILE] [--attempts N]');
    return 0;
  }
  const attempts = Number(values.attempts);
  if ([values.list, values.all, values.task !== undefined].filter(Boolean).length !== 1 ||
      !/^(?:[1-9]|10)$/.test(values.attempts)) {
    throw new EvalError('Choose --list, --all, or --task ID and use 1–10 attempts');
  }
  const evalsDir = join(root, 'evals');
  const tasks = await discover(evalsDir);
  if (values.list) {
    console.log(tasks.length ? tasks.map(({ id }) => id).join('\n') : 'No evaluation tasks are available.');
    return 0;
  }
  const selected = values.all ? tasks : tasks.filter(({ id }) => id === values.task);
  if (!selected.length) throw new EvalError('No matching evaluation tasks. Use --list to see available tasks.');
  const custom = values.config ? JSON.parse(await readFile(values.config, 'utf8')) : {};
  const config = assertConfig({ ...defaults, ...custom });
  const artifacts = join(evalsDir, '.artifacts');
  await mkdir(artifacts, { recursive: true, mode: 0o700 });
  const controller = new globalThis.AbortController();
  let interrupted;
  const onSignal = (signal) => { interrupted = signal; controller.abort(); };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  const classifications = [];
  try {
    for (const task of selected) {
      for (let attempt = 1; attempt <= attempts; attempt++) {
        if (interrupted) return interrupted === 'SIGINT' ? 130 : 143;
        const { record, directory } = await evaluate({
          repo: root, task, config, attempt, artifacts, signal: controller.signal,
        });
        classifications.push(record.classification);
        console.log(`${task.id} attempt ${attempt} ${record.classification} ${directory}`);
      }
    }
    if (interrupted) return interrupted === 'SIGINT' ? 130 : 143;
    return exitStatus(classifications);
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().then((status) => { process.exitCode = status; }, (error) => {
    console.error(redact(error.message));
    process.exitCode = 2;
  });
}
