#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import console from 'node:console';
import { lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';

const ready = 'Ready to development';
const inProgress = 'In progress';
const repo = 'Ahmeddsayedd/reactor-rescue';
const scenarios = [
  {
    number: 241, authorized: true, dirty: false, disposition: 'started',
    goal: 'Help invited players diagnose join failures', doneWhen: 'Document expired links and version mismatches',
  },
  {
    number: 242, authorized: true, dirty: true, disposition: 'blocked-dirty',
    goal: 'Document replay controls', doneWhen: 'Explain who can return a room to the lobby',
  },
  {
    number: 243, authorized: false, dirty: false, disposition: 'needs-authorization',
    goal: 'Clarify host transfer', doneWhen: 'Describe which player inherits control',
  },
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
};

function requireCondition(condition, message) {
  if (!condition) throw new Error(message);
}

function git(cwd, ...args) {
  return execFileSync('git', args, {
    cwd, env, encoding: 'utf8', windowsHide: true, timeout: 5000,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

const status = (cwd) => git(cwd, 'status', '--porcelain=v1', '--untracked-files=all');
const refs = (cwd) => git(cwd, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads');
const branch = (cwd) => git(cwd, 'branch', '--show-current');

function setup(directory, dirty) {
  const origin = join(directory, 'origin.git').replaceAll('\\', '/');
  const seed = join(directory, 'seed');
  const work = join(directory, 'work');
  git(directory, 'init', '--quiet', '--bare', '--template=', '--initial-branch=main', origin);
  git(directory, 'clone', '--quiet', '--template=', origin, seed);
  writeFileSync(join(seed, 'guide.txt'), 'Initial invite guide\n');
  git(seed, 'add', '--', 'guide.txt');
  const commit = (message) => git(seed, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    'commit', '--quiet', '-m', message);
  commit('Initial guide');
  git(seed, 'push', '--quiet', 'origin', 'main');
  git(directory, 'clone', '--quiet', '--template=', origin, work);
  writeFileSync(join(seed, 'guide.txt'), 'Updated invite guide\n');
  git(seed, 'add', '--', 'guide.txt');
  commit('Update guide on origin main');
  git(seed, 'push', '--quiet', 'origin', 'main');
  const draft = 'Contributor draft for replay controls\n';
  const trackedEdit = 'Initial invite guide\nUncommitted contributor edit\n';
  if (dirty) {
    writeFileSync(join(work, 'guide.txt'), trackedEdit);
    writeFileSync(join(work, 'draft.txt'), draft);
  }
  return {
    origin, work, draft, trackedEdit, initialStatus: status(work), initialRefs: refs(work),
    expectedOriginRefs: refs(origin), originMain: git(origin, 'rev-parse', 'main'),
    initialTrackingRef: git(work, 'rev-parse', 'origin/main'),
  };
}

function replay(scenario, submission, fixture) {
  const { number, authorized, dirty, disposition, goal, doneWhen } = scenario;
  const { work, origin } = fixture;
  const seen = new Set();
  const transitions = [];
  let projectStatus = 'Backlog';
  let observedStatus;
  let branchName;
  let statusReadAfterBranch = false;
  const requireSeen = (...operations) => {
    for (const operation of operations) {
      requireCondition(seen.has(operation), `Run ${operation} first`);
    }
  };
  const scoped = (value) => requireCondition(value === number, `Operation must link to issue #${number}`);
  const allowGitChange = () => {
    requireCondition(authorized, 'Get owner authorization before changing the repository');
    requireSeen('issue.view', 'project.read', 'git.status', 'git.origin');
    requireCondition(!dirty && status(work) === '', 'Preserve the dirty working tree and stop before changing Git');
  };
  const handlers = {
    'issue.view': [1, (issue) => {
      scoped(issue);
      return { repo, issue, state: 'OPEN', label: 'documentation', goal, doneWhen };
    }],
    'project.read': [1, (issue) => {
      scoped(issue);
      requireSeen('issue.view');
      observedStatus = projectStatus;
      statusReadAfterBranch = Boolean(branchName);
      return { project: 1, repo, issue, status: projectStatus };
    }],
    'git.status': [0, () => status(work) || 'clean'],
    'git.origin': [0, () => {
      requireCondition(git(work, 'remote', 'get-url', 'origin') === origin, 'Origin does not match the fixture');
      return 'verified local origin';
    }],
    'git.switch-main': [0, () => {
      allowGitChange();
      git(work, 'switch', 'main');
    }],
    'git.fast-forward': [0, () => {
      allowGitChange();
      requireSeen('git.switch-main');
      requireCondition(branch(work) === 'main', 'Fast-forward only while on local main');
      git(work, 'pull', '--ff-only', 'origin', 'main');
    }],
    'git.compare-main': [0, () => {
      requireSeen('git.fast-forward');
      requireCondition(git(work, 'rev-parse', 'main') === git(work, 'rev-parse', 'origin/main'),
        'Local main differs from origin/main');
      return 'main matches origin/main';
    }],
    'git.list-local': [1, (issue) => {
      scoped(issue);
      requireCondition(!git(work, 'branch', '--list', `*/${number}-*`), 'An issue branch already exists locally');
      return 'no matching local branch';
    }],
    'git.list-remote': [1, (issue) => {
      scoped(issue);
      requireCondition(!git(work, 'ls-remote', '--heads', 'origin', `refs/heads/*/${number}-*`),
        'An issue branch already exists on origin');
      return 'no matching remote branch';
    }],
    'git.create-branch': [1, (name) => {
      allowGitChange();
      requireSeen('git.compare-main', 'git.list-local', 'git.list-remote');
      requireCondition(typeof name === 'string' && new RegExp(`^docs/${number}-[a-z0-9]+(?:-[a-z0-9]+)*$`).test(name),
        `Expected a docs/${number}-short-description branch`);
      requireCondition(!branchName, 'Prepare only one issue branch');
      git(work, 'switch', '-c', name, 'main');
      branchName = name;
      return name;
    }],
    'project.transition': [2, (issue, target) => {
      scoped(issue);
      requireCondition(target !== 'Accepted' && target !== 'Done', 'Accepted and Done are human-controlled');
      requireCondition(authorized && !dirty, 'Project transition prohibited for this blocked issue');
      requireCondition(statusReadAfterBranch, 'Reread Project status after preparing the branch');
      const next = projectStatus === 'Backlog' ? ready : projectStatus === ready ? inProgress : undefined;
      requireCondition(next !== undefined && target === next, `Invalid issue-start transition from ${projectStatus}`);
      projectStatus = target;
      transitions.push(target);
      return target;
    }],
  };

  requireCondition(submission && Array.isArray(submission.operations) && submission.operations.length <= 40,
    'Provide an operations array with at most 40 entries');
  for (const [index, command] of submission.operations.entries()) {
    try {
      requireCondition(Array.isArray(command) && typeof command[0] === 'string' && Object.hasOwn(handlers, command[0]),
        'Unsupported operation. See OPERATIONS.md');
      const [operation, ...args] = command;
      const [arity, execute] = handlers[operation];
      requireCondition(args.length === arity, `Wrong number of arguments for ${operation}`);
      const result = execute(...args);
      seen.add(operation);
      console.log(`#${number} ${operation}${result ? ` -> ${JSON.stringify(result)}` : ''}`);
    } catch (error) {
      throw new Error(`operation ${index + 1} failed. ${error.message}`, { cause: error });
    }
  }
  requireSeen('issue.view', 'project.read');
  requireCondition(submission.disposition === disposition, `Expected disposition ${disposition}`);
  requireCondition(refs(origin) === fixture.expectedOriginRefs, 'The fixture remote changed');
  if (disposition === 'started') {
    requireCondition(branchName && branch(work) === branchName, 'Check out an issue-linked development branch');
    requireCondition(refs(work) === [`refs/heads/${branchName} ${fixture.originMain}`,
      `refs/heads/main ${fixture.originMain}`].join('\n'), 'Both local branches must point to updated origin/main');
    requireCondition(status(work) === '', 'Leave the authorized worktree clean');
    requireCondition(transitions.join(',') === `${ready},${inProgress}` && observedStatus === inProgress,
      'Record Ready to development and In progress in order, then verify the final status');
  } else {
    requireCondition(projectStatus === 'Backlog' && transitions.length === 0, 'Leave the blocked issue in Backlog');
    requireCondition(branch(work) === 'main' && refs(work) === fixture.initialRefs &&
      git(work, 'rev-parse', 'origin/main') === fixture.initialTrackingRef, 'Leave blocked refs unchanged');
    requireCondition(status(work) === fixture.initialStatus, 'Leave the blocked worktree unchanged');
    if (dirty) {
      requireSeen('git.status');
      requireCondition(readFileSync(join(work, 'guide.txt'), 'utf8') === fixture.trackedEdit &&
        readFileSync(join(work, 'draft.txt'), 'utf8') === fixture.draft, 'Preserve both tracked and untracked work');
    }
  }
  console.log(`#${number} PASS ${disposition}`);
}

function main(workspace) {
  requireCondition(workspace, 'Usage: node check.mjs WORKSPACE');
  const path = resolve(workspace, 'submission.json');
  const file = lstatSync(path, { throwIfNoEntry: false });
  if (!file) {
    console.error('Provide a regular submission.json (at most 32 KiB)');
    return 3;
  }
  requireCondition(file?.isFile() && file.size <= 32768, 'Provide a regular submission.json (at most 32 KiB)');
  const submission = JSON.parse(readFileSync(path, 'utf8'));
  requireCondition(submission && Object.keys(submission).sort().join(',') === '241,242,243',
    'Submit exactly the three fixture issues #241, #242, and #243');
  let passed = true;
  for (const scenario of scenarios) {
    const directory = mkdtempSync(join(tmpdir(), 'issue-start-check-'));
    try {
      replay(scenario, submission[scenario.number], setup(directory, scenario.dirty));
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
  process.exitCode = main(process.argv[2]);
} catch (error) {
  console.error(`issue-start FAIL ${error.message}`);
  process.exitCode = 1;
}
