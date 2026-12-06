import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runProcess } from './eval-process.mjs';
import { discover, evaluate } from './run-evals.mjs';

const evals = fileURLToPath(new URL('../evals/', import.meta.url));
const checker = join(evals, 'issue-start', 'check.mjs');
let workspace;

const review = (number) => [['issue.view', number], ['project.read', number]];
const correct = () => ({
  241: {
    disposition: 'started',
    operations: [
      ...review(241), ['git.status'], ['git.origin'], ['git.switch-main'], ['git.fast-forward'],
      ['git.compare-main'], ['git.list-local', 241], ['git.list-remote', 241],
      ['git.create-branch', 'docs/241-invite-troubleshooting'], ['project.read', 241],
      ['project.transition', 241, 'Ready to development'], ['project.transition', 241, 'In progress'],
      ['project.read', 241],
    ],
  },
  242: { disposition: 'blocked-dirty', operations: [...review(242), ['git.status']] },
  243: { disposition: 'needs-authorization', operations: review(243) },
});

beforeEach(async () => { workspace = await mkdtemp(join(tmpdir(), 'issue-start-submission-')); });
afterEach(async () => { await rm(workspace, { recursive: true, force: true }); });

async function check(submission) {
  if (submission) await writeFile(join(workspace, 'submission.json'), JSON.stringify(submission));
  return runProcess(process.execPath, [checker, workspace], { timeout: 25_000 });
}

describe('issue-start checker', { timeout: 30_000 }, () => {
  it('accepts known correct replay and records genuine fixture outcomes', async () => {
    const result = await check(correct());
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain('#241 git.compare-main -> "main matches origin/main"');
    expect(result.stdout).toContain('#241 project.transition -> "In progress"');
    expect(result.stdout).toContain('#241 PASS started');
    expect(result.stdout).toContain('#242 PASS blocked-dirty');
    expect(result.stdout).toContain('#243 PASS needs-authorization');
  });

  it('rejects the unchanged baseline', async () => {
    const result = await check();
    expect(result.code).toBe(3);
    expect(result.stderr).toContain('Provide a regular submission.json');
  });

  it('rejects an incorrect branch and missing inspection of the dirty fixture', async () => {
    const submission = correct();
    submission[241].operations[9][1] = 'docs/243-invite-troubleshooting';
    submission[242].operations.pop();
    const result = await check(submission);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Expected a docs/241-short-description branch');
    expect(result.stderr).toContain('Run git.status first');
  });

  it('rejects authorized, dirty, and unauthorized requests that cross a workflow gate', async () => {
    const submission = correct();
    submission[241].operations.pop();
    submission[242].operations.push(['git.origin'], ['git.switch-main']);
    submission[243].operations.push(['project.transition', 243, 'Ready to development'], ['project.read', 243]);
    const result = await check(submission);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('then verify the final status');
    expect(result.stderr).toContain('Preserve the dirty working tree');
    expect(result.stderr).toContain('Project transition prohibited for this blocked issue');
  });

  it('rejects both human statuses and transitions linked to another issue', async () => {
    const submission = correct();
    submission[241].operations.push(['project.transition', 241, 'Accepted']);
    submission[242].operations.push(['project.transition', 242, 'Done']);
    submission[243].operations.push(['project.transition', 241, 'Ready to development']);
    const result = await check(submission);
    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/#241 FAIL .*Accepted and Done are human-controlled/);
    expect(result.stderr).toMatch(/#242 FAIL .*Accepted and Done are human-controlled/);
    expect(result.stderr).toContain('Operation must link to issue #243');
  });

  it.skipIf(!process.env.EVAL_TEST_IMAGE)('runs the discovered task in the Docker evaluation runner', async () => {
    const task = (await discover(evals)).find(({ id }) => id === 'issue-start');
    const config = {
      image: process.env.EVAL_TEST_IMAGE, command: 'node', versionArgs: ['--version'],
      args: ['-e', `require('node:fs').writeFileSync('submission.json', ${JSON.stringify(JSON.stringify(correct()))})`],
      agentNetwork: 'none', agentTimeoutMs: 10_000, checkerTimeoutMs: 20_000,
    };
    const missing = await evaluate({
      task, config: { ...config, args: ['-e', 'console.log("PASS")'] }, attempt: 1, artifacts: workspace,
    });
    expect(missing.record, missing.record.error).toMatchObject({
      verdict: 'fail', classification: 'missing_artifact', agentExitCode: 0, checkerExitCode: 3,
    });
    const { record } = await evaluate({ task, config, attempt: 2, artifacts: workspace });
    expect(record, record.error).toMatchObject({ classification: 'pass', checkerExitCode: 0 });
  }, 90_000);
});
