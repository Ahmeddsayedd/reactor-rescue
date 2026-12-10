import { isDeepStrictEqual } from 'node:util';
import { matchMaker } from '@colyseus/core';
import type { Room } from '@colyseus/sdk';
import { expect, it, vi } from 'vitest';
import {
  ACTION_ACKNOWLEDGEMENT_MESSAGE, MULTIPLAYER_PROTOCOL_VERSION, PLAYER_ROLES,
  REACTOR_RESCUE_ROOM, type ActionAcknowledgement, type ActionRejectionCode, type ActionRequest, type RoundIntent,
} from '../../shared/src/multiplayer.ts';
import { sendGameplayAction, startMultiplayerHarness, waitForRoomState } from '../test/multiplayer-harness.ts';
import { ReactorRescueRoom } from './reactor-rescue-room.ts';
import * as dispatcher from './round-action-dispatcher.ts';
import type { SynchronizedRoomState } from './room-state.ts';

type CrewClient = Room<unknown, SynchronizedRoomState>;
let requestSequence = 0;

async function send(client: CrewClient, action: { scope: 'lobby'; intent: Extract<ActionRequest, { scope: 'lobby' }>['intent'] }
  | { scope: 'round'; roundId: string; intent: RoundIntent }, rejection?: ActionRejectionCode) {
  const requestId = `pressure-${++requestSequence}`;
  let result: ActionAcknowledgement | undefined;
  const unsubscribe = client.onMessage<ActionAcknowledgement>(ACTION_ACKNOWLEDGEMENT_MESSAGE, (ack) => {
    if (ack.requestId === requestId) result = ack;
  });
  try {
    sendGameplayAction(client, { ...action, requestId });
    await vi.waitFor(() => expect(result).toBeDefined(), { interval: 1 });
    expect(result).toMatchObject({
      scope: action.scope,
      ...(rejection ? { result: 'rejected', code: rejection } : { result: 'accepted' }),
    });
  } finally {
    unsubscribe();
  }
}

const checkpoints = new Set([0, 39, 49, 89, 101, 139, 154, 179]);
const humanWin = ['stabilized', 180, 45, 55, 85, 880, 12] as const;
const mixedWin = ['stabilized', 180, 46, 49, 85, 873, 12] as const;
const idleWithMultipleBots = ['cooperation-incomplete', 180, 53, 55, 85, 572, undefined] as const;
const scenarios = [
  { name: 'two humans', seats: 2, humans: 2, policy: 'coordinated', final: humanWin },
  { name: 'three humans', seats: 3, humans: 3, policy: 'coordinated', final: humanWin },
  { name: 'four humans', seats: 4, humans: 4, policy: 'coordinated', final: humanWin },
  { name: 'two seats with a bot', seats: 2, humans: 1, policy: 'coordinated', final: mixedWin },
  { name: 'three seats with bots', seats: 3, humans: 1, policy: 'coordinated', final: mixedWin },
  { name: 'four seats with bots', seats: 4, humans: 1, policy: 'coordinated', final: mixedWin },
  { name: 'two inactive humans', seats: 2, humans: 2, policy: 'idle', final: ['meltdown', 50, 100, 20, 68, 239, undefined] },
  {
    name: 'idle human and one bot', seats: 2, humans: 1, policy: 'idle',
    final: ['cooperation-incomplete', 180, 61, 43, 85, 552, undefined],
  },
  { name: 'idle human and two bots', seats: 3, humans: 1, policy: 'idle', final: idleWithMultipleBots },
  { name: 'idle human and three bots', seats: 4, humans: 1, policy: 'idle', final: idleWithMultipleBots },
  {
    name: 'human only confirms with three bots', seats: 4, humans: 1, policy: 'confirm-only',
    final: ['stabilized', 180, 53, 57, 85, 874, 12],
  },
  {
    name: 'noncooperative humans', seats: 2, humans: 2, policy: 'resources-only',
    final: ['cooperation-incomplete', 180, 45, 55, 85, 580, undefined],
  },
  { name: 'two humans skip cooling malfunction response', seats: 2, humans: 2, policy: 'skip-malfunction', final: humanWin },
] as const;

it.each(scenarios)('records round pressure for $name', async ({ name, seats, humans, policy, final }) => {
  let now = 0;
  const harness = await startMultiplayerHarness({}, () => now);
  const dispatch = vi.spyOn(dispatcher, 'dispatchRoundAction');
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM, {
      crewSize: seats, protocolVersion: MULTIPLAYER_PROTOCOL_VERSION,
    });
    const crew = [host];
    const lobby = await waitForRoomState(host, (snapshot) => snapshot.roomCode !== undefined);
    for (let index = 1; index < humans; index++) {
      const roomId = await harness.resolveRoomCode(lobby.roomCode);
      expect(roomId).toBe(host.roomId);
      crew.push(await harness.joinRoom<SynchronizedRoomState>(roomId));
    }
    const room = matchMaker.getLocalRoomById(host.roomId);
    if (!(room instanceof ReactorRescueRoom)) throw new Error('Expected production room');
    const state = room.state;
    async function synchronized() {
      const expected = state.toJSON();
      await Promise.all(crew.map((client) => waitForRoomState(client, (snapshot) =>
        isDeepStrictEqual(snapshot.toJSON(), expected))));
    }
    vi.spyOn(room.clock, 'tick').mockImplementation(() => {});
    const intervals = vi.spyOn(room.clock, 'setInterval');
    await send(host, { scope: 'lobby', intent: { kind: 'launch-round' } }, 'lobby-not-ready');
    for (const [index, client] of crew.entries()) {
      await send(client, { scope: 'lobby', intent: { kind: 'select-role', role: PLAYER_ROLES[index]! } });
      await send(client, { scope: 'lobby', intent: { kind: 'set-ready', ready: true } });
    }
    await Promise.all(crew.map((client) => waitForRoomState(client, (snapshot) => snapshot.lobbyReady)));
    await synchronized();
    expect([...state.crew.values()].map(({ role, ready }) => ({ role, ready })))
      .toEqual(PLAYER_ROLES.slice(0, humans).map((role) => ({ role, ready: true })));
    await send(host, { scope: 'lobby', intent: { kind: 'launch-round' } });
    const timer = intervals.mock.results[0]?.value;
    const roundId = state.roundId;
    if (!timer || !roundId) throw new Error('Expected an initialized round');
    expect(state.crew.size).toBe(seats);
    const roster = [...state.crew.entries()].map(([seatId, { playerId, displayName, role, isBot }]) =>
      ({ seatId, playerId, displayName, role, isBot }));
    expect(roster.map(({ role }) => role)).toEqual(PLAYER_ROLES.slice(0, seats));
    expect(roster.map(({ isBot }) => isBot)).toEqual(Array.from({ length: seats }, (_, index) => index >= humans));
    expect([...state.crew.values()].filter((seat) => seat.isBot).map((seat) => seat.botOrigin))
      .toEqual(Array(seats - humans).fill('launch-fill'));
    expect(state).toMatchObject({ phase: 'active', elapsedTicks: 0, durationTicks: 180, temperature: 40, energy: 70, integrity: 90 });
    await synchronized();

    const trajectory: number[][] = [];
    const sample = () => trajectory.push([state.elapsedTicks, state.temperature, state.energy, state.integrity]);
    sample();
    const act = (client: CrewClient, intent: RoundIntent, rejection?: ActionRejectionCode) =>
      send(client, { scope: 'round', roundId, intent }, rejection);
    let completedAt: number | undefined;
    let routedAt = -6;
    let cooledAt = -4;
    let repairedAt = -5;
    for (let tick = 1; tick <= 180 && state.phase === 'active'; tick++) {
      now += 1_000;
      timer.tick(1_000);
      if (state.phase !== 'active') break;
      if (policy !== 'idle' && policy !== 'confirm-only' && !(policy === 'skip-malfunction' && tick >= 40 && tick <= 49)) {
        if (state.energy <= 48 && tick - routedAt >= 6) {
          const before = state.energy;
          await act(crew[1] ?? host, { kind: 'route-power' });
          expect(state.energy - before).toBe(humans > 1 ? 20 : 18);
          routedAt = tick;
        }
        if (state.temperature >= 55 && state.energy >= 6 && tick - cooledAt >= 4) {
          const before = state.temperature;
          await act(host, { kind: 'cool' });
          expect(before - state.temperature).toBe(12);
          cooledAt = tick;
        }
        if (state.integrity <= 80 && state.energy >= 8 && tick - repairedAt >= 5) {
          await act(crew[2] ?? host, { kind: 'repair' });
          repairedAt = tick;
        }
      }
      if (policy !== 'idle' && policy !== 'resources-only' && tick === 12 && !state.cooperationComplete) {
        if (!state.coordinatedRepairRequest) {
          await act(crew.at(-1)!, { kind: 'request-coordinated-repair' });
        }
        const request = state.coordinatedRepairRequest!;
        await synchronized();
        const requesterIndex = roster.findIndex(({ seatId }) => seatId === request.requestingSeatId);
        expect(requesterIndex).toBeGreaterThanOrEqual(0);
        const confirmation = { kind: 'confirm-coordinated-repair', cooperationRequestId: request.id } as const;
        const requester = crew[requesterIndex];
        if (requester) {
          const pending = state.toJSON();
          await act(requester, confirmation, 'same-seat');
          expect(state.toJSON()).toEqual(pending);
        }
        const hostSeat = state.hostSeatId;
        const confirmer = request.requestingSeatId === hostSeat ? crew[1] : host;
        if (confirmer) {
          await act(confirmer, confirmation);
          expect(state.cooperationComplete).toBe(true);
          await synchronized();
        }
      }
      if (state.cooperationComplete) completedAt ??= tick;
      if (checkpoints.has(tick)) {
        expect(state.elapsedTicks).toBe(tick);
        await synchronized();
        sample();
      }
    }
    sample();
    const outcome = await waitForRoomState(host, (snapshot) => snapshot.phase === 'ended');
    const actions = { human: new Map<string, number>(), bot: new Map<string, number>() };
    for (const [index, [, source, action]] of dispatch.mock.calls.entries()) {
      const result = dispatch.mock.results[index];
      if (source && result?.type === 'return' && result.value === undefined) {
        const { intent: { kind }, requestId } = action as Extract<ActionRequest, { scope: 'round' }>;
        if (source.kind === 'bot') {
          expect(roster.find(({ seatId }) => seatId === source.seatId)?.isBot).toBe(true);
          const decisionTick = Number(requestId.split(':').at(-1));
          expect(decisionTick).toBeGreaterThanOrEqual(2);
          expect(decisionTick).toBeLessThan(state.elapsedTicks);
          expect(decisionTick % 2).toBe(0);
        }
        const counts = actions[source.kind];
        counts.set(kind, (counts.get(kind) ?? 0) + 1);
      }
    }
    console.info(JSON.stringify({
      name, outcome: outcome.outcome, reason: outcome.outcomeReason, score: outcome.finalScore,
      completedAt, trajectory, human: Object.fromEntries(actions.human), bot: Object.fromEntries(actions.bot),
    }));
    const [reason, elapsedTicks, temperature, energy, integrity, finalScore, cooperationTick] = final;
    expect(outcome).toMatchObject({
      phase: 'ended', roundId, outcome: reason === 'stabilized' ? 'victory' : 'defeat', outcomeReason: reason,
      elapsedTicks, temperature, energy, integrity, finalScore, cooperationComplete: cooperationTick !== undefined,
    });
    expect(completedAt).toBe(cooperationTick);
    await synchronized();
    const summary = outcome.roundSummary?.toJSON();
    expect(summary).toEqual({
      roundId, elapsedTicks, finalScore, crew: roster,
      outcome: { result: outcome.outcome, reason },
      finalResources: { temperature, energy, integrity },
      cooperationComplete: cooperationTick !== undefined,
      scoreBreakdown: {
        survival: Math.floor(elapsedTicks * 300 / 180), integrity: integrity * 2, energy,
        stability: 100 - temperature, cooperation: cooperationTick === undefined ? 0 : 100,
        victory: reason === 'stabilized' ? 200 : 0,
      },
    });
    const terminal = state.toJSON();
    expect(timer.active).toBe(false);
    timer.tick(1_000);
    await act(host, { kind: 'cool' }, 'wrong-phase');
    expect(state.toJSON()).toEqual(terminal);
    await synchronized();
    for (const client of crew) expect(client.state.roundSummary?.toJSON()).toEqual(summary);
    if (humans < seats) {
      expect(actions.bot.get('route-power')).toBeGreaterThan(0);
      expect(actions.bot.get('request-coordinated-repair')).toBeGreaterThan(0);
      expect(actions.bot.has('confirm-coordinated-repair')).toBe(false);
    }
    if (policy === 'confirm-only') expect([...actions.human]).toEqual([['confirm-coordinated-repair', 1]]);
    if (policy === 'idle') expect(actions.human.size).toBe(0);
    if (policy === 'skip-malfunction') expect(trajectory).toContainEqual([49, 66, 55, 100]);
  } finally {
    dispatch.mockRestore();
    await harness.close();
  }
}, 10_000);
