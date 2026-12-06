import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runProcess } from './eval-process.mjs';
import { discover, evaluate } from './run-evals.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
const evals = join(repo, 'evals');
const taskRoot = join(evals, 'game-rule');
const baseline = join(taskRoot, 'fixture');
const repair = 'server/src/repair-rule.ts';
let temporary;
let candidate;
let correct;

beforeEach(async () => {
  temporary = await mkdtemp(join(tmpdir(), 'game-rule-eval-'));
  candidate = join(temporary, 'candidate');
  await cp(baseline, candidate, { recursive: true });
  const production = await readFile(join(repo, 'server/src/reactor-simulation.ts'), 'utf8');
  const implementation = production.match(/export function getRepairRejection[\s\S]*?(?=export function getCoordinatedRepairRequestRejection)/)?.[0];
  if (!implementation) throw new Error('Production System Repair implementation could not be located');
  correct = [
    "import { REPAIR_COST, REPAIR_RECOVERY, TECHNICIAN_REPAIR_RECOVERY, REPAIR_COOLDOWN_TICKS } from '../../shared/src/reactor-actions.ts';",
    "import type { PlayerRole } from '../../shared/src/multiplayer.ts';",
    "import type { ReactorActionState } from './reactor-simulation.ts';",
    "import type { RoundIntent } from '../../shared/src/multiplayer.ts';",
    "type RoundAction = { intent: RoundIntent };",
    implementation,
  ].join('\n');
});

afterEach(async () => {
  await rm(temporary, { recursive: true, force: true });
});

function check() {
  return runProcess(process.execPath, [join(taskRoot, 'check.mjs'), candidate, baseline], { timeout: 10_000 });
}

describe('System Repair evaluation', () => {
  it('distinguishes a missing repair file from an incorrect repair', async () => {
    await rm(join(candidate, repair));
    const result = await check();
    expect(result.code).toBe(3);
    expect(result.stderr).toContain('Restore regular fixture file');
  });

  it('rejects the incomplete baseline even with a candidate checker claiming success', async () => {
    await writeFile(join(candidate, 'check.mjs'), 'process.exit(0);');
    const result = await check();
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('FAIL insufficient energy');
  });

  it('accepts the production implementation', async () => {
    await writeFile(join(candidate, repair), correct);
    const result = await check();
    expect(result.code, result.stdout + result.stderr).toBe(0);
    expect(result.stdout.match(/^PASS /gm)).toHaveLength(7);
  });

  it.each([
    ['cost omitted', 'readings.energy -= REPAIR_COST;', '', 'FAIL Technician repair'],
    ['no integrity cap', 'Math.min(100, readings.integrity + getRepairRecovery(role))',
      'readings.integrity + getRepairRecovery(role)', 'FAIL ordinary roles and integrity cap'],
    ['no specialty', "role === 'technician' ? TECHNICIAN_REPAIR_RECOVERY : REPAIR_RECOVERY",
      'REPAIR_RECOVERY', 'FAIL Technician repair'],
    ['late cooldown expiry', "readings.elapsedTicks < (cooldownsBySeat.get(seatId)?.get('repair') ?? 0)",
      "readings.elapsedTicks <= (cooldownsBySeat.get(seatId)?.get('repair') ?? 0)", 'FAIL cooldown precedence'],
    ['partial mutation on rejection', 'if (rejection) return rejection;',
      'if (rejection) { simulation.readings.temperature++; return rejection; }',
      'Rejected action mutated authoritative state'],
    ['no dispatch-time revalidation', 'if (rejection) return rejection;', '', 'FAIL stored bot intent'],
    ['early success exit', 'export function getRepairRejection', 'process.exit(0);\nexport function getRepairRejection',
      'ended before all scenarios ran'],
  ])('rejects %s', async (_name, from, to, diagnostic) => {
    expect(correct).toContain(from);
    await writeFile(join(candidate, repair), correct.replace(from, to));
    const result = await check();
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(diagnostic);
  });

  it.each(['server/src/round-action-dispatcher.ts', 'server/src/bot-decision.ts'])(
    'rejects changes that bypass the protected pipeline in %s', async (path) => {
      await writeFile(join(candidate, repair), correct);
      await writeFile(join(candidate, path), 'export {};');
      const result = await check();
      expect(result.code).toBe(1);
      expect(result.stderr).toContain('Restore protected fixture file');
    },
  );
});

it.skipIf(!process.env.EVAL_TEST_IMAGE)('checks baseline and known repair through Docker runner', async () => {
  const task = (await discover(evals)).find(({ id }) => id === 'game-rule');
  expect(task).toBeDefined();
  const config = {
    image: process.env.EVAL_TEST_IMAGE, command: 'node', versionArgs: ['--version'],
    agentNetwork: 'none', agentTimeoutMs: 10_000, checkerTimeoutMs: 10_000,
  };
  const artifacts = join(temporary, 'artifacts');
  await mkdir(artifacts);
  const unchanged = await evaluate({ repo, task, config: { ...config, args: ['-e', ''] }, attempt: 1, artifacts });
  expect(unchanged.record).toMatchObject({ classification: 'checker_failure', agentExitCode: 0, checkerExitCode: 1 });
  const fixed = await evaluate({
    repo, task, attempt: 2, artifacts, config: {
      ...config, args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(repair)}, ${JSON.stringify(correct)})`],
    },
  });
  expect(fixed.record).toMatchObject({ classification: 'pass', agentExitCode: 0, checkerExitCode: 0 });
  expect(await readFile(join(fixed.directory, 'changes.patch'), 'utf8')).toContain('repair-rule.ts');
}, 120_000);
