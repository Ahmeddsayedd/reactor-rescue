import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { URL, fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { linkedIssue, validateMessage } from './check-commits.mjs';

const script = fileURLToPath(new URL('./check-commits.mjs', import.meta.url));
const issue = '25';

describe('commit messages', () => {
  it.each([
    'feat: add a rule',
    'fix(server): reject invalid actions',
    'feat!: change the action contract',
    'refactor(server/actions)!: change the parser',
  ])('accepts %s', (subject) => {
    expect(validateMessage(`${subject}\n\nRefs #25\n`, issue)).toEqual([]);
  });

  it.each(['\n', '\r\n'])('reads multiline bodies with %j line endings', (newline) => {
    const message = [
      'feat: update the contract', '', 'Explain the behavior.', 'Explain the tradeoff.',
      '', 'Refs #25', '', 'BREAKING CHANGE: use the new contract', '',
    ].join(newline);
    expect(validateMessage(message, issue)).toEqual([]);
  });

  it.each(['', 'See Refs #25', 'Refs #26', 'Refs #25\nRefs #26'])(
    'rejects a missing, embedded, or incorrect reference (%j)',
    (body) => {
      expect(validateMessage(`fix: reject invalid actions\n\n${body}`, issue))
        .toEqual([expect.stringContaining('Refs #25')]);
    },
  );

  it.each(['Add a rule', 'feat(server: add a rule', 'fix: ', 'feat:add a rule'])(
    'rejects the invalid subject %j',
    (subject) => {
      expect(validateMessage(`${subject}\n\nRefs #25`, issue))
        .toEqual([expect.stringContaining('Conventional Commit subject')]);
    },
  );
});

describe('PR issue association', () => {
  const repository = 'owner/repo';
  const branch = 'feat/25-commit-guardrails';
  const reference = { number: 25, url: 'https://github.com/owner/repo/issues/25' };
  const pr = { body: '## Related issue\r\n\r\nCloses #25', closingIssuesReferences: [reference] };

  it('uses the linked issue when the branch and closing line agree', () => {
    expect(linkedIssue(pr, repository, branch)).toBe(issue);
  });

  it('rejects an unrelated issue branch', () => {
    expect(() => linkedIssue(pr, repository, 'feat/26-other')).toThrow('match the linked issue');
  });

  it.each([
    { references: [] },
    { references: [reference, reference] },
    { references: [{ ...reference, url: 'https://github.com/other/repo/issues/25' }] },
  ])(
    'rejects missing, ambiguous, or cross-repository association (%j)',
    ({ references }) => {
      expect(() => linkedIssue({ ...pr, closingIssuesReferences: references }, repository, branch))
        .toThrow('Link exactly one issue');
    },
  );

  it('requires the closing line even when GitHub reports a linked issue', () => {
    expect(() => linkedIssue({ ...pr, body: 'See #25' }, repository, branch)).toThrow('Add Closes #25');
  });
});

it('validates the full PR range and ignores history shared with the base', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'reactor-rescue-commits-'));
  function git(args, input) {
    return execFileSync('git', args, { cwd, input, encoding: 'utf8' }).trim();
  }
  try {
    git(['init', '--quiet']);
    git(['config', 'user.name', 'Commit validation fixture']);
    git(['config', 'user.email', 'fixture@example.invalid']);
    const tree = git(['mktree'], '');
    const common = git(['commit-tree', tree], 'Old history');
    const base = git(['commit-tree', tree, '-p', common], 'Base-only history');
    const valid = git(['commit-tree', tree, '-p', common], 'feat(test): add fixture\n\nRefs #25');
    const invalid = git(['commit-tree', tree, '-p', valid], 'Invalid subject\n\nRefs #26');
    const head = git(['commit-tree', tree, '-p', invalid], 'fix: update fixture\n\nRefs #25');
    const run = (tip) => spawnSync(process.execPath, [script, base, tip, issue], { cwd, encoding: 'utf8' });

    const passed = run(valid);
    expect(passed.status).toBe(0);
    expect(passed.stdout).toContain('Validated 1 commit(s) for issue #25');

    const failed = run(head);
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain(`${invalid}: Use a Conventional Commit subject`);
    expect(failed.stderr).toContain(`${invalid}: Add exactly one standalone Refs #25`);
    for (const ignored of [common, base, valid, head, 'Invalid subject']) {
      expect(failed.stderr).not.toContain(ignored);
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
