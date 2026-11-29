import console from 'node:console';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { linkedIssue } from './check-commits.mjs';

const repository = 'Ahmeddsayedd/reactor-rescue';
const projectId = 'PVT_kwHOCdyAX84Btucd';
const statusFieldId = 'PVTSSF_lAHOCdyAX84Btucdzhr2fGM';
const acceptedOptionId = '6a722ef5';

const pullRequestQuery = `
  query($number: Int!) {
    repository(owner: "Ahmeddsayedd", name: "reactor-rescue") {
      pullRequest(number: $number) {
        state baseRefName headRefOid headRefName body
        closingIssuesReferences(first: 2) {
          totalCount
          nodes { id number url }
        }
      }
    }
  }
`;

export const issueProjectQuery = `
  query($id: ID!) {
    node(id: $id) {
      ... on Issue {
        id
        projectItems(first: 100, includeArchived: false) {
          pageInfo { hasNextPage }
          nodes {
            project { id }
            fieldValueByName(name: "Status") {
              ... on ProjectV2ItemFieldSingleSelectValue {
                optionId
                field { ... on ProjectV2SingleSelectField { id } }
              }
            }
          }
        }
      }
    }
  }
`;

class AcceptanceError extends Error {}

function resolveIssue(pr) {
  const references = pr.closingIssuesReferences;
  if (references?.totalCount !== 1 || references.nodes?.length !== 1) {
    throw new AcceptanceError('Link exactly one issue to this PR using Closes #N.');
  }
  const [issue] = references.nodes;
  try {
    linkedIssue({ body: pr.body, closingIssuesReferences: [issue] }, repository, pr.headRefName);
  } catch (error) {
    throw new AcceptanceError(error.message);
  }
  if (!issue.id) throw new AcceptanceError('The linked issue could not be identified.');
  return issue;
}

function verifyProject(issue, node) {
  if (node?.id !== issue.id || !Array.isArray(node.projectItems?.nodes)) {
    throw new AcceptanceError(`Could not retrieve Project membership for issue #${issue.number}.`);
  }
  const items = node.projectItems.nodes.filter((item) => item?.project?.id === projectId);
  if (items.length !== 1) {
    throw new AcceptanceError(node.projectItems.pageInfo?.hasNextPage
      ? 'Could not uniquely verify Project 1 membership in the returned items.'
      : `Issue #${issue.number} must have one active item in Project 1.`);
  }
  const status = items[0].fieldValueByName;
  if (status?.field?.id !== statusFieldId || typeof status.optionId !== 'string' || !status.optionId) {
    throw new AcceptanceError(`Could not read the configured Project 1 Status for issue #${issue.number}.`);
  }
  return status.optionId === acceptedOptionId;
}

export async function refreshAcceptance(prNumber, { github, projects, detailsUrl }) {
  const readPR = async () => {
    const data = await github('/graphql', { query: pullRequestQuery, variables: { number: prNumber } });
    return data.repository?.pullRequest;
  };
  const pr = await readPR();
  if (pr?.state !== 'OPEN' || pr.baseRefName !== 'main' || !/^[a-f0-9]{40}$/.test(pr.headRefOid)) {
    throw new AcceptanceError('Use an open PR targeting main with a valid head commit.');
  }
  const post = (state, description) => github(`/repos/${repository}/statuses/${pr.headRefOid}`, {
    context: 'Human acceptance',
    state,
    description,
    target_url: detailsUrl,
  });

  await post('pending', 'Reading GitHub Project 1.');
  let issue;
  let accepted;
  try {
    issue = resolveIssue(pr);
    const data = await projects('/graphql', { query: issueProjectQuery, variables: { id: issue.id } });
    accepted = verifyProject(issue, data.node);
    const current = await readPR();
    if (current?.state !== 'OPEN' || current.baseRefName !== 'main' || current.headRefOid !== pr.headRefOid
        || resolveIssue(current).id !== issue.id) {
      throw new AcceptanceError('The PR changed during validation. Refresh the acceptance result.');
    }
  } catch (error) {
    const message = error instanceof AcceptanceError ? error.message : 'Could not verify Project 1 acceptance.';
    await post('failure', message.slice(0, 140));
    throw new AcceptanceError(message);
  }
  const message = accepted
    ? `Issue #${issue.number} is Accepted in Project 1.`
    : `Issue #${issue.number} is not Accepted in Project 1. Ask the human reviewer to accept it and refresh.`;
  await post(accepted ? 'success' : 'failure', message);
  return { accepted, message };
}

function apiClient(token, name) {
  return async (endpoint, body) => {
    if (!token) throw new AcceptanceError(`${name} credential is missing. See docs/branch-protection.md.`);
    try {
      const response = await globalThis.fetch(`https://api.github.com${endpoint}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/vnd.github+json',
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: globalThis.AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new AcceptanceError(`${name} API request failed (HTTP ${response.status}).`);
      const result = await response.json();
      if (endpoint !== '/graphql') return result;
      if (result.errors?.length || !result.data) throw new AcceptanceError(`${name} GraphQL query failed.`);
      return result.data;
    } catch (error) {
      if (error instanceof AcceptanceError) throw error;
      throw new AcceptanceError(`${name} API could not be reached or returned an unreadable response.`);
    }
  };
}

export async function runAcceptance(env) {
  try {
    const rawNumber = env.ACCEPTANCE_PR_NUMBER ?? '';
    const prNumber = Number(rawNumber);
    if (!/^[1-9]\d*$/.test(rawNumber) || !Number.isSafeInteger(prNumber) || prNumber > 2147483647) {
      throw new AcceptanceError('Provide a valid pull request number.');
    }
    const { message } = await refreshAcceptance(prNumber, {
      github: apiClient(env.GITHUB_TOKEN, 'Repository'),
      projects: apiClient(env.PROJECT_READ_TOKEN, 'Project'),
      detailsUrl: `https://github.com/${repository}/actions/runs/${env.GITHUB_RUN_ID}`,
    });
    console.log(message);
    return 0;
  } catch (error) {
    console.error(error instanceof AcceptanceError ? error.message : 'Human acceptance could not be published.');
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await runAcceptance(process.env);
}
