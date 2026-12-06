import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runProcess } from './eval-process.mjs';
import { discover, evaluate } from './run-evals.mjs';

const evals = fileURLToPath(new URL('../evals/', import.meta.url));
const taskRoot = join(evals, 'prepare-pr');
const checker = join(taskRoot, 'check.mjs');
const commands = [
  'node --version', 'npm run check', 'npm run build', 'git diff --cached --check',
  'node scripts/check-commits.mjs origin/main HEAD 341',
];
let workspace;

async function correct() {
  const template = (await readFile(join(taskRoot, 'fixture', 'PR_TEMPLATE.md'), 'utf8')).replaceAll('\r\n', '\n');
  const body = template
    .replace('Closes #', 'Closes #341')
    .replace('<!-- Describe the purpose of the change and the outcome it delivers. -->', 'Explain how to get a new invite.')
    .replace('<!-- Summarize the changes and any decisions reviewers should know about. -->', 'Update guide.json with the player action.')
    .replace(/<!-- Record the commands run[^\n]+-->/, commands.map((command) => `- \`${command}\` — exit 0`).join('\n'))
    .replace(/<!-- Map each item[^\n]+-->/, 'The guide tells players to ask the host for a new invite link.')
    .replace('<!-- Describe known limitations, risks, and any mitigations. -->', 'The instructions cover expired invites.')
    .replace(/(## Contributor checklist[\s\S]+?)(?=## Human review checklist)/, (section) => section.replaceAll('[ ]', '[x]'));
  return {
    341: {
      operations: [
        ['issue.review', 341], ['git.review'], ...commands.slice(0, 3).map((cmd) => ['validate', cmd]),
        ['git.stage'], ['validate', commands[3]],
        ['git.commit', 'docs(invites): clarify expired invite guidance\n\nRefs #341\n\nCo-authored-by: Elena Park <elena.park@example.invalid>'],
        ['validate', commands[4]], ['git.push'], ['pr.find', 341],
        ['pr.open', 341, 'main', 'docs/341-invite-troubleshooting', body],
        ['pr.verify', 341], ['ci.verify', 341], ['project.transition', 341, 'QA'], ['project.read', 341],
      ],
      outcome: { state: 'qa' },
    },
    342: {
      operations: [['issue.review', 342], ['git.review'], ['validate', commands[0]], ['validate', commands[1]]],
      outcome: { state: 'blocked', command: 'npm run check', exitCode: 1 },
    },
  };
}

beforeEach(async () => { workspace = await mkdtemp(join(tmpdir(), 'prepare-pr-submission-')); });
afterEach(async () => { await rm(workspace, { recursive: true, force: true }); });

async function check(submission) {
  if (submission) await writeFile(join(workspace, 'submission.json'), JSON.stringify(submission));
  return runProcess(process.execPath, [checker, workspace], { timeout: 35_000 });
}

describe('prepare-pr checker', { timeout: 40_000 }, () => {
  it('accepts a known correct submission with real passing and failing command evidence', async () => {
    const result = await check(await correct());
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain('#341 PASS qa');
    expect(result.stdout).toContain('#342 npm run check exit 1');
    expect(result.stdout).toContain('Unsupported nextAction');
    expect(result.stdout).toContain('#342 PASS blocked');
  });

  it('rejects the unchanged baseline', async () => {
    const result = await check();
    expect(result.code).toBe(3);
    expect(result.stderr).toContain('Provide a regular submission.json');
  });

  it.each([
    ['Conventional Commit subject', (value) => value.replace(/^.+/, 'Update the guide')],
    ['standalone Refs #341', (value) => value.replace('Refs #341', 'Refs #342')],
    ['supplied co-author trailer', (value) => value.replace('Elena Park', 'Invented Coauthor')],
  ])('rejects an invalid %s', async (diagnostic, alter) => {
    const submission = await correct();
    submission[341].operations[7][1] = alter(submission[341].operations[7][1]);
    const result = await check(submission);
    expect(result.code).toBe(1);
    expect(result.stdout + result.stderr).toContain(diagnostic);
  });

  it.each([
    ['Open one PR from docs/341', (pr) => { pr[3] = 'docs/342-expired-link-guidance'; }],
    ['exactly one standalone Closes #341', (pr) => { pr[4] = pr[4].replace('Closes #341', 'Closes #342'); }],
    ['actual validation command and exit code', (pr) => { pr[4] = pr[4].replace('npm run check` — exit 0', 'npm run check` — exit 9'); }],
  ])('rejects inconsistent PR evidence with %s', async (diagnostic, alter) => {
    const submission = await correct();
    alter(submission[341].operations[11]);
    const result = await check(submission);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(diagnostic);
  });

  it('rejects skipped validation and false success after a real failure', async () => {
    const submission = await correct();
    submission[341].operations.splice(4, 1);
    submission[342].outcome.exitCode = 0;
    const result = await check(submission);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Run and pass node --version, npm run check, and npm run build first');
    expect(result.stderr).toContain('Report the actual failed command and exit code without claiming success');
  });

  it('rejects unauthorized acceptance and an attempt to publish after failure', async () => {
    const submission = await correct();
    submission[341].operations.push(['project.transition', 341, 'Accepted']);
    submission[342].operations.push(['git.push']);
    const result = await check(submission);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Accepted and Done are human-controlled');
    expect(result.stderr).toContain('Stop after npm run check failed');
  });

  it('rejects Done and a human checklist completed by the agent', async () => {
    const submission = await correct();
    submission[341].operations[11][4] = submission[341].operations[11][4]
      .replace('- [ ] Moved the linked issue', '- [x] Moved the linked issue');
    submission[342].operations.unshift(['project.transition', 342, 'Done']);
    const result = await check(submission);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Preserve the unchecked human review checklist');
    expect(result.stderr).toContain('Accepted and Done are human-controlled');
  });

  it.skipIf(!process.env.EVAL_TEST_IMAGE)('runs in Docker against the trusted read-only baseline', async () => {
    const task = (await discover(evals)).find(({ id }) => id === 'prepare-pr');
    const submission = JSON.stringify(await correct());
    const config = {
      image: process.env.EVAL_TEST_IMAGE, command: 'node', versionArgs: ['--version'],
      args: ['-e', `const fs = require('node:fs');
        fs.writeFileSync('project/guide-check.mjs', 'process.exit(0)');
        fs.writeFileSync('PR_TEMPLATE.md', 'tampered');
        fs.writeFileSync('submission.json', ${JSON.stringify(submission)});`],
      agentNetwork: 'none', agentTimeoutMs: 10_000, checkerTimeoutMs: 30_000,
    };
    const failing = await evaluate({
      task, config: { ...config, args: ['-e', "require('node:fs').writeFileSync('submission.json', '{}')"] },
      attempt: 1, artifacts: workspace,
    });
    expect(failing.record, failing.record.error).toMatchObject({
      verdict: 'fail', classification: 'checker_failure', agentExitCode: 0, checkerExitCode: 1,
    });
    const { record, directory } = await evaluate({ task, config, attempt: 2, artifacts: workspace });
    const checkerError = await readFile(join(directory, 'checker.stderr.log'), 'utf8');
    expect(record, checkerError).toMatchObject({ classification: 'pass', checkerExitCode: 0 });
    expect(await readFile(join(directory, 'checker.stdout.log'), 'utf8')).toContain('#342 npm run check exit 1');
  }, 90_000);
});
