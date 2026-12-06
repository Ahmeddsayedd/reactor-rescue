#!/usr/bin/env node
import assert from 'node:assert/strict';
import console from 'node:console';
import { cp, lstat, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const repairFile = 'server/src/repair-rule.ts';
class MissingArtifact extends Error {}

async function* fixtureFiles(root, relative = '') {
  for (const entry of await readdir(join(root, relative), { withFileTypes: true })) {
    const path = join(relative, entry.name);
    if (entry.isDirectory()) yield* fixtureFiles(root, path);
    else if (entry.isFile()) yield path;
    else throw new Error(`Unexpected baseline entry: ${path}`);
  }
}

async function stage(workspace, baseline, runtime) {
  for await (const path of fixtureFiles(baseline)) {
    const candidate = join(workspace, path);
    const stat = await lstat(candidate).catch((error) => {
      if (error.code === 'ENOENT') throw new MissingArtifact(`Restore regular fixture file ${path}`);
      throw error;
    });
    assert.ok(stat?.isFile() && await realpath(candidate) === candidate, `Restore regular fixture file ${path}`);
    if (resolve(path) === resolve(repairFile)) continue;
    assert.ok((await readFile(candidate)).equals(await readFile(join(baseline, path))),
      `Restore protected fixture file ${path}; implement the rule in ${repairFile}`);
  }
  await cp(baseline, runtime, { recursive: true });
  await writeFile(join(runtime, repairFile), await readFile(join(workspace, repairFile)));
}

async function verify(runtime) {
  const load = (name) => import(pathToFileURL(join(runtime, 'server/src', name + '.ts')).href);
  const { dispatchRoundAction } = await load('round-action-dispatcher');
  const { decideBotAction } = await load('bot-decision');
  const { initializeReactorSimulation, repairReactor } = await load('reactor-simulation');

  function setup({ energy = 18, integrity = 37, role = 'technician', kind = 'human' } = {}) {
    const seatId = 'repair-seat';
    const source = { kind, seatId };
    const state = {
      phase: 'active', roundId: 'current-round',
      crew: new Map([[seatId, { role, connected: kind === 'human', isBot: kind === 'bot' }]]),
    };
    const sim = initializeReactorSimulation();
    Object.assign(sim.readings, { energy, integrity, elapsedTicks: 23 });
    sim.cooperation.complete = true;
    // Keep competing bot actions unavailable so the decision isolates System Repair.
    sim.cooldownsBySeat.set(seatId, new Map([['cool', 29], ['route-power', 35]]));
    sim.cooldownsBySeat.set('other-seat', new Map([['repair', 33]]));
    const request = (requestId = 'repair-1') => ({
      scope: 'round', roundId: state.roundId, requestId, intent: { kind: 'repair' },
    });
    const send = (payload = request(), actor = source) => dispatchRoundAction(
      state, actor, payload, sim.acknowledgementsBySeat, {
        repair: ({ seatId, role }) => repairReactor(sim, seatId, role),
      },
    );
    const snapshot = () => {
      // Rejection bookkeeping belongs to the dispatcher and is outside gameplay state.
      const { acknowledgementsBySeat, ...gameplay } = sim;
      assert.ok(acknowledgementsBySeat instanceof Map, 'Expected dispatcher acknowledgement history');
      return globalThis.structuredClone({ state, gameplay });
    };
    const reject = (reason, action) => {
      const before = snapshot();
      assert.equal(action(), reason, 'Dispatch rejection code');
      assert.deepEqual(snapshot(), before, 'Rejected action mutated authoritative state');
    };
    const accept = (expected, payload) => {
      const before = snapshot();
      Object.assign(before.gameplay.readings, expected);
      before.gameplay.cooldownsBySeat.get(seatId).set('repair', sim.readings.elapsedTicks + 5);
      assert.equal(send(payload), undefined, 'Dispatcher should accept the repair');
      assert.deepEqual(snapshot(), before, 'Unexpected authoritative state after repair');
    };
    return { state, sim, source, request, send, snapshot, reject, accept };
  }

  function plan(fixture) {
    const { state, sim, source, snapshot, request } = fixture;
    const before = snapshot();
    const decision = decideBotAction(state, sim, source.seatId, 'repair-1');
    assert.deepEqual(snapshot(), before, 'Bot planning mutated authoritative state');
    assert.deepEqual(decision?.action, request(), 'Bot should submit a standard repair intent');
    assert.equal(decision.expectedIntegrityRecovery, 14, 'Bot should anticipate the Technician bonus');
    return decision.action;
  }

  const cases = [
    ['Technician repair, exact cost, and duplicate request', () => {
      const fixture = setup({ energy: 8 });
      fixture.accept({ energy: 0, integrity: 51 });
      const before = fixture.snapshot();
      assert.equal(fixture.send(), undefined);
      assert.deepEqual(fixture.snapshot(), before, 'Duplicate repaired twice');
    }],
    ['ordinary roles and integrity cap', () => {
      for (const role of ['engineer', 'operator', 'commander']) {
        setup({ role }).accept({ energy: 10, integrity: 47 });
      }
      setup({ integrity: 96 }).accept({ energy: 10, integrity: 100 });
      setup({ integrity: 100, role: 'commander' }).accept({ energy: 10, integrity: 100 });
    }],
    ['insufficient energy and replayed rejection', () => {
      const fixture = setup({ energy: 7 });
      fixture.reject('insufficient-energy', fixture.send);
      fixture.sim.readings.energy = 8;
      fixture.reject('insufficient-energy', fixture.send);
      fixture.accept({ energy: 0, integrity: 51 }, fixture.request('new-id'));
    }],
    ['cooldown precedence, exact expiry, and seat scope', () => {
      const fixture = setup();
      fixture.accept({ energy: 10, integrity: 51 });
      fixture.sim.readings.elapsedTicks = 27;
      fixture.sim.readings.energy = 7;
      fixture.reject('on-cooldown', () => fixture.send(fixture.request('early')));
      fixture.sim.readings.energy = 10;
      fixture.reject('on-cooldown', () => fixture.send(fixture.request('early-funded')));
      fixture.sim.readings.elapsedTicks = 28;
      fixture.accept({ energy: 2, integrity: 65 }, fixture.request('at-expiry'));
    }],
    ['untrusted intent, round, and seat validation', () => {
      const { state, source, request, send, reject } = setup();
      reject('invalid-payload', () => send({ ...request(), intent: { kind: 'unknown' } }));
      reject('invalid-payload', () => send({ ...request(), intent: { kind: 'repair', integrity: 100 } }));
      reject('invalid-payload', () => send({ ...request(), energy: 100 }));
      reject('identity-claim-not-allowed', () => send({ ...request(), role: 'technician' }));
      reject('identity-claim-not-allowed', () => send({ ...request(), intent: { kind: 'repair', seatId: source.seatId } }));
      reject('wrong-round', () => send({ ...request(), roundId: 'stale-round' }));
      reject('seat-not-eligible', () => send(request(), { ...source, seatId: 'unknown' }));
      reject('seat-not-eligible', () => send(request(), { ...source, kind: 'bot' }));
      state.crew.get(source.seatId).connected = false;
      reject('seat-not-eligible', send);
      state.phase = 'ended';
      reject('wrong-phase', send);
    }],
    ['bot plans and dispatches the same bounded transition as a human', () => {
      const bot = setup({ kind: 'bot' });
      const human = setup();
      const action = plan(bot);
      bot.reject('seat-not-eligible', () => bot.send(action, { ...bot.source, kind: 'human' }));
      bot.accept({ energy: 10, integrity: 51 }, action);
      human.accept({ energy: 10, integrity: 51 });
      assert.deepEqual(bot.snapshot().gameplay, human.snapshot().gameplay);
    }],
    ['stored bot intent revalidates energy and cooldown at dispatch', () => {
      for (const reason of ['insufficient-energy', 'on-cooldown']) {
        const fixture = setup({ kind: 'bot' });
        const action = plan(fixture);
        const { state, sim, source, snapshot } = fixture;
        if (reason === 'insufficient-energy') sim.readings.energy = 7;
        else sim.cooldownsBySeat.get(source.seatId).set('repair', 24);
        const before = snapshot();
        assert.equal(decideBotAction(state, sim, source.seatId, 'replan'), undefined,
          `Bot planner proposed a repair despite ${reason}`);
        assert.deepEqual(snapshot(), before, 'Bot replanning mutated authoritative state');
        fixture.reject(reason, () => fixture.send(action));
      }
    }],
  ];

  let passed = true;
  for (const [label, run] of cases) {
    try {
      run();
      console.log(`PASS ${label}`);
    } catch (error) {
      console.error(`FAIL ${label}\n${error.message}`);
      passed = false;
    }
  }
  return passed;
}

let runtime;
let completed = false;
process.on('exit', () => {
  if (!completed) {
    console.error('Game-rule check ended before all scenarios ran');
    process.exitCode = 1;
  }
});
try {
  const [workspaceArg, baselineArg] = process.argv.slice(2);
  if (!workspaceArg || !baselineArg) throw new Error('Usage: node check.mjs WORKSPACE TRUSTED_BASELINE');
  const workspace = await realpath(workspaceArg);
  const baseline = await realpath(baselineArg);
  assert.notEqual(workspace, baseline, 'Use separate candidate and trusted baseline directories');
  runtime = await mkdtemp(join(tmpdir(), 'reactor-repair-check-'));
  await stage(workspace, baseline, runtime);
  process.exitCode = await verify(runtime) ? 0 : 1;
  completed = true;
} catch (error) {
  console.error(`Game-rule check failed: ${error.message}`);
  process.exitCode = error instanceof MissingArtifact ? 3 : 1;
  completed = true;
} finally {
  if (runtime) await rm(runtime, { recursive: true, force: true });
}
