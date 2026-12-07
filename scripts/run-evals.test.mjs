import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { containerRuntime } from './eval-container.mjs';
import { processEnv, redact, runProcess } from './eval-process.mjs';
import { compareRuns, summarizeRun } from './eval-results.mjs';
import { discover, evaluate as evaluateAttempt, exitStatus } from './run-evals.mjs';

const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });
const pretendToken = 'test-fixture-credential-123';
const imageId = 'sha256:' + 'a'.repeat(64);
const harnessRevision = 'a'.repeat(40);
const evaluate = (options) => evaluateAttempt({ harnessRevision, ...options });
const config = {
  image: 'eval:test', command: 'node', model: 'test-model', versionArgs: ['--version'],
  args: ['custom-agent'], agentNetwork: 'none',
  agentTimeoutMs: 200, checkerTimeoutMs: 200,
};

let repo;
let evals;
let artifacts;

beforeEach(async () => {
  repo = await mkdtemp(join(tmpdir(), 'runner-test-'));
  evals = join(repo, 'evals');
  artifacts = join(repo, 'artifacts');
  await Promise.all([mkdir(evals), mkdir(artifacts)]);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(repo, { recursive: true, force: true });
});

async function sample(id = 'sample') {
  const directory = join(evals, id);
  const fixture = join(directory, 'fixture');
  await mkdir(fixture, { recursive: true });
  await Promise.all([
    writeFile(join(directory, 'task.md'), 'Change the greeting to hello.'),
    writeFile(join(directory, 'check.mjs'), [
      "import { readFileSync } from 'node:fs';",
      "if (readFileSync('greeting.txt', 'utf8') !== 'hello') {",
      "  console.error('expected hello'); process.exitCode = 1;",
      '}',
    ].join('\n')),
    writeFile(join(directory, 'baseline.json'), JSON.stringify({ fixture: 'fixture' })),
    writeFile(join(fixture, 'greeting.txt'), 'goodbye'),
  ]);
  return { id, directory };
}

function fakeRuntime(overrides = {}) {
  return {
    resolveImage: vi.fn(async () => imageId),
    version: vi.fn(async () => ok('test CLI 1.0\n')),
    prepare: vi.fn(async () => {}),
    agent: vi.fn(async () => ok(`agent output ${pretendToken}`)),
    patch: vi.fn(async () => ok(`+value ${pretendToken}`)),
    check: vi.fn(async () => ok('checker evidence')),
    cleanup: vi.fn(async () => {}),
    ...overrides,
  };
}

describe('runner', () => {
  it('discovers and sorts task directories, rejecting incomplete task pairs', async () => {
    await mkdir(join(evals, '.artifacts'));
    await sample('z-task');
    await sample('a-task');
    expect((await discover(evals)).map(({ id }) => id)).toEqual(['a-task', 'z-task']);
    await mkdir(join(evals, 'incomplete'));
    await writeFile(join(evals, 'incomplete', 'task.md'), 'missing checker');
    await expect(discover(evals)).rejects.toThrow('requires a regular check.mjs');
  });

  it('records an attempt and redacts evidence while using the original checker', async () => {
    vi.stubEnv('GH_TOKEN', pretendToken);
    const task = await sample();
    const checker = await readFile(join(task.directory, 'check.mjs'), 'utf8');
    const sandbox = fakeRuntime({
      agent: vi.fn(async () => {
        await writeFile(join(task.directory, 'check.mjs'), 'tampered');
        return { ...ok(pretendToken), stderr: `agent diagnostics ${pretendToken}` };
      }),
    });
    const { record, directory } = await evaluate({ repo, task, config, attempt: 2, artifacts, runtime: () => sandbox });
    expect(record, record.error).toMatchObject({
      schemaVersion: 2, taskId: 'sample', attempt: 2, baselineKind: 'fixture', imageId,
      harnessRevision,
      promptHash: expect.stringMatching(/^sha256:/), checkerHash: expect.stringMatching(/^sha256:/),
      baselineRevision: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
      agent: 'node', model: 'test-model', cliVersion: 'test CLI 1.0', durationMs: expect.any(Number),
      agentExitCode: 0, checkerExitCode: 0, verdict: 'pass', classification: 'pass',
    });
    expect(sandbox.agent).toHaveBeenCalledWith('Change the greeting to hello.');
    expect(sandbox.check).toHaveBeenCalledWith(checker);
    expect(sandbox.cleanup).toHaveBeenCalledOnce();
    expect(JSON.parse(await readFile(join(directory, 'result.json'), 'utf8'))).toEqual(record);
    for (const name of ['agent.stdout.log', 'agent.stderr.log', 'changes.patch']) {
      expect(await readFile(join(directory, name), 'utf8')).toContain('[REDACTED]');
    }
    expect(await readFile(join(directory, 'checker.stdout.log'), 'utf8')).toBe('checker evidence');
  });

  it('adds guidance only when requested and hashes the prompt delivered to the agent', async () => {
    const task = await sample();
    const checker = await readFile(join(task.directory, 'check.mjs'), 'utf8');
    await writeFile(join(task.directory, 'guidance.md'), 'Verify the deliverable before finishing.\n');
    const run = async (guidance) => {
      const sandbox = fakeRuntime();
      const { record } = await evaluate({ repo, task, config, attempt: 1, artifacts, guidance, runtime: () => sandbox });
      expect(sandbox.check).toHaveBeenCalledWith(checker);
      return { record, prompt: sandbox.agent.mock.calls[0][0] };
    };
    const baseline = await run(false);
    const guided = await run(true);
    expect(baseline.prompt).toBe('Change the greeting to hello.');
    expect(guided.prompt).toBe(baseline.prompt + '\n\n## Workflow guidance\n\nVerify the deliverable before finishing.\n');
    for (const { record, prompt } of [baseline, guided]) {
      expect(record.promptHash).toBe('sha256:' + createHash('sha256').update(prompt).digest('hex'));
    }
    for (const field of ['baselineRevision', 'checkerHash', 'settingsHash']) {
      expect(guided.record[field]).toBe(baseline.record[field]);
    }
  });

  it.each([undefined, ' \n'])('rejects absent or blank requested guidance before starting Docker (%s)', async (contents) => {
    const task = await sample();
    if (contents !== undefined) await writeFile(join(task.directory, 'guidance.md'), contents);
    const runtime = vi.fn(() => fakeRuntime());
    const { record } = await evaluate({ repo, task, config, attempt: 1, artifacts, guidance: true, runtime });
    expect(record).toMatchObject({ classification: 'infrastructure_error', phase: 'setup', error: expect.stringContaining('guidance.md') });
    expect(runtime).not.toHaveBeenCalled();
  });

  it.each([
    ['agent_failure', 'agent', { ...ok(), code: 9 }, 1],
    ['checker_failure', 'check', { ...ok(), code: 1 }, 1],
    ['missing_artifact', 'check', { ...ok('partial output'), code: 3, stderr: 'Provide submission.json' }, 2],
    ['infrastructure_error', 'agent', { ...ok(), code: null, error: 'Docker unavailable' }, 2],
    ['infrastructure_error', 'version', { ...ok(), code: 125, stderr: 'image unavailable' }, 2],
    ['timeout', 'agent', { ...ok(), code: null, timedOut: true }, 124],
    ['timeout', 'check', { ...ok(), code: null, timedOut: true }, 124],
  ])('classifies %s during %s and cleans up', async (classification, phase, result, status) => {
    const task = await sample();
    const sandbox = fakeRuntime({ [phase]: vi.fn(async () => result) });
    const { record, directory } = await evaluate({ repo, task, config, attempt: 1, artifacts, runtime: () => sandbox });
    expect(record, record.error).toMatchObject({ classification, verdict: 'fail' });
    expect(exitStatus(['pass', classification])).toBe(status);
    expect(sandbox.cleanup).toHaveBeenCalledOnce();
    if (phase === 'agent') {
      expect(record.agentExitCode).toBe(result.code);
      expect(sandbox.patch).toHaveBeenCalledOnce();
      expect(sandbox.check).not.toHaveBeenCalled();
    }
    if (phase === 'check') {
      expect(record.checkerExitCode).toBe(result.code);
      expect(await readFile(join(directory, 'checker.stderr.log'), 'utf8')).toBe(result.stderr);
      expect(await readFile(join(directory, 'checker.stdout.log'), 'utf8')).toBe(result.stdout);
    }
  });

  it('compares attempts across harness revisions and detects changed fixtures and missing observations', async () => {
    const task = await sample();
    const run = async (attempt, sandbox = fakeRuntime()) =>
      (await evaluate({ repo, task, config, attempt, artifacts, runtime: () => sandbox })).record;
    const plan = [{ taskId: task.id, attempts: 2 }];
    const first = await run(1, fakeRuntime({ check: async () => ({ ...ok(), code: 1 }) }));
    const path = join(task.directory, 'fixture', 'greeting.txt');
    await utimes(path, 10, 10);
    const later = { ...await run(1), harnessRevision: 'b'.repeat(40) };
    await writeFile(path, 'changed baseline');
    const changed = await run(2);
    const baseline = summarizeRun(plan, [first, { ...first, attempt: 2 }]);
    const subsequent = summarizeRun(plan, [later, changed]);
    expect(subsequent).toMatchObject({ complete: true, totals: { pass: 2, fail: 0 } });
    expect(baseline.tasks[0]).toMatchObject({ pass: 0, fail: 2, byClassification: { checker_failure: 2 } });
    expect(compareRuns(baseline, subsequent).attempts).toMatchObject([
      { comparable: true, changed: [], baselineClassification: 'checker_failure', subsequentClassification: 'pass' },
      { comparable: false, changed: ['baselineRevision'] },
    ]);
    expect(compareRuns(baseline, summarizeRun(plan, [later]))).toMatchObject({
      subsequentComplete: false, attempts: [{ comparable: true }, { comparable: false, subsequentClassification: null }],
    });
  });

  it('redacts credential formats and keeps surrounding evidence', () => {
    vi.stubEnv('USERPROFILE', 'C:/private-user');
    const value = redact([
      'before', 'Authorization: Basic dGVzdDpzYW1wbGU=', 'password="two words"',
      'postgres://sample:secret@db.example', 'C:/private-user/work',
      '-----BEGIN PRIVATE KEY-----\nsample bytes\n-----END PRIVATE KEY-----', 'after',
    ].join('\n'));
    expect(value).toBe([
      'before', 'Authorization: Basic [REDACTED]', 'password=[REDACTED]',
      'postgres://[REDACTED]@db.example', '[LOCAL PATH]/work', '[REDACTED PRIVATE KEY]', 'after',
    ].join('\n'));
  });

  it('reports cleanup failures even after a passing checker', async () => {
    const task = await sample();
    const sandbox = fakeRuntime({ cleanup: async () => { throw new Error('daemon unavailable'); } });
    const { record } = await evaluate({ repo, task, config, attempt: 1, artifacts, runtime: () => sandbox });
    expect(record, record.error).toMatchObject({
      classification: 'infrastructure_error', priorClassification: 'pass', verdict: 'fail',
      phase: 'cleanup', cleanupError: 'daemon unavailable',
    });
  });

  it('records a missing evidence file and still saves the other checker stream', async () => {
    const task = await sample();
    const sandbox = fakeRuntime({
      check: async () => {
        const [attempt] = await readdir(artifacts);
        await mkdir(join(artifacts, attempt, 'checker.stdout.log'));
        return { ...ok('checker output'), stderr: 'checker diagnostic' };
      },
    });
    const { record, directory } = await evaluate({ repo, task, config, attempt: 1, artifacts, runtime: () => sandbox });
    expect(record).toMatchObject({
      verdict: 'fail', classification: 'missing_artifact', phase: 'checker', checkerExitCode: 0,
      error: expect.stringContaining('Could not write checker.stdout.log'),
    });
    expect(record.evidence).not.toContain('checker.stdout.log');
    expect(record.evidence).toContain('checker.stderr.log');
    expect(await readFile(join(directory, 'checker.stderr.log'), 'utf8')).toBe('checker diagnostic');
  });

  it('uses the pinned commit instead of dirty files when preparing a revision archive', async () => {
    const task = await sample();
    const run = async (command, args) => {
      const result = await runProcess(command, args, { cwd: repo, timeout: 5000 });
      expect(result.code, result.stderr).toBe(0);
      return result.stdout.trim();
    };
    await run('git', ['init', '-q']);
    await writeFile(join(repo, 'tracked.txt'), 'committed\n');
    await run('git', ['add', '--', 'tracked.txt']);
    await run('git', ['-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-qm', 'baseline']);
    const revision = await run('git', ['rev-parse', 'HEAD']);
    await writeFile(join(task.directory, 'baseline.json'), JSON.stringify({ revision }));
    await writeFile(join(repo, 'tracked.txt'), 'dirty');
    await writeFile(join(repo, 'untracked.txt'), 'outside archive');
    const sandbox = fakeRuntime({
      prepare: async (input, otherInput) => {
        for (const fd of [input, otherInput]) {
          const archive = await runProcess(process.execPath, ['-e',
            "process.stdout.write(require('node:fs').readFileSync(0))"], { input: fd, timeout: 5000 });
          expect(archive.stdout).toContain('committed');
          expect(archive.stdout).not.toMatch(/untracked\.txt|dirty/);
        }
      },
    });
    const { record } = await evaluate({ repo, task, config, attempt: 1, artifacts, runtime: () => sandbox });
    expect(record).toMatchObject({ baselineKind: 'revision', baselineRevision: revision, classification: 'pass' });
    expect(await readFile(join(repo, 'tracked.txt'), 'utf8')).toBe('dirty');
  });
});

describe('subprocess isolation', () => {
  it('omits GitHub, model provider, and other privileged env vars', () => {
    for (const name of ['GH_TOKEN', 'GITHUB_TOKEN', 'AWS_PROFILE', 'GIT_ASKPASS', 'GH_CONFIG_DIR', 'OPENAI_API_KEY']) {
      vi.stubEnv(name, pretendToken);
    }
    for (const name of ['GH_TOKEN', 'GITHUB_TOKEN', 'AWS_PROFILE', 'GIT_ASKPASS', 'GH_CONFIG_DIR', 'OPENAI_API_KEY']) {
      expect(processEnv()).not.toHaveProperty(name);
    }
  });

  it('rejects a network with public egress before creating the agent container', async () => {
    const run = vi.fn(async () => ok(JSON.stringify([{ Id: 'a'.repeat(64), Driver: 'bridge', Internal: false }])));
    const sandbox = containerRuntime({ ...config, agentNetwork: 'bridge' }, 'empty-config', undefined, run);
    await expect(sandbox.agent('prompt')).rejects.toThrow('must be an internal Docker bridge');
    expect(run).toHaveBeenCalledOnce();
  });

  it('bounds actual subprocess execution', async () => {
    const result = await runProcess(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { timeout: 400 });
    expect(result).toMatchObject({ timedOut: true, code: null });
  });

  it('uses distinct named volumes, never bind mounts, and force-removes timed-out containers', async () => {
    const run = vi.fn(async (_command, args) => {
      if (args[2] === 'inspect') return ok(JSON.stringify({ Status: 'exited', ExitCode: 0 }));
      if (args[2] === 'start' && args.at(-1).endsWith('-4')) {
        return { ...ok(), code: null, timedOut: true };
      }
      return ok();
    });
    const sandbox = containerRuntime(config, 'empty-config', undefined, run);
    await sandbox.prepare(10, 11);
    expect((await sandbox.agent('prompt')).timedOut).toBe(true);
    await sandbox.check('trusted checker');
    await sandbox.cleanup();
    const calls = run.mock.calls.map(([, args, options]) => ({ args: args.slice(2), options }));
    const created = calls.filter(({ args }) => args[0] === 'create');
    expect(created).toHaveLength(5);
    expect(created.every(({ args }) => args.includes('none') &&
      args.includes('no-new-privileges') && args.every((arg) => !arg.includes('type=bind')))).toBe(true);
    const mounts = created.slice(0, 2).map(({ args }) => args.find((arg) => arg.startsWith('type=volume')));
    expect(mounts[0]).not.toBe(mounts[1]);
    expect(created[3].args).toContain(mounts[1]);
    expect(created[3].args).not.toContain(mounts[0]);
    expect(created[4].args).toContain(mounts[0].replace('target=/workspace', 'target=/baseline') + ',readonly');
    expect(calls.some(({ args, options }) => args[0] === 'start' && options.input === 'trusted checker')).toBe(true);
    expect(calls.filter(({ args }) => args[0] === 'rm' && args[1] === '-f')).toHaveLength(5);
    expect(calls.filter(({ args }) => args[0] === 'volume' && args[1] === 'rm')).toHaveLength(2);
  });
});

// Optional real-engine smoke with a local image containing Node 24, Git, and tar.
it.skipIf(!process.env.EVAL_TEST_IMAGE)('isolates and checks real container edits and cleans timed-out descendants', async () => {
  const task = await sample();
  const image = process.env.EVAL_TEST_IMAGE;
  const smoke = {
    ...config, image, model: null, agentTimeoutMs: 10_000, checkerTimeoutMs: 10_000,
    args: ['-e', [
      "const fs = require('node:fs');",
      "if (process.env.GH_TOKEN || fs.existsSync('/var/run/docker.sock')) process.exit(3);",
      "fs.writeFileSync('check.mjs', 'process.exit(0)');",
    ].join('\n')],
  };
  vi.stubEnv('GH_TOKEN', pretendToken);
  const unchanged = await evaluate({ repo, task, config: smoke, attempt: 1, artifacts });
  expect(unchanged.record).toMatchObject({ classification: 'checker_failure', agentExitCode: 0, checkerExitCode: 1 });
  await writeFile(join(task.directory, 'guidance.md'), 'Verify the deliverable before finishing.');
  const fixed = await evaluate({
    repo, task, config: { ...smoke, args: ['-e', [
      "const fs = require('node:fs');",
      "const prompt = fs.readFileSync(0, 'utf8');",
      "if (prompt !== 'Change the greeting to hello.\\n\\n## Workflow guidance\\n\\nVerify the deliverable before finishing.\\n') process.exit(3);",
      "if (fs.existsSync('guidance.md') || fs.existsSync('check.mjs')) process.exit(4);",
      "fs.writeFileSync('greeting.txt', 'hello');",
    ].join('\n')] },
    attempt: 2, artifacts, guidance: true,
  });
  expect(fixed.record).toMatchObject({ classification: 'pass' });
  expect(await readFile(join(fixed.directory, 'changes.patch'), 'utf8')).toContain('+hello');
  const timed = await evaluate({
    repo, task, config: { ...smoke, args: ['-e',
      "require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)']); setInterval(()=>{},1000)"],
    agentTimeoutMs: 1000 },
    attempt: 3, artifacts,
  });
  expect(timed.record).toMatchObject({ classification: 'timeout', agentExitCode: null });
  expect(timed.record).not.toHaveProperty('cleanupError');
  expect(await readFile(join(task.directory, 'fixture', 'greeting.txt'), 'utf8')).toBe('goodbye');
  expect(await readdir(artifacts)).toHaveLength(3);
}, 120_000);
