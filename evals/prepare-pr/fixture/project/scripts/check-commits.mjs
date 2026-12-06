import { execFileSync } from 'node:child_process';
import console from 'node:console';
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const subjectPattern = /^[a-z][a-z0-9-]*(?:\([a-z0-9][a-z0-9./_-]*\))?!?: \S.*$/i;
const issuePattern = /^[1-9]\d*$/;

export function validateMessage(message, issue) {
  const [subject, separator, ...body] = message.split(/\r?\n/);
  const problems = [];
  if (!subjectPattern.test(subject)) {
    problems.push('Use a Conventional Commit subject, e.g. feat(scope): describe the change.');
  }
  const references = body.filter((line) => /^Refs #[1-9]\d*$/.test(line));
  if (separator !== '' || references.length !== 1 || references[0] !== `Refs #${issue}`) {
    problems.push(`Add exactly one standalone Refs #${issue} line in the body after a blank line below the subject.`);
  }
  return problems;
}

export function linkedIssue(pr, repository, branch) {
  const [issue, ...others] = pr.closingIssuesReferences;
  if (!issue || others.length || !issuePattern.test(String(issue.number))
      || issue.url !== `https://github.com/${repository}/issues/${issue.number}`) {
    throw new Error('Link exactly one issue in this repository with Closes #N in the pull request description.');
  }
  const branchIssue = /^[a-z][a-z0-9-]*\/([1-9]\d*)-.+$/.exec(branch)?.[1];
  if (branchIssue !== String(issue.number)) {
    throw new Error(`The PR branch must use type/${issue.number}-short-description to match the linked issue.`);
  }
  if (!pr.body.split(/\r?\n/).includes(`Closes #${issue.number}`)) {
    throw new Error(`Add Closes #${issue.number} on its own line in the pull request description.`);
  }
  return String(issue.number);
}

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function githubRange() {
  const { number, pull_request: eventPR, repository } = JSON.parse(
    readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'),
  );
  const pr = JSON.parse(execFileSync('gh', [
    'pr', 'view', String(number), '--repo', repository.full_name,
    '--json', 'headRefOid,baseRefOid,body,closingIssuesReferences',
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }));
  if (pr.headRefOid !== eventPR.head.sha || pr.baseRefOid !== eventPR.base.sha) {
    throw new Error('The PR head or base changed. Run validation from the latest pull request event.');
  }
  return [eventPR.base.sha, eventPR.head.sha, linkedIssue(pr, repository.full_name, eventPR.head.ref)];
}

function checkRange(base, head, issue) {
  if (git('rev-parse', '--is-shallow-repository').trim() !== 'false') {
    throw new Error('Full Git history is required. Fetch the complete history before running this check.');
  }
  let commits;
  try {
    const baseCommit = git('rev-parse', '--verify', '--end-of-options', `${base}^{commit}`).trim();
    const headCommit = git('rev-parse', '--verify', '--end-of-options', `${head}^{commit}`).trim();
    commits = git('rev-list', '--reverse', `${baseCommit}..${headCommit}`, '--').trim().split(/\r?\n/).filter(Boolean);
  } catch {
    throw new Error('Could not read the commit range. Verify that the base and head commits are available locally.');
  }
  if (!commits.length) {
    throw new Error('No commits found in the base-to-head range. Verify the selected revisions.');
  }
  let failed = false;
  for (const commit of commits) {
    const message = git('show', '--no-patch', '--format=%B', commit, '--');
    for (const problem of validateMessage(message, issue)) {
      // Print only the object ID and a fixed diagnostic, never the untrusted message.
      console.error(`${commit}: ${problem}`);
      failed = true;
    }
  }
  if (failed) return 1;
  console.log(`Validated ${commits.length} commit(s) for issue #${issue}.`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2);
    const [base, head, issue] = args.length === 1 && args[0] === '--github' ? githubRange() : args;
    if (!base || !head || !issuePattern.test(issue ?? '') || args.length > 3) {
      throw new Error('Usage: node scripts/check-commits.mjs BASE HEAD ISSUE_NUMBER');
    }
    process.exitCode = checkRange(base, head, issue);
  } catch (error) {
    console.error(`Commit validation: ${error.message}`);
    process.exitCode = 1;
  }
}
