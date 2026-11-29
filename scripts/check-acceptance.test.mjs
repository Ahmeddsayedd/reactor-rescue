import console from 'node:console';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { refreshAcceptance, runAcceptance } from './check-acceptance.mjs';

const repository = 'Ahmeddsayedd/reactor-rescue';
const project = 'PVT_kwHOCdyAX84Btucd';
const field = 'PVTSSF_lAHOCdyAX84Btucdzhr2fGM';
const head = 'a'.repeat(40);
const issue = { id: 'issue-node', number: 27, url: `https://github.com/${repository}/issues/27` };

function fixture({ references = [issue], count = references.length, projectId = project,
  optionId = '6a722ef5', fieldId = field } = {}) {
  const pr = {
    state: 'OPEN',
    baseRefName: 'main',
    headRefName: 'feat/27-human-acceptance',
    headRefOid: head,
    body: 'Closes #27',
    closingIssuesReferences: { totalCount: count, nodes: references },
  };
  const github = vi.fn(async () => ({ repository: { pullRequest: pr } }));
  const projects = vi.fn(async () => ({
    node: {
      id: issue.id,
      projectItems: {
        nodes: [{ project: { id: projectId }, fieldValueByName: { optionId, field: { id: fieldId } } }],
      },
    },
  }));
  return {
    github,
    projects,
    run: () => refreshAcceptance(28, { github, projects, detailsUrl: 'https://example.invalid/run' }),
    statuses: () => github.mock.calls
      .filter(([path]) => path !== '/graphql')
      .map(([path, data]) => [path, data.state, data.context]),
  };
}

describe('human acceptance refresh', () => {
  it('publishes success to the PR head for the actual Accepted option', async () => {
    const check = fixture();
    await expect(check.run()).resolves.toMatchObject({ accepted: true });
    expect(check.projects).toHaveBeenCalledWith('/graphql', expect.objectContaining({ variables: { id: issue.id } }));
    expect(check.statuses()).toEqual(['pending', 'success'].map(
      (state) => [`/repos/${repository}/statuses/${head}`, state, 'Human acceptance'],
    ));
  });

  it.each([
    ['missing issue', { references: [] }, 'Link exactly one issue'],
    ['wrong repository', { references: [{ ...issue, url: 'https://github.com/other/repo/issues/27' }] }, 'in this repository'],
    ['wrong project', { projectId: 'another-project' }, 'active item in Project 1'],
    ['unavailable status', { fieldId: 'another-field' }, 'Could not read the configured'],
    ['malformed status', { optionId: 123 }, 'Could not read the configured'],
    ['ambiguous linkage', { count: 3 }, 'Link exactly one issue'],
  ])('publishes failure and rejects refresh for %s', async (_, options, diagnosis) => {
    const check = fixture(options);
    await expect(check.run()).rejects.toThrow(diagnosis);
    expect(check.statuses().map(([, state]) => state)).toEqual(['pending', 'failure']);
  });

  it('fails closed without logging a raw upstream API error', async () => {
    const check = fixture();
    check.projects.mockRejectedValueOnce(new Error('Private upstream response'));
    await expect(check.run()).rejects.toThrow('Could not verify Project 1 acceptance.');
    expect(check.statuses().map(([, state]) => state)).toEqual(['pending', 'failure']);
    expect(JSON.stringify(check.github.mock.calls)).not.toContain('Private upstream response');
  });

  it('fails if PR metadata cannot be rechecked before success', async () => {
    const check = fixture();
    const first = await check.github();
    check.github.mockClear();
    check.github.mockResolvedValueOnce(first).mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('API unavailable'));
    await expect(check.run()).rejects.toThrow('Could not verify Project 1 acceptance.');
    expect(check.statuses().map(([, state]) => state)).toEqual(['pending', 'failure']);
  });
});

describe('publisher command outcome', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([
    ['Accepted', {}, 'project-fixture', false, false, 0, ['pending', 'success']],
    ['QA', { optionId: '52396615' }, 'project-fixture', false, false, 0, ['pending', 'failure']],
    ['missing credential', {}, '', false, false, 1, ['pending', 'failure']],
    ['Project API failure', {}, 'project-fixture', true, false, 1, ['pending', 'failure']],
    ['invalid issue linkage', { references: [] }, 'project-fixture', false, false, 1, ['pending', 'failure']],
    ['failed rejection publication', { optionId: '52396615' }, 'project-fixture', false, true, 1, ['pending']],
  ])('returns the expected exit code for %s', async (_, options, token, apiFails, publishFails, code, states) => {
    const check = fixture(options);
    const published = [];
    const publishUrl = `https://api.github.com/repos/${repository}/statuses/${head}`;
    vi.stubGlobal('fetch', async (url, request) => {
      const body = JSON.parse(request.body);
      if (url === publishUrl) {
        expect(body.context).toBe('Human acceptance');
        if (publishFails && body.state === 'failure') return new globalThis.Response(null, { status: 403 });
        published.push(body.state);
        return globalThis.Response.json({});
      }
      if (url !== 'https://api.github.com/graphql') throw new Error('Unexpected fixture request');
      if (body.variables.number === 28) return globalThis.Response.json({ data: await check.github() });
      expect(body.variables.id).toBe(issue.id);
      return apiFails
        ? new globalThis.Response('Private upstream response', { status: 503 })
        : globalThis.Response.json({ data: await check.projects() });
    });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(runAcceptance({
      ACCEPTANCE_PR_NUMBER: '28',
      GITHUB_TOKEN: 'repository-fixture',
      PROJECT_READ_TOKEN: token,
      GITHUB_RUN_ID: '123',
    })).resolves.toBe(code);
    expect(published).toEqual(states);
    expect(errors).toHaveBeenCalledTimes(code);
    expect(JSON.stringify(errors.mock.calls)).not.toContain('Private upstream response');
  });
});
