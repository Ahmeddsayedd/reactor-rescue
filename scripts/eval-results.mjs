const classifications = [
  'pass', 'agent_failure', 'checker_failure', 'missing_artifact', 'timeout', 'infrastructure_error',
];

export function summarizeRun(planned, results) {
  const counts = (entries) => ({
    pass: entries.filter(({ classification }) => classification === 'pass').length,
    fail: entries.filter(({ classification }) => classification !== 'pass').length,
    byClassification: Object.fromEntries(classifications.map((kind) =>
      [kind, entries.filter(({ classification }) => classification === kind).length])),
  });
  return {
    schemaVersion: 2,
    complete: planned.every(({ taskId, attempts }) =>
      results.filter((result) => result.taskId === taskId).length === attempts),
    totals: counts(results),
    tasks: planned.map(({ taskId, attempts }) => {
      const observed = results.filter((result) => result.taskId === taskId);
      return { taskId, plannedAttempts: attempts, ...counts(observed), results: observed };
    }),
  };
}

const controls = [
  'baselineKind', 'baselineRevision', 'promptHash', 'checkerHash', 'agent',
  'model', 'cliVersion', 'imageId', 'settingsHash',
];

function indexRun(run) {
  if (run?.schemaVersion !== 2 || !Array.isArray(run.tasks)) throw new Error('Expected a schema version 2 run summary');
  const entries = new Map();
  for (const task of run.tasks) {
    for (const result of task.results) {
      if (result.schemaVersion !== 2 || result.taskId !== task.taskId || !Number.isInteger(result.attempt) ||
          result.attempt < 1 || !classifications.includes(result.classification)) {
        throw new Error('Invalid attempt in run summary');
      }
      const key = `${result.taskId}/${result.attempt}`;
      if (entries.has(key)) throw new Error(`Duplicate attempt in run summary: ${key}`);
      entries.set(key, result);
    }
  }
  return entries;
}

export function compareRuns(baseline, subsequent) {
  const before = indexRun(baseline);
  const after = indexRun(subsequent);
  return {
    schemaVersion: 2,
    baselineComplete: baseline.complete,
    subsequentComplete: subsequent.complete,
    attempts: [...new Set([...before.keys(), ...after.keys()])].sort().map((key) => {
      const first = before.get(key);
      const next = after.get(key);
      const changed = first && next ? controls.filter((field) => first[field] !== next[field]) : [];
      const unknown = controls.filter((field) => first?.[field] == null || next?.[field] == null);
      return {
        taskId: (first ?? next).taskId,
        attempt: (first ?? next).attempt,
        comparable: Boolean(first && next && !changed.length && !unknown.length),
        changed,
        unknown,
        baselineClassification: first?.classification ?? null,
        subsequentClassification: next?.classification ?? null,
        baselineHarnessRevision: first?.harnessRevision ?? null,
        subsequentHarnessRevision: next?.harnessRevision ?? null,
        durationDeltaMs: first && next ? next.durationMs - first.durationMs : null,
      };
    }),
  };
}
