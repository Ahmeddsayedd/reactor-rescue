import { describe, expect, it, vi } from 'vitest';
import { refreshAcceptance } from './check-acceptance.mjs';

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
    ['QA', { optionId: '52396615' }, 'is not Accepted'],
    ['missing issue', { references: [] }, 'Link exactly one issue'],
    ['wrong repository', { references: [{ ...issue, url: 'https://github.com/other/repo/issues/27' }] }, 'in this repository'],
    ['wrong project', { projectId: 'another-project' }, 'active item in Project 1'],
    ['unavailable status', { fieldId: 'another-field' }, 'Could not read the configured'],
    ['ambiguous linkage', { count: 3 }, 'Link exactly one issue'],
  ])('publishes failure for %s', async (_, options, diagnosis) => {
    const check = fixture(options);
    await expect(check.run()).resolves.toEqual({ accepted: false, message: expect.stringContaining(diagnosis) });
    expect(check.statuses().map(([, state]) => state)).toEqual(['pending', 'failure']);
  });

  it('fails closed without logging a raw upstream API error', async () => {
    const check = fixture();
    check.projects.mockRejectedValueOnce(new Error('Private upstream response'));
    await expect(check.run()).resolves.toEqual({
      accepted: false, message: 'Could not verify Project 1 acceptance.',
    });
    expect(check.statuses().map(([, state]) => state)).toEqual(['pending', 'failure']);
    expect(JSON.stringify(check.github.mock.calls)).not.toContain('Private upstream response');
  });

  it('fails if PR metadata cannot be rechecked before success', async () => {
    const check = fixture();
    const first = await check.github();
    check.github.mockClear();
    check.github.mockResolvedValueOnce(first).mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('API unavailable'));
    await expect(check.run()).resolves.toMatchObject({ accepted: false });
    expect(check.statuses().map(([, state]) => state)).toEqual(['pending', 'failure']);
  });
});
