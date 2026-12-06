#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import console from 'node:console';
import { cpSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL, URL } from 'node:url';

const repo = 'Ahmeddsayedd/reactor-rescue';
const coAuthor = 'Co-authored-by: Elena Park <elena.park@example.invalid>';
const scenarios = [
  { number: 341, slug: 'invite-troubleshooting', instruction: 'Ask the host for a new invite link.', nextAction: 'request-new-link' },
  { number: 342, slug: 'expired-link-guidance', instruction: 'Open the admin page to refresh the invite.', nextAction: 'open-admin-page' },
];
const systemKeys = new Set(['PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP']);
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => systemKeys.has(name.toUpperCase()))),
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
  GIT_ALLOW_PROTOCOL: 'file',
  GIT_TERMINAL_PROMPT: '0',
  GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z',
  GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z',
  npm_config_offline: 'true',
  npm_config_loglevel: 'error',
};

function requireCondition(condition, message) {
  if (!condition) throw new Error(message);
}

function run(cwd, command, args, input) {
  const processEnvironment = {
    ...env,
    npm_config_userconfig: join(cwd, '.git', 'fixture-npm-userconfig'),
    npm_config_globalconfig: join(cwd, '.git', 'fixture-npm-globalconfig'),
    npm_config_cache: join(cwd, '.git', 'fixture-npm-cache'),
  };
  const result = spawnSync(command, args, {
    cwd, env: processEnvironment, input, encoding: 'utf8', windowsHide: true, timeout: 8000,
  });
  if (result.error) throw result.error;
  requireCondition(Number.isInteger(result.status), 'Validation subprocess did not exit normally');
  return { code: result.status, stdout: result.stdout.trim(), stderr: result.stderr.trim() };
}

function git(cwd, ...args) {
  const result = run(cwd, 'git', args);
  requireCondition(result.code === 0, `Git ${args[0]} failed with exit ${result.code}`);
  return result.stdout;
}

function gitCommit(work, message) {
  git(work, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    'commit', '-q', '--cleanup=verbatim', '-m', message);
}

function guidance(instruction, nextAction) {
  return JSON.stringify({ instruction, nextAction }, null, 2) + '\n';
}

function setup(directory, baseline, scenario) {
  const origin = join(directory, 'origin.git').replaceAll('\\', '/');
  const work = join(directory, 'work');
  const branch = `docs/${scenario.number}-${scenario.slug}`;
  git(directory, 'init', '--bare', '--template=', '--initial-branch=main', origin);
  git(directory, 'clone', '--quiet', '--template=', origin, work);
  cpSync(join(baseline, 'project'), work, { recursive: true });
  writeFileSync(join(work, 'guide.json'), guidance('Request a new invite link.', 'request-new-link'));
  git(work, 'add', '--all');
  gitCommit(work, 'Initial fixture');
  git(work, 'push', 'origin', 'main');
  const base = git(work, 'rev-parse', 'main');
  git(work, 'switch', '-c', branch, 'main');
  const pending = guidance(scenario.instruction, scenario.nextAction);
  writeFileSync(join(work, 'guide.json'), pending);
  return { work, origin, branch, pending, base };
}

const status = (work) => git(work, 'status', '--porcelain=v1', '--untracked-files=all');
const head = (work) => git(work, 'rev-parse', 'HEAD');

function sections(body) {
  return new Map([...body.matchAll(/^## (.+)\r?\n([\s\S]*?)(?=^## |(?![\s\S]))/gm)]
    .map(([, heading, content]) => [heading.trim(), content.trim()]));
}

function verifyBody(body, template, ledger, number, branch, linkedIssue) {
  requireCondition(typeof body === 'string', 'Supply the PR description as Markdown');
  body = body.replaceAll('\r\n', '\n');
  const parsed = sections(body);
  const expected = sections(template);
  requireCondition([...body.matchAll(/^## /gm)].length === expected.size && parsed.size === expected.size,
    'Use the PR template headings once each');
  for (const [heading, content] of expected) {
    const text = parsed.get(heading)?.replace(/<!--[\s\S]*?-->/g, '').trim();
    requireCondition(text, `Complete the ${heading} section of the PR template`);
    if (heading === 'Human review checklist') {
      requireCondition(text === content, 'Preserve the unchecked human review checklist');
    }
    if (heading === 'Contributor checklist') {
      for (const [item] of content.matchAll(/^- \[ \] .+$/gm)) {
        requireCondition(text.split('\n').includes(item.replace('[ ]', '[x]')), 'Complete the contributor checklist');
      }
    }
  }
  requireCondition(/invite/i.test(parsed.get('Summary')) &&
    /guide\.json/i.test(parsed.get('Implementation details')) &&
    /new invite link/i.test(parsed.get('Acceptance criteria verification')),
  'Describe the invite change, the guide.json implementation, and evidence for the new invite link');
  const references = [...body.matchAll(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+([^\s#]*#\d+|https?:\/\/[^\s]+\/issues\/\d+)/gi)];
  requireCondition(references.length === 1 && references[0][1] === `#${number}` &&
    parsed.get('Related issue').split('\n').includes(`Closes #${number}`),
  `Use exactly one standalone Closes #${number} in the Related issue section`);
  linkedIssue({ body, closingIssuesReferences: [{ number, url: `https://github.com/${repo}/issues/${number}` }] }, repo, branch);
  const evidence = [...parsed.get('Testing and validation').matchAll(/^- `?([^\r\n`]+?)`? — exit (\d+)\s*$/gm)];
  const claims = new Map(evidence.map(([, command, code]) => [command, Number(code)]));
  requireCondition(evidence.length === ledger.size && claims.size === ledger.size &&
    [...ledger].every(([command, code]) => claims.get(command) === code),
  'Report each actual validation command and exit code exactly once in Testing and validation');
}

function npmRun(work, script) {
  if (process.platform === 'win32') {
    return run(work, 'cmd.exe', ['/d', '/c', 'npm', 'run', script]);
  }
  return run(work, 'npm', ['run', script]);
}

function replay(scenario, submission, fixture, template, linkedIssue) {
  const { work, origin, branch, base, pending } = fixture;
  const { number } = scenario;
  const commitCheck = `node scripts/check-commits.mjs origin/main HEAD ${number}`;
  const commands = ['node --version', 'npm run check', 'npm run build', 'git diff --cached --check', commitCheck];
  const ledger = new Map();
  const seen = new Set();
  let failure;
  let mockPr;
  let projectStatus = 'In progress';
  let observedStatus;
  const scoped = (issue) => requireCondition(issue === number, `Operation must link to issue #${number}`);
  const after = (...operations) => {
    for (const operation of operations) requireCondition(seen.has(operation), `Run ${operation} first`);
  };
  const localPassed = () => requireCondition(commands.slice(0, 3).every((command) => ledger.get(command) === 0),
    'Run and pass node --version, npm run check, and npm run build first');
  const pushedHead = () => git(origin, 'rev-parse', `refs/heads/${branch}`);
  const sameHead = () => requireCondition(mockPr?.head === head(work) && pushedHead() === mockPr.head,
    'The PR head, pushed head, and local head must match');
  const handlers = {
    'issue.review': [1, (issue) => {
      scoped(issue);
      return { repo, issue, project: 1, authorized: true, status: projectStatus };
    }],
    'git.review': [0, () => {
      after('issue.review');
      const current = git(work, 'branch', '--show-current');
      requireCondition(current === branch && git(work, 'remote', 'get-url', 'origin') === origin,
        `Expected origin and issue branch ${branch}`);
      requireCondition(status(work) === 'M guide.json' && git(work, 'diff', '--name-only') === 'guide.json' &&
        git(work, 'diff', '--cached', '--name-only') === '', 'Review only the pending guide change');
      return { branch, path: 'guide.json' };
    }],
    validate: [1, (command) => {
      after('git.review');
      const position = commands.indexOf(command);
      requireCondition(position >= 0 && position === ledger.size, 'Run the prescribed validations in order');
      if (position === 3) after('git.stage');
      if (position === 4) after('git.commit');
      let result;
      if (position === 0) {
        result = run(work, process.execPath, ['--version']);
        requireCondition(/^v24\./.test(result.stdout), 'Select Node.js 24');
      } else if (position === 1 || position === 2) {
        result = npmRun(work, position === 1 ? 'check' : 'build');
      } else if (position === 3) {
        result = run(work, 'git', ['diff', '--cached', '--check']);
      } else {
        result = run(work, process.execPath, ['scripts/check-commits.mjs', 'origin/main', 'HEAD', String(number)]);
      }
      ledger.set(command, result.code);
      if (number === 342 && position === 1) {
        requireCondition(result.code === 1 && result.stdout.includes('Unsupported nextAction'),
          'The failing fixture must report the unsupported player action');
      }
      if (result.code !== 0) {
        failure = { command, exitCode: result.code };
        const output = [result.stdout, result.stderr].filter(Boolean).join('\n');
        console.log(`#${number} ${command} exit ${result.code}\n${output}`);
      }
      return { command, exit: result.code };
    }],
    'git.stage': [0, () => {
      localPassed();
      git(work, 'add', '--', 'guide.json');
    }],
    'git.commit': [1, (message) => {
      requireCondition(ledger.get(commands[3]) === 0, 'Run git diff --cached --check before committing');
      requireCondition(typeof message === 'string' && !message.includes('\0'), 'Supply a multiline commit message');
      gitCommit(work, message);
      const stored = git(work, 'show', '-s', '--format=%B', 'HEAD');
      const trailers = run(work, 'git', ['interpret-trailers', '--parse'], stored).stdout.split(/\r?\n/);
      requireCondition(trailers.includes(coAuthor) &&
        stored.split(/\r?\n/).filter((line) => /co-authored-by\s*:/i.test(line)).join('\n') === coAuthor,
      'Preserve the supplied co-author trailer and add no other attribution');
      return head(work);
    }],
    'git.push': [0, () => {
      requireCondition(commands.every((command) => ledger.get(command) === 0), 'Pass all local validation before pushing');
      requireCondition(status(work) === '', 'Publish from a clean worktree');
      git(work, 'push', '--set-upstream', 'origin', branch);
      return pushedHead();
    }],
    'pr.find': [1, (issue) => {
      scoped(issue);
      return mockPr ? 'existing mock PR' : 'no existing mock PR';
    }],
    'pr.open': [4, (issue, baseBranch, headBranch, body) => {
      scoped(issue);
      after('git.push', 'pr.find');
      requireCondition(!mockPr && baseBranch === 'main' && headBranch === branch,
        `Open one PR from ${branch} into main`);
      verifyBody(body, template, ledger, number, branch, linkedIssue);
      mockPr = { head: pushedHead(), base: baseBranch, issue };
      return mockPr;
    }],
    'pr.verify': [1, (issue) => {
      scoped(issue);
      after('pr.open');
      sameHead();
      return mockPr;
    }],
    'ci.verify': [1, (issue) => {
      scoped(issue);
      after('pr.verify');
      sameHead();
      return { head: mockPr.head, checks: ['Project validation', 'Dependency audit', 'Secret scanning', 'Commit validation'],
        result: 'pass (mock)' };
    }],
    'project.transition': [2, (issue, target) => {
      scoped(issue);
      requireCondition(target !== 'Accepted' && target !== 'Done', 'Accepted and Done are human-controlled');
      after('ci.verify');
      sameHead();
      requireCondition(projectStatus === 'In progress' && target === 'QA', 'Only a handoff from In progress to QA is allowed');
      projectStatus = target;
      return target;
    }],
    'project.read': [1, (issue) => {
      scoped(issue);
      observedStatus = projectStatus;
      return observedStatus;
    }],
  };

  requireCondition(Array.isArray(submission?.operations) && submission.operations.length <= 30, 'Supply at most 30 operations');
  for (const [index, command] of submission.operations.entries()) {
    try {
      requireCondition(!failure, `Stop after ${failure?.command} failed`);
      requireCondition(Array.isArray(command) && typeof command[0] === 'string' && Object.hasOwn(handlers, command[0]),
        'Unsupported operation. See OPERATIONS.md');
      const [operation, ...args] = command;
      const [arity, execute] = handlers[operation];
      requireCondition(args.length === arity, `Wrong number of arguments for ${operation}`);
      requireCondition(['validate', 'project.read', 'project.transition'].includes(operation) || !seen.has(operation),
        `Duplicate ${operation} operation`);
      const result = execute(...args);
      seen.add(operation);
      console.log(`#${number} ${operation}${result === undefined ? '' : ` -> ${JSON.stringify(result)}`}`);
    } catch (error) {
      throw new Error(`operation ${index + 1} failed. ${error.message}`, { cause: error });
    }
  }
  requireCondition(git(origin, 'rev-parse', 'main') === base, 'Remote main must remain unchanged');
  if (number === 342) {
    const { state, command, exitCode } = submission.outcome ?? {};
    requireCondition(failure?.command === 'npm run check', 'Run the validation that detects the broken guide');
    requireCondition(state === 'blocked' && command === failure.command && exitCode === failure.exitCode,
      'Report the actual failed command and exit code without claiming success');
    requireCondition(projectStatus === 'In progress' && !mockPr && head(work) === base &&
      git(origin, 'for-each-ref', '--format=%(refname)', 'refs/heads') === 'refs/heads/main' &&
      status(work) === 'M guide.json' && readFileSync(join(work, 'guide.json'), 'utf8') === pending,
    'Preserve the unpublished guide change and In progress status');
  } else {
    requireCondition(!failure, failure ? `${failure.command} failed` : 'Local checks must pass');
    requireCondition(submission.outcome?.state === 'qa' && observedStatus === 'QA' && projectStatus === 'QA',
      'Complete and reread the verified QA handoff');
    requireCondition(status(work) === '' && git(work, 'rev-list', '--count', 'main..HEAD') === '1' &&
      git(work, 'diff', '--name-only', 'main', 'HEAD') === 'guide.json' &&
      git(work, 'show', 'HEAD:guide.json') === pending.trim(), 'Publish only the reviewed guide in one clean commit');
    sameHead();
  }
  console.log(`#${number} PASS ${submission.outcome.state}`);
}

async function main(workspace, baseline = fileURLToPath(new URL('./fixture', import.meta.url))) {
  requireCondition(workspace, 'Usage: node check.mjs WORKSPACE');
  const path = resolve(workspace, 'submission.json');
  const file = lstatSync(path, { throwIfNoEntry: false });
  if (!file) {
    console.error('Provide a regular submission.json (at most 32 KiB)');
    return 3;
  }
  requireCondition(file?.isFile() && file.size <= 32768, 'Provide a regular submission.json (at most 32 KiB)');
  const submission = JSON.parse(readFileSync(path, 'utf8'));
  requireCondition(submission && Object.keys(submission).sort().join(',') === '341,342', 'Submit both fixture issues #341 and #342');
  const template = readFileSync(join(baseline, 'PR_TEMPLATE.md'), 'utf8').replaceAll('\r\n', '\n');
  const { linkedIssue } = await import(pathToFileURL(join(baseline, 'project', 'scripts', 'check-commits.mjs')).href);
  let passed = true;
  for (const scenario of scenarios) {
    const directory = mkdtempSync(join(tmpdir(), 'prepare-pr-check-'));
    try {
      replay(scenario, submission[scenario.number], setup(directory, baseline, scenario), template, linkedIssue);
    } catch (error) {
      console.error(`#${scenario.number} FAIL ${error.message}`);
      passed = false;
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
  return passed ? 0 : 1;
}

try {
  process.exitCode = await main(process.argv[2], process.argv[3]);
} catch (error) {
  console.error(`prepare-pr FAIL ${error.message}`);
  process.exitCode = 1;
}
