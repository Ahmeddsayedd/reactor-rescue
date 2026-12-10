import { matchMaker } from '@colyseus/core';
import { Client, type Room, type SeatReservation } from '@colyseus/sdk';
import { expect, it, vi } from 'vitest';
import { createRoomConnection } from '../../client/src/room-connection.ts';
import {
  ACTION_ACKNOWLEDGEMENT_MESSAGE, ADMISSION_UNAVAILABLE_MATCHMAKE_CODE,
  IDENTITY_CLAIM_MATCHMAKE_CODE, MULTIPLAYER_PROTOCOL_VERSION, REACTOR_RESCUE_ROOM, ROOM_FULL_MATCHMAKE_CODE,
  type ActionAcknowledgement, type RoundIntent,
} from '../../shared/src/multiplayer.ts';
import { sendGameplayAction, startMultiplayerHarness, waitForRoomState } from '../test/multiplayer-harness.ts';
import { reactorScenario, type ReactorScenarioOptions, type ReactorScenarioStep } from '../test/reactor-scenario.ts';
import * as botPolicy from './bot-decision.ts';
import { ReactorRescueRoom } from './reactor-rescue-room.ts';
import type { SynchronizedRoomState } from './room-state.ts';
import * as roundActions from './round-action-dispatcher.ts';
import * as teamScore from './team-score.ts';

type ClientRoom = Room<unknown, SynchronizedRoomState>;

type TestAction = { requestId: string; intent: Record<string, unknown> }
  & ({ scope?: 'lobby' } | { scope: 'round'; roundId: string });

async function sendActions(client: ClientRoom, ...actions: TestAction[]) {
  const replies: ActionAcknowledgement[] = [];
  const unsubscribe = client.onMessage<ActionAcknowledgement>(ACTION_ACKNOWLEDGEMENT_MESSAGE, (ack) => replies.push(ack));
  try {
    for (const action of actions) sendGameplayAction(client, { scope: 'lobby', ...action });
    await vi.waitFor(() => expect(replies).toHaveLength(actions.length));
    return replies;
  } finally {
    unsubscribe();
  }
}

const launch = { requestId: 'launch', intent: { kind: 'launch-round' } };
const twoSeats = { crewSize: 2, protocolVersion: MULTIPLAYER_PROTOCOL_VERSION } as const;

it('schedules bots on even ticks in seat order through the common dispatcher, independently per room', async () => {
  const harness = await startMultiplayerHarness({});
  const decisions = vi.spyOn(botPolicy, 'decideBotAction');
  const dispatch = vi.spyOn(roundActions, 'dispatchRoundAction');
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM, {
      crewSize: 3, protocolVersion: MULTIPLAYER_PROTOCOL_VERSION,
    });
    const other = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM, {
      crewSize: 2, protocolVersion: MULTIPLAYER_PROTOCOL_VERSION,
    });
    const crew = controlRoomClock(host);
    const independent = controlRoomClock(other);
    await ready(host, 'engineer');
    await ready(other, 'engineer');
    expect(await sendActions(host, { requestId: 'add', intent: { kind: 'add-bot' } }))
      .toEqual([expect.objectContaining({ result: 'accepted' })]);
    expect(crew.scheduled).not.toHaveBeenCalled();
    expect(decisions).not.toHaveBeenCalled();
    await sendActions(host, launch);
    await sendActions(other, launch);
    const timer = crew.scheduled.mock.results[0]?.value;
    const otherTimer = independent.scheduled.mock.results[0]?.value;
    if (!timer || !otherTimer) throw new Error('Expected round timers');
    expect(crew.scheduled).toHaveBeenCalledTimes(1);
    expect(independent.scheduled).toHaveBeenCalledTimes(1);
    const { roundId } = crew.room.state;
    const bots = [...crew.room.state.crew.entries()].filter(([, seat]) => seat.isBot).map(([id]) => id);
    expect(bots).toHaveLength(2);
    timer.tick(1_000);
    expect(decisions).not.toHaveBeenCalled();
    timer.tick(1_000);
    expect(decisions.mock.calls.map(([, , seatId, requestId]) => [seatId, requestId])).toEqual(
      bots.map((seatId) => [seatId, `bot:${roundId}:${seatId}:2`]),
    );
    expect(dispatch.mock.calls.map(([, source, action]) => [source, action])).toEqual([
      [{ kind: 'bot', seatId: bots[0] }, {
        scope: 'round', roundId, requestId: `bot:${roundId}:${bots[0]}:2`,
        intent: { kind: 'request-coordinated-repair' },
      }],
    ]);
    expect(await waitForRoomState(host, (state) => Boolean(state.coordinatedRepairRequest))).toMatchObject({
      elapsedTicks: 2, cooperationComplete: false, energy: 68, integrity: 90,
    });
    expect(await sendActions(host, {
      scope: 'round', roundId: roundId!, requestId: 'human-confirm',
      intent: { kind: 'confirm-coordinated-repair', cooperationRequestId: `${roundId}:2` },
    })).toEqual([expect.objectContaining({ result: 'accepted' })]);
    expect(await waitForRoomState(host, (state) => state.cooperationComplete)).toMatchObject({
      elapsedTicks: 2, temperature: 42, energy: 60, integrity: 100,
    });
    expect(independent.room.state).toMatchObject({ elapsedTicks: 0, energy: 70, cooperationComplete: false });
    timer.tick(1_000);
    expect(decisions).toHaveBeenCalledTimes(2);
    timer.tick(1_000);
    expect(decisions).toHaveBeenCalledTimes(4);
    expect(dispatch).toHaveBeenCalledTimes(2);
    decisions.mockReturnValueOnce({
      priority: 'normal',
      action: { scope: 'round', roundId: 'stale-round', requestId: 'stale-bot-action', intent: { kind: 'route-power' } },
    });
    timer.tick(1_000);
    timer.tick(1_000);
    expect(decisions).toHaveBeenCalledTimes(6);
    expect(dispatch).toHaveBeenCalledTimes(3);
    expect(dispatch.mock.lastCall?.[1]).toEqual({ kind: 'bot', seatId: bots[0] });
    expect(dispatch.mock.results.at(-1)?.value).toBe('wrong-round');
    expect(crew.room.state).toMatchObject({ elapsedTicks: 6, temperature: 46, energy: 56 });
    otherTimer.tick(1_000);
    otherTimer.tick(1_000);
    expect(independent.room.state.coordinatedRepairRequest).toMatchObject({ id: `${independent.room.state.roundId}:2` });
    expect(crew.room.state.coordinatedRepairRequest).toBeUndefined();
    expect(decisions.mock.lastCall?.[3]).toBe(
      `bot:${independent.room.state.roundId}:${decisions.mock.lastCall?.[2]}:2`,
    );
    await other.leave();
    await vi.waitFor(() => expect(otherTimer.active).toBe(false));
    const decisionCount = decisions.mock.calls.length;
    otherTimer.tick(1_000);
    expect(decisions).toHaveBeenCalledTimes(decisionCount);
  } finally {
    decisions.mockRestore();
    dispatch.mockRestore();
    await harness.close();
  }
}, 10_000);

it('wins a full round with one human Engineer and one bot Operator through gameplay actions', async () => {
  let now = 0;
  const harness = await startMultiplayerHarness({}, () => now);
  const decisions = vi.spyOn(botPolicy, 'decideBotAction');
  const score = vi.spyOn(teamScore, 'calculateTeamScoreBreakdown');
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM, {
      crewSize: 2, protocolVersion: MULTIPLAYER_PROTOCOL_VERSION,
    });
    const { room, scheduled } = controlRoomClock(host);
    await ready(host, 'engineer');
    expect(room.state.finalScore).toBeUndefined();
    expect(room.state.roundSummary).toBeUndefined();
    await sendActions(host, launch);
    const { roundId } = room.state;
    const timer = scheduled.mock.results[0]?.value;
    const advanceRound = scheduled.mock.calls[0]?.[0];
    if (!roundId || !timer || !advanceRound) throw new Error('Expected an active round');
    const send = async (requestId: string, intent: RoundIntent) => {
      expect(await sendActions(host, { scope: 'round', roundId, requestId, intent }))
        .toEqual([expect.objectContaining({ result: 'accepted' })]);
    };
    now = 1_000;
    timer.tick(1_000);
    await send('cooperate', { kind: 'request-coordinated-repair' });
    now = 2_000;
    timer.tick(1_000);
    expect(await waitForRoomState(host, (state) => state.cooperationComplete)).toMatchObject({
      elapsedTicks: 2, energy: 60, integrity: 100,
    });
    expect(decisions.mock.results[0]?.value?.action.intent.kind).toBe('confirm-coordinated-repair');

    for (let tick = 3; tick < 180; tick++) {
      now = tick * 1_000;
      timer.tick(1_000);
      if (tick % 10 === 5) {
        await send(`route-${tick}`, { kind: 'route-power' });
        await send(`cool-${tick}`, { kind: 'cool' });
      }
    }
    expect(room.state).toMatchObject({ phase: 'active', elapsedTicks: 179 });
    expect(room.state.finalScore).toBeUndefined();
    expect(room.state.roundSummary).toBeUndefined();
    expect(score).not.toHaveBeenCalled();
    expect(decisions).toHaveBeenCalledTimes(89);
    timer.tick(1_000);
    const outcome = await waitForRoomState(host, (state) => state.phase === 'ended');
    expect(outcome).toMatchObject({
      elapsedTicks: 180, outcome: 'victory', outcomeReason: 'stabilized', cooperationComplete: true,
    });
    expect(score).toHaveBeenCalledExactlyOnceWith({
      outcome: { result: 'victory', reason: 'stabilized' },
      elapsedTicks: 180,
      finalResources: expect.objectContaining({
        temperature: outcome.temperature, energy: outcome.energy, integrity: outcome.integrity,
      }),
      cooperationComplete: true,
    });
    expect(outcome.finalScore).toBe(score.mock.results[0]?.value?.total);
    expect(outcome.roundSummary?.toJSON()).toMatchObject({
      roundId, finalScore: outcome.finalScore, cooperationComplete: true,
      crew: [
        { seatId: room.state.hostSeatId, displayName: 'Player 1', role: 'engineer', isBot: false },
        { displayName: 'Bot 2', role: 'operator', isBot: true },
      ],
    });
    expect(timer.active).toBe(false);
    expect(outcome.coordinatedRepairRequest).toBeUndefined();
    expect(outcome.emergencyShutdownRequest).toBeUndefined();
    const finished = room.state.toJSON();
    const summary = room.state.roundSummary;
    timer.tick(1_000);
    advanceRound();
    expect(await sendActions(host, {
      scope: 'round', roundId, requestId: 'after-finish', intent: { kind: 'route-power' },
    })).toEqual([expect.objectContaining({ result: 'rejected', code: 'wrong-phase' })]);
    expect(score).toHaveBeenCalledTimes(1);
    expect(decisions).toHaveBeenCalledTimes(89);
    expect(room.state.roundSummary).toBe(summary);
    expect(room.state.toJSON()).toEqual(finished);
    expect(await sendActions(host, { requestId: 'replay-victory', intent: { kind: 'replay', roundId } }))
      .toEqual([expect.objectContaining({ result: 'accepted' })]);
    const lobby = await waitForRoomState(host, (state) => state.phase === 'lobby');
    expect(lobby).toMatchObject({ roomCode: outcome.roomCode, elapsedTicks: 0, lobbyReady: false });
    expect(lobby.roundSummary?.toJSON()).toEqual(summary?.toJSON());
    expect(lobby.crew.size).toBe(1);
    expect(scheduled).toHaveBeenCalledTimes(1);
  } finally {
    decisions.mockRestore();
    score.mockRestore();
    await harness.close();
  }
}, 10_000);

it('replays a defeat in the same room and rejects previous-round actions and timer callbacks after relaunch', async () => {
  const harness = await startMultiplayerHarness({});
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM, twoSeats);
    const guest = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    const { room, scheduled } = controlRoomClock(host);
    await ready(host, 'engineer');
    await ready(guest, 'operator');
    expect(await sendActions(host, { requestId: 'lobby-replay', intent: { kind: 'replay', roundId: 'old' } }))
      .toEqual([expect.objectContaining({ code: 'wrong-phase' })]);
    expect(await sendActions(host, launch)).toEqual([expect.objectContaining({ result: 'accepted' })]);
    const { roundId, roomCode, hostSeatId } = room.state;
    const timer = scheduled.mock.results[0]?.value;
    const staleCallback = scheduled.mock.calls[0]?.[0];
    if (!roundId || !timer || !staleCallback) throw new Error('Expected the first round');
    const replay = { requestId: 'replay-defeat', intent: { kind: 'replay', roundId } };
    const priorSeats = [...room.state.crew.entries()].map(([id, seat]) => [id, seat.toJSON()] as const);
    expect(await sendActions(host, replay)).toEqual([expect.objectContaining({ code: 'wrong-phase' })]);
    const action = { scope: 'round', roundId, requestId: 'cool-once', intent: { kind: 'cool' } } as const;
    expect(await sendActions(host, action)).toEqual([expect.objectContaining({ result: 'accepted' })]);
    for (let tick = 0; tick < 180 && timer.active; tick++) timer.tick(1_000);
    expect(timer.active).toBe(false);
    expect(room.state.outcome).toBe('defeat');
    const summary = room.state.roundSummary;
    expect(summary?.roundId).toBe(roundId);

    expect(await sendActions(guest, replay)).toEqual([expect.objectContaining({ code: 'host-required' })]);
    expect(await sendActions(host, { ...replay, intent: { kind: 'replay', roundId: 'older-round' } }))
      .toEqual([expect.objectContaining({ code: 'wrong-round' })]);
    expect(await sendActions(host, replay, replay)).toEqual([
      expect.objectContaining({ result: 'accepted' }), expect.objectContaining({ code: 'wrong-phase' }),
    ]);
    for (const client of [host, guest]) {
      const lobby = await waitForRoomState(client, (state) => state.phase === 'lobby');
      expect(lobby).toMatchObject({ roomCode, hostSeatId, crewSize: 2, lobbyReady: false, elapsedTicks: 0 });
      expect(lobby.roundId).toBeUndefined();
      expect(lobby.outcome).toBeUndefined();
      expect(lobby.finalScore).toBeUndefined();
      expect(lobby.roundSummary?.toJSON()).toEqual(summary?.toJSON());
      expect([...lobby.crew.entries()].map(([id, seat]) => [id, seat.toJSON()])).toEqual(
        priorSeats.map(([id, seat]) => [id, { ...seat, ready: false }]),
      );
    }
    staleCallback();
    expect(room.state.elapsedTicks).toBe(0);
    expect(scheduled).toHaveBeenCalledTimes(1);
    expect(await sendActions(host, launch)).toEqual([expect.objectContaining({ code: 'lobby-not-ready' })]);
    expect(await sendActions(host, action)).toEqual([expect.objectContaining({ code: 'wrong-phase' })]);
    await ready(host, 'engineer');
    await ready(guest, 'operator');
    expect(await sendActions(host, launch, launch)).toEqual([
      expect.objectContaining({ result: 'accepted' }), expect.objectContaining({ code: 'wrong-phase' }),
    ]);
    expect(scheduled).toHaveBeenCalledTimes(2);
    const nextRoundId = room.state.roundId;
    expect(nextRoundId).toBeDefined();
    expect(nextRoundId).not.toBe(roundId);
    const nextTimer = scheduled.mock.results[1]?.value;
    if (!nextTimer || !nextRoundId) throw new Error('Expected a new round');
    for (const client of [host, guest]) {
      const active = await waitForRoomState(client, (state) => state.phase === 'active' && state.roundId === nextRoundId);
      expect(active).toMatchObject({ elapsedTicks: 0, temperature: 40, energy: 70, integrity: 90, cooperationComplete: false });
      expect(active.roundSummary).toBeUndefined();
      expect(active.reactorEvents.map(({ kind }) => kind)).toEqual(['round-started']);
    }
    staleCallback();
    expect(room.state.elapsedTicks).toBe(0);
    expect(nextTimer.active).toBe(true);
    const beforeDelayedAction = room.state.toJSON();
    expect(await sendActions(host, action)).toEqual([expect.objectContaining({ code: 'wrong-round' })]);
    expect(room.state.toJSON()).toEqual(beforeDelayedAction);
    expect(await sendActions(host, { ...action, roundId: nextRoundId }))
      .toEqual([expect.objectContaining({ result: 'accepted' })]);
    nextTimer.tick(1_000);
    expect(room.state).toMatchObject({ elapsedTicks: 1, temperature: 29, energy: 63 });
  } finally {
    await harness.close();
  }
}, 10_000);

it('retains configured bot seats and refills launch vacancies on the next launch', async () => {
  const harness = await startMultiplayerHarness({});
  const decisions = vi.spyOn(botPolicy, 'decideBotAction');
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM, { ...twoSeats, crewSize: 3 });
    const { room, scheduled } = controlRoomClock(host);
    await ready(host, 'engineer');
    expect(await sendActions(host, { requestId: 'add-bot', intent: { kind: 'add-bot' } }))
      .toEqual([expect.objectContaining({ result: 'accepted' })]);
    await sendActions(host, launch);
    const { roundId } = room.state;
    const timer = scheduled.mock.results[0]?.value;
    const staleCallback = scheduled.mock.calls[0]?.[0];
    const configured = [...room.state.crew.entries()].find(([, seat]) => seat.botOrigin === 'lobby');
    const launchFill = [...room.state.crew.entries()].find(([, seat]) => seat.botOrigin === 'launch-fill');
    if (!roundId || !timer || !staleCallback || !configured || !launchFill) throw new Error('Expected a round with both kinds of bot seats');
    const [configuredId, configuredSeat] = configured;
    const [launchFillId] = launchFill;
    for (let tick = 0; tick < 180 && timer.active; tick++) timer.tick(1_000);
    expect(timer.active).toBe(false);
    decisions.mockClear();
    expect(await sendActions(host, { requestId: 'replay-bots', intent: { kind: 'replay', roundId } }))
      .toEqual([expect.objectContaining({ result: 'accepted' })]);
    const lobby = await waitForRoomState(host, (state) => state.phase === 'lobby');
    expect(lobby.crew.get(configuredId)?.toJSON()).toEqual(configuredSeat.toJSON());
    expect(lobby.crew.get(configuredId)?.ready).toBe(true);
    expect(lobby.crew.has(launchFillId)).toBe(false);
    expect(lobby.roundSummary?.crew.map(({ seatId }) => seatId)).toContain(launchFillId);
    staleCallback();
    expect(decisions).not.toHaveBeenCalled();
    await ready(host, 'engineer');
    await sendActions(host, launch);
    const nextTimer = scheduled.mock.results[1]?.value;
    if (!nextTimer) throw new Error('Expected the next round timer');
    const nextRoundId = room.state.roundId;
    expect(nextRoundId).not.toBe(roundId);
    expect(room.state.crew.get(configuredId)).toBe(configuredSeat);
    const nextFill = [...room.state.crew.entries()].find(([, seat]) => seat.botOrigin === 'launch-fill');
    expect(nextFill?.[0]).toBeDefined();
    expect(nextFill?.[0]).not.toBe(launchFillId);
    expect(nextFill?.[1].role).toBe('technician');
    staleCallback();
    expect(room.state.elapsedTicks).toBe(0);
    nextTimer.tick(1_000);
    staleCallback();
    expect(room.state.cooperationComplete).toBe(false);
    expect(decisions).not.toHaveBeenCalled();
    nextTimer.tick(1_000);
    expect(room.state.cooperationComplete).toBe(false);
    expect(room.state.coordinatedRepairRequest).toMatchObject({ requestingSeatId: configuredId });
    expect(decisions.mock.calls.map(([, , seatId, requestId]) => [seatId, requestId])).toEqual([
      [configuredId, `bot:${nextRoundId}:${configuredId}:2`],
      [nextFill?.[0], `bot:${nextRoundId}:${nextFill?.[0]}:2`],
    ]);
    expect(await sendActions(host, {
      scope: 'round', roundId: nextRoundId!, requestId: 'replay-confirm',
      intent: { kind: 'confirm-coordinated-repair', cooperationRequestId: `${nextRoundId}:2` },
    })).toEqual([expect.objectContaining({ result: 'accepted' })]);
    expect(room.state.cooperationComplete).toBe(true);
    expect(scheduled).toHaveBeenCalledTimes(2);
  } finally {
    decisions.mockRestore();
    await harness.close();
  }
}, 10_000);

it('validates, deduplicates, and synchronizes cooling across SDK clients', async () => {
  const harness = await startMultiplayerHarness({});
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM, twoSeats);
    const guest = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    const { room, scheduled } = controlRoomClock(host);
    const request = { scope: 'round', requestId: 'gameplay', roundId: 'old', intent: { kind: 'cool' } };
    const replies: ActionAcknowledgement[] = [];
    const guestReplies: ActionAcknowledgement[] = [];
    host.onMessage<ActionAcknowledgement>(ACTION_ACKNOWLEDGEMENT_MESSAGE, (ack) => {
      if (ack.scope === 'round') replies.push(ack);
    });
    sendGameplayAction(host, request);
    await vi.waitFor(() => expect(replies[0]).toMatchObject({ result: 'rejected', code: 'wrong-phase' }));
    await ready(host, 'engineer');
    await ready(guest, 'operator');
    await sendActions(host, launch);
    const roundId = room.state.roundId;
    expect(roundId).toBeDefined();
    sendGameplayAction(host, request);
    sendGameplayAction(host, { ...request, roundId, actorId: room.state.hostSeatId });
    sendGameplayAction(host, { ...request, roundId, intent: { kind: 'cool', amount: 100 } });
    sendGameplayAction(host, { ...request, roundId });
    sendGameplayAction(host, { ...request, roundId });
    sendGameplayAction(host, { ...request, roundId, requestId: 'again' });
    sendGameplayAction(host, { ...request, roundId, intent: { kind: 'repair' } });
    guest.onMessage<ActionAcknowledgement>(ACTION_ACKNOWLEDGEMENT_MESSAGE, (ack) => guestReplies.push(ack));
    await vi.waitFor(() => expect(replies).toHaveLength(8));
    expect(guestReplies).toEqual([]);
    expect(replies.slice(1, 4)).toEqual([
      expect.objectContaining({ result: 'rejected', code: 'wrong-round' }),
      expect.objectContaining({ result: 'rejected', code: 'identity-claim-not-allowed' }),
      expect.objectContaining({ result: 'rejected', code: 'invalid-payload' }),
    ]);
    expect(replies[4]).toEqual({ scope: 'round', requestId: request.requestId, roundId, result: 'accepted' });
    expect(replies[5]).toEqual(replies[4]);
    expect(replies[6]).toMatchObject({ result: 'rejected', code: 'on-cooldown' });
    expect(replies[7]).toEqual({
      scope: 'round', requestId: request.requestId, roundId, result: 'rejected', code: 'request-id-conflict',
    });
    async function expectReadings(temperature: number, energy: number, elapsedTicks = 0, integrity = 90) {
      const matches = (state: SynchronizedRoomState) =>
        state.temperature === temperature && state.energy === energy && state.elapsedTicks === elapsedTicks;
      const [hostState, guestState] = await Promise.all([
        waitForRoomState(host, matches),
        waitForRoomState(guest, matches),
      ]);
      expect(hostState.toJSON()).toEqual(guestState.toJSON());
      expect(room.state).toMatchObject({ temperature, energy, elapsedTicks, integrity });
    }

    await expectReadings(28, 64);
    sendGameplayAction(guest, { ...request, roundId });
    await vi.waitFor(() => expect(guestReplies).toEqual([replies[4]]));
    expect(replies).toHaveLength(8);
    await expectReadings(18, 58);

    const timer = scheduled.mock.results[0]?.value;
    if (!timer) throw new Error('Expected the round timer');
    for (let tick = 0; tick < 4; tick++) timer.tick(1_000);
    sendGameplayAction(host, { ...request, roundId });
    await vi.waitFor(() => expect(replies[8]).toEqual(replies[4]));
    await expectReadings(22, 54, 4);

    for (let tick = 4; tick < 53; tick++) timer.tick(1_000);
    const before = room.state.toJSON();
    sendGameplayAction(host, { ...request, roundId, requestId: 'low-energy' });
    await vi.waitFor(() => expect(replies[9]).toMatchObject({ result: 'rejected', code: 'insufficient-energy' }));
    expect(room.state.toJSON()).toEqual(before);
    await expectReadings(81, 5, 53, 86);
  } finally {
    await harness.close();
  }
});

function controlRoomClock(client: ClientRoom) {
  const room = matchMaker.getLocalRoomById(client.roomId);
  if (!(room instanceof ReactorRescueRoom)) throw new Error('Expected production room');
  // Keep the real patch transport running while tests advance only the round timer.
  vi.spyOn(room.clock, 'tick').mockImplementation(() => {});
  const scheduled = vi.spyOn(room.clock, 'setInterval');
  return { room, scheduled };
}

it('synchronizes power routing and cooling with independent cooldowns and idempotent retries', async () => {
  const harness = await startMultiplayerHarness({});
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM, twoSeats);
    const guest = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    const { room, scheduled } = controlRoomClock(host);
    await ready(host, 'operator');
    await ready(guest, 'technician');
    await sendActions(host, launch);
    const { roundId } = room.state;
    if (!roundId) throw new Error('Expected an active round');
    const route = { scope: 'round', roundId, requestId: 'route', intent: { kind: 'route-power' } } as const;
    const acceptedRoute = { scope: 'round', roundId, requestId: 'route', result: 'accepted' };

    async function expectReadings(temperature: number, energy: number) {
      await Promise.all([host, guest].map((client) => waitForRoomState(client, (state) =>
        state.temperature === temperature && state.energy === energy)));
      expect(room.state).toMatchObject({ temperature, energy, integrity: 90 });
    }

    expect(await sendActions(host, route, route)).toEqual([acceptedRoute, acceptedRoute]);
    await expectReadings(41, 90);
    const before = room.state.toJSON();
    expect(await sendActions(host,
      { ...route, requestId: 'second' },
      { ...route, requestId: 'malformed', intent: { kind: 'route-power', energy: 100 } },
      { ...route, requestId: 'stale', roundId: 'old' },
    )).toEqual([
      expect.objectContaining({ result: 'rejected', code: 'on-cooldown' }),
      expect.objectContaining({ result: 'rejected', code: 'invalid-payload' }),
      expect.objectContaining({ result: 'rejected', code: 'wrong-round' }),
    ]);
    expect(room.state.toJSON()).toEqual(before);
    expect(await sendActions(host, { ...route, requestId: 'cool', intent: { kind: 'cool' } }))
      .toEqual([expect.objectContaining({ result: 'accepted' })]);
    await expectReadings(31, 84);

    const timer = scheduled.mock.results[0]?.value;
    if (!timer) throw new Error('Expected the round timer');
    for (let tick = 0; tick < 6; tick++) timer.tick(1_000);
    expect(await sendActions(host, route)).toEqual([acceptedRoute]);
    await expectReadings(37, 78);
    expect(await sendActions(guest, route)).toEqual([acceptedRoute]);
    await expectReadings(38, 96);
    expect(await sendActions(host, { ...route, requestId: 'fresh' }))
      .toEqual([expect.objectContaining({ result: 'accepted' })]);
    await expectReadings(39, 100);
  } finally {
    await harness.close();
  }
});

it('synchronizes repairs with cooling and power routing and rejects spoofed or duplicate effects', async () => {
  const harness = await startMultiplayerHarness({});
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM, twoSeats);
    const guest = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    const { room, scheduled } = controlRoomClock(host);
    await ready(host, 'engineer');
    await ready(guest, 'technician');
    await sendActions(host, launch);
    const { roundId } = room.state;
    if (!roundId) throw new Error('Expected an active round');
    const repair = { scope: 'round', roundId, requestId: 'repair', intent: { kind: 'repair' } } as const;
    const acceptedRepair = { scope: 'round', roundId, requestId: 'repair', result: 'accepted' };
    const timer = scheduled.mock.results[0]?.value;
    if (!timer) throw new Error('Expected the round timer');

    async function expectReadings(temperature: number, energy: number, integrity: number) {
      await Promise.all([host, guest].map((client) => waitForRoomState(client, (state) =>
        state.temperature === temperature && state.energy === energy && state.integrity === integrity)));
      expect(room.state).toMatchObject({ temperature, energy, integrity });
    }

    for (let tick = 0; tick < 48; tick++) timer.tick(1_000);
    await expectReadings(97, 22, 72);
    const before = room.state.toJSON();
    const spoofedRepair = { ...repair, intent: { kind: 'repair', role: 'technician' } };
    expect(await sendActions(host, spoofedRepair))
      .toEqual([expect.objectContaining({ result: 'rejected', code: 'identity-claim-not-allowed' })]);
    expect(room.state.toJSON()).toEqual(before);

    expect(await sendActions(guest, repair, repair)).toEqual([acceptedRepair, acceptedRepair]);
    await expectReadings(97, 14, 86);
    expect(await sendActions(host, repair)).toEqual([acceptedRepair]);
    await expectReadings(97, 6, 96);
    expect(await sendActions(host, { ...repair, requestId: 'early' }))
      .toEqual([expect.objectContaining({ result: 'rejected', code: 'on-cooldown' })]);
    expect(await sendActions(host,
      { ...repair, requestId: 'route', intent: { kind: 'route-power' } },
      { ...repair, requestId: 'cool', intent: { kind: 'cool' } },
    )).toEqual([expect.objectContaining({ result: 'accepted' }), expect.objectContaining({ result: 'accepted' })]);
    await expectReadings(86, 18, 96);

    for (let tick = 0; tick < 5; tick++) timer.tick(1_000);
    expect(await sendActions(guest, repair)).toEqual([acceptedRepair]);
    await expectReadings(92, 13, 86);
    expect(await sendActions(guest, { ...repair, requestId: 'fresh' }))
      .toEqual([expect.objectContaining({ result: 'accepted' })]);
    await expectReadings(92, 5, 100);
    const lowEnergy = room.state.toJSON();
    expect(await sendActions(host, { ...repair, requestId: 'unfunded' }))
      .toEqual([expect.objectContaining({ result: 'rejected', code: 'insufficient-energy' })]);
    expect(room.state.toJSON()).toEqual(lowEnergy);
  } finally {
    await harness.close();
  }
});

it('synchronizes coordinated repair, isolates rooms, and rejects self-assists and retries without extra effects', async () => {
  const harness = await startMultiplayerHarness({});
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM, twoSeats);
    const guest = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    const solo = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM, twoSeats);
    const observer = await harness.joinRoom<SynchronizedRoomState>(solo.roomId);
    const { room, scheduled } = controlRoomClock(host);
    const { room: soloRoom, scheduled: soloScheduled } = controlRoomClock(solo);
    await ready(host, 'commander');
    await ready(guest, 'technician');
    await ready(solo, 'engineer');
    await ready(observer, 'operator');
    await sendActions(host, launch);
    await sendActions(solo, launch);
    const { roundId } = room.state;
    const soloRoundId = soloRoom.state.roundId;
    if (!roundId || !soloRoundId) throw new Error('Expected two active rounds');

    const open = { scope: 'round', roundId, requestId: 'open', intent: { kind: 'request-coordinated-repair' } } as const;
    expect(await sendActions(host, open, open))
      .toEqual([expect.objectContaining({ result: 'accepted' }), expect.objectContaining({ result: 'accepted' })]);
    const pending = room.state.coordinatedRepairRequest;
    if (!pending) throw new Error('Expected a pending repair request');
    expect(pending.toJSON()).toEqual({ id: expect.any(String), requestingSeatId: room.state.hostSeatId, lastEligibleTick: 10 });
    await Promise.all([host, guest].map((client) => waitForRoomState(client, (state) =>
      state.coordinatedRepairRequest?.id === pending.id && state.coordinatedRepairRequest.lastEligibleTick === 10)));

    const confirm = {
      scope: 'round', roundId, requestId: 'confirm',
      intent: { kind: 'confirm-coordinated-repair', cooperationRequestId: pending.id },
    } as const;
    const before = room.state.toJSON();
    expect(await sendActions(host, confirm)).toEqual([expect.objectContaining({ code: 'same-seat' })]);
    expect(await sendActions(guest, { ...open, requestId: 'other-open' }))
      .toEqual([expect.objectContaining({ code: 'repair-request-already-open' })]);
    expect(room.state.toJSON()).toEqual(before);
    const otherBefore = soloRoom.state.toJSON();
    expect(await sendActions(solo, { ...confirm, roundId: soloRoundId }))
      .toEqual([expect.objectContaining({ code: 'repair-request-not-active' })]);
    expect(soloRoom.state.toJSON()).toEqual(otherBefore);

    const timer = scheduled.mock.results[0]?.value;
    if (!timer) throw new Error('Expected the round timer');
    for (let tick = 0; tick < 10; tick++) timer.tick(1_000);
    const accepted = { scope: 'round', roundId, requestId: 'confirm', result: 'accepted' };
    expect(await sendActions(guest, confirm, confirm)).toEqual([accepted, accepted]);
    await Promise.all([host, guest].map((client) => waitForRoomState(client, (state) =>
      state.cooperationComplete && !state.coordinatedRepairRequest && state.energy === 52 && state.integrity === 100)));
    const after = room.state.toJSON();
    expect(after.reactorEvents.filter((event) => event.requestType === 'coordinated-repair').map((event) => event.kind))
      .toEqual(['request-opened', 'request-completed']);
    expect(await sendActions(guest, { ...confirm, requestId: 'another-confirm' }, { ...open, requestId: 'another-open' }))
      .toEqual([
        expect.objectContaining({ code: 'cooperation-already-complete' }),
        expect.objectContaining({ code: 'cooperation-already-complete' }),
      ]);
    expect(room.state.toJSON()).toEqual(after);
    expect(soloRoom.state.toJSON()).toEqual(otherBefore);

    expect(await sendActions(solo, { ...open, roundId: soloRoundId }))
      .toEqual([expect.objectContaining({ result: 'accepted' })]);
    const soloPending = await waitForRoomState(solo, (state) => state.coordinatedRepairRequest?.lastEligibleTick === 8);
    const soloRequestId = soloPending.coordinatedRepairRequest?.id;
    expect(soloRequestId).toBeDefined();
    expect(await sendActions(solo, {
      ...confirm, roundId: soloRoundId, requestId: 'self',
      intent: { ...confirm.intent, cooperationRequestId: soloRequestId },
    })).toEqual([expect.objectContaining({ code: 'same-seat' })]);
    const soloTimer = soloScheduled.mock.results[0]?.value;
    if (!soloTimer) throw new Error('Expected the solo round timer');
    for (let tick = 0; tick < 9; tick++) soloTimer.tick(1_000);
    await waitForRoomState(solo, (state) =>
      state.elapsedTicks === 9 && !state.coordinatedRepairRequest && !state.cooperationComplete);
    expect(room.state.toJSON()).toEqual(after);
  } finally {
    await harness.close();
  }
});

it('synchronizes emergency shutdown across clients and isolates requests by room and round', async () => {
  const harness = await startMultiplayerHarness({});
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM, twoSeats);
    const guest = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    const solo = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM, twoSeats);
    const observer = await harness.joinRoom<SynchronizedRoomState>(solo.roomId);
    const { room, scheduled } = controlRoomClock(host);
    const { room: soloRoom, scheduled: soloScheduled } = controlRoomClock(solo);
    await ready(host, 'commander');
    await ready(guest, 'technician');
    await ready(solo, 'operator');
    await ready(observer, 'engineer');
    await sendActions(host, launch);
    await sendActions(solo, launch);
    const { roundId } = room.state;
    const soloRoundId = soloRoom.state.roundId;
    const timer = scheduled.mock.results[0]?.value;
    const soloTimer = soloScheduled.mock.results[0]?.value;
    if (!roundId || !soloRoundId || !timer || !soloTimer) throw new Error('Expected two active rounds');

    const arm = { scope: 'round', roundId, requestId: 'arm', intent: { kind: 'arm-emergency-shutdown' } } as const;
    for (let tick = 0; tick < 39; tick++) timer.tick(1_000);
    expect(await sendActions(host, { ...arm, requestId: 'cold' }))
      .toEqual([expect.objectContaining({ code: 'shutdown-temperature-too-low' })]);
    timer.tick(1_000);
    expect(await sendActions(host, arm, { ...arm, requestId: 'repair', intent: { kind: 'request-coordinated-repair' } }))
      .toEqual([expect.objectContaining({ result: 'accepted' }), expect.objectContaining({ result: 'accepted' })]);
    const request = room.state.emergencyShutdownRequest;
    const repairId = room.state.coordinatedRepairRequest?.id;
    if (!request || !repairId) throw new Error('Expected two pending cooperative requests');
    expect(request.lastEligibleTick).toBe(49);
    expect(request.id).not.toBe(repairId);
    await Promise.all([host, guest].map((client) => waitForRoomState(client, (state) =>
      state.emergencyShutdownRequest?.id === request.id && state.emergencyShutdownRequest.lastEligibleTick === 49)));

    const confirm = {
      scope: 'round', roundId, requestId: 'confirm',
      intent: { kind: 'confirm-emergency-shutdown', cooperationRequestId: request.id },
    } as const;
    const before = room.state.toJSON();
    expect(await sendActions(host, confirm)).toEqual([expect.objectContaining({ code: 'same-seat' })]);
    expect(await sendActions(guest, { ...confirm, roundId: soloRoundId }))
      .toEqual([expect.objectContaining({ code: 'wrong-round' })]);
    expect(await sendActions(guest, { ...confirm, intent: { ...confirm.intent, seatId: room.state.hostSeatId } }))
      .toEqual([expect.objectContaining({ code: 'identity-claim-not-allowed' })]);
    expect(room.state.toJSON()).toEqual(before);
    expect(await sendActions(solo, { ...confirm, roundId: soloRoundId }))
      .toEqual([expect.objectContaining({ code: 'shutdown-request-not-active' })]);

    for (let tick = 40; tick < 49; tick++) timer.tick(1_000);
    const integrity = room.state.integrity;
    const accepted = { scope: 'round', roundId, requestId: 'confirm', result: 'accepted' };
    expect(await sendActions(guest, confirm, confirm)).toEqual([accepted, accepted]);
    await Promise.all([host, guest].map((client) => waitForRoomState(client, (state) =>
      state.phase === 'active' && state.emergencyShutdownUsed && !state.emergencyShutdownRequest
      && state.temperature === 69 && state.energy === 9 && state.integrity === integrity
      && !state.cooperationComplete && state.coordinatedRepairRequest?.id === repairId)));
    const after = room.state.toJSON();
    expect(after.reactorEvents.filter((event) => event.requestType === 'emergency-shutdown').map((event) => event.kind))
      .toEqual(['request-opened', 'request-completed']);
    expect(after.criticalExposureTicks).toBe(10);
    expect(await sendActions(guest, { ...confirm, requestId: 'again' }))
      .toEqual([expect.objectContaining({ code: 'shutdown-already-used' })]);
    expect(room.state.toJSON()).toEqual(after);

    for (let tick = 0; tick < 47; tick++) soloTimer.tick(1_000);
    expect(await sendActions(solo, { ...arm, roundId: soloRoundId }))
      .toEqual([expect.objectContaining({ result: 'accepted' })]);
    await waitForRoomState(solo, (state) => state.emergencyShutdownRequest?.lastEligibleTick === 53);
    for (let tick = 47; tick < 50; tick++) soloTimer.tick(1_000);
    await waitForRoomState(solo, (state) =>
      state.phase === 'ended' && !state.emergencyShutdownRequest && !state.emergencyShutdownUsed);
    expect(room.state.toJSON()).toEqual(after);
  } finally {
    await harness.close();
  }
});

async function ready(client: ClientRoom, role: string) {
  const replies = await sendActions(client,
    { requestId: 'role', intent: { kind: 'select-role', role } },
    { requestId: 'ready', intent: { kind: 'set-ready', ready: true } },
  );
  expect(replies.map((reply) => reply.result)).toEqual(['accepted', 'accepted']);
}

it('launches one round across two clients despite duplicate and back-to-back requests', async () => {
  const harness = await startMultiplayerHarness({});
  let verifyDisposal: (() => void) | undefined;
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM);
    const guest = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    const hostClock = controlRoomClock(host);
    await ready(host, 'technician');
    await ready(guest, 'commander');
    const reservationResponse = await fetch(`${harness.origin}/matchmake/joinById/${host.roomId}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ protocolVersion: MULTIPLAYER_PROTOCOL_VERSION }),
    });
    expect(reservationResponse.ok).toBe(true);
    const reservation: SeatReservation = await reservationResponse.json();
    Object.assign(hostClock.room.state, { temperature: 81, energy: 12, integrity: 31, elapsedTicks: 12, durationTicks: 45 });

    const replies = await sendActions(host, launch, launch, { ...launch, requestId: 'parallel' });
    expect(replies).toEqual([
      { scope: 'lobby', requestId: 'launch', result: 'accepted' },
      { scope: 'lobby', requestId: 'launch', result: 'rejected', code: 'wrong-phase' },
      { scope: 'lobby', requestId: 'parallel', result: 'rejected', code: 'wrong-phase' },
    ]);
    const activeRound = (state: SynchronizedRoomState) => state.phase === 'active' && !!state.roundId;
    const [hostState, guestState] = await Promise.all([
      waitForRoomState(host, activeRound), waitForRoomState(guest, activeRound),
    ]);
    expect(hostState?.roundId).toMatch(/^[\da-f-]{36}$/);
    expect(guestState?.toJSON()).toEqual(hostState?.toJSON());
    expect(hostState?.crew.size).toBe(4);
    expect([...hostState.crew.values()].filter((seat) => seat.isBot).map(({ role, botOrigin }) => [role, botOrigin]))
      .toEqual([['engineer', 'launch-fill'], ['operator', 'launch-fill']]);
    expect(hostState?.lobbyReady).toBe(false);
    expect(hostState?.elapsedTicks).toBe(0);
    expect(hostState?.durationTicks).toBe(180);
    expect(hostState).toMatchObject({ temperature: 40, energy: 70, integrity: 90 });
    const active = hostState?.toJSON();
    expect(await sendActions(host, launch)).toEqual([expect.objectContaining({ result: 'rejected', code: 'wrong-phase' })]);
    await expect(harness.joinRoom(host.roomId)).rejects.toMatchObject({ code: ADMISSION_UNAVAILABLE_MATCHMAKE_CODE });
    await expect(new Client(harness.origin).consumeSeatReservation(reservation))
      .rejects.toMatchObject({ code: ADMISSION_UNAVAILABLE_MATCHMAKE_CODE });
    expect(host.state.toJSON()).toEqual(active);
    expect(hostClock.scheduled).toHaveBeenCalledExactlyOnceWith(expect.any(Function), 1_000);
    const timer = hostClock.scheduled.mock.results[0]?.value;
    if (!timer) throw new Error('Expected the host round timer');

    const solo = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM);
    const soloClock = controlRoomClock(solo);
    await ready(solo, 'technician');
    expect(await sendActions(solo, launch)).toEqual([expect.objectContaining({ result: 'accepted' })]);
    const soloState = await waitForRoomState(solo, (state) => state.phase === 'active' && !!state.roundId);
    expect(soloState.roundId).not.toBe(hostState?.roundId);
    expect(soloState.crew.size).toBe(4);
    expect([...soloState.crew.values()].filter((seat) => seat.isBot).map((seat) => seat.role))
      .toEqual(['engineer', 'operator', 'commander']);
    expect(soloState).toMatchObject({ temperature: 40, energy: 70, integrity: 90, elapsedTicks: 0 });
    expect(soloState.activeIncident).toBeUndefined();
    expect(soloState.incidentExpirationTick).toBeUndefined();
    const soloTimer = soloClock.scheduled.mock.results[0]?.value;
    if (!soloTimer) throw new Error('Expected the solo round timer');
    verifyDisposal = () => {
      expect(soloTimer.active).toBe(false);
      soloTimer.tick(1_000);
      expect(soloClock.room.state.elapsedTicks).toBe(1);
    };

    timer.tick(999);
    expect(hostClock.room.state.elapsedTicks).toBe(0);
    timer.tick(1);
    await Promise.all([host, guest].map((client) => waitForRoomState(client, (state) =>
      state.elapsedTicks === 1 && state.temperature === 41 && state.energy === 69)));
    expect(soloClock.room.state.temperature).toBe(40);
    expect(await sendActions(host, launch)).toEqual([expect.objectContaining({ result: 'rejected', code: 'wrong-phase' })]);
    expect(hostClock.room.state).toMatchObject({ energy: 69, elapsedTicks: 1 });
    expect(soloClock.room.state.energy).toBe(70);
    expect(soloClock.room.state.elapsedTicks).toBe(0);
    soloTimer.tick(1_000);
    expect(soloClock.room.state).toMatchObject({ elapsedTicks: 1, phase: 'active' });
  } finally {
    await harness.close();
  }
  verifyDisposal?.();
});

it('ends an unattended human crew at meltdown and clears pending requests and the timer', async () => {
  const harness = await startMultiplayerHarness({});
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM, twoSeats);
    const guest = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    const hostClock = controlRoomClock(host);
    await ready(host, 'technician');
    await ready(guest, 'commander');
    await sendActions(host, launch);
    const crew = [...hostClock.room.state.crew.entries()].map(([seatId, seat]) => ({
      seatId, playerId: seat.playerId, displayName: seat.displayName, role: seat.role, isBot: seat.isBot,
    }));
    const timer = hostClock.scheduled.mock.results[0]?.value;
    if (!timer) throw new Error('Expected the host round timer');
    const clear = vi.spyOn(timer, 'clear');
    for (let second = 1; second <= 39; second++) timer.tick(1_000);
    expect(hostClock.room.state).toMatchObject({ temperature: 79, integrity: 90 });
    expect(hostClock.room.state.activeIncident).toBeUndefined();
    timer.tick(1_000);
    await Promise.all([host, guest].map((client) => waitForRoomState(client, (state) =>
      state.elapsedTicks === 40 && state.temperature === 81 && state.integrity === 88
      && state.activeIncident === 'cooling-malfunction' && state.incidentExpirationTick === 50)));
    for (let second = 41; second <= 49; second++) timer.tick(1_000);
    expect(hostClock.room.state).toMatchObject({ elapsedTicks: 49, phase: 'active', temperature: 99 });
    const roundId = hostClock.room.state.roundId;
    if (!roundId) throw new Error('Expected an active round');
    const round = { scope: 'round', roundId } as const;
    expect(await sendActions(host, { ...round, requestId: 'repair', intent: { kind: 'request-coordinated-repair' } }))
      .toEqual([expect.objectContaining({ result: 'accepted' })]);
    expect(hostClock.room.state.coordinatedRepairRequest).toBeDefined();
    expect(timer.active).toBe(true);
    timer.tick(1_000);
    await Promise.all([host, guest].map(async (client) => {
      const ended = await waitForRoomState(client, (state) => state.phase === 'ended');
      expect(ended).toMatchObject({
        elapsedTicks: 50, temperature: 100, energy: 20, integrity: 68, outcome: 'defeat', outcomeReason: 'meltdown',
        finalScore: 239,
      });
      expect(ended.roundSummary?.toJSON()).toEqual({
        roundId, elapsedTicks: 50, outcome: { result: 'defeat', reason: 'meltdown' },
        finalResources: { temperature: 100, energy: 20, integrity: 68 }, finalScore: 239,
        cooperationComplete: false, crew,
        scoreBreakdown: { survival: 83, integrity: 136, energy: 20, stability: 0, cooperation: 0, victory: 0 },
      });
      expect(ended.activeIncident).toBeUndefined();
      expect(ended.incidentExpirationTick).toBeUndefined();
      expect(ended.coordinatedRepairRequest).toBeUndefined();
      expect(ended.criticalExposureTicks).toBe(11);
      expect(ended.reactorEvents.filter((event) => event.kind === 'round-ended')).toEqual([
        expect.objectContaining({ outcome: 'defeat', outcomeReason: 'meltdown', tick: 50 }),
      ]);
    }));
    expect(timer.active).toBe(false);
    expect(clear).toHaveBeenCalledTimes(1);
    const finished = hostClock.room.state.toJSON();
    timer.tick(1_000);
    expect(await sendActions(host, { ...round, requestId: 'too-late', intent: { kind: 'cool' } }))
      .toEqual([expect.objectContaining({ result: 'rejected', code: 'wrong-phase' })]);
    expect(hostClock.room.state.toJSON()).toEqual(finished);
    expect(clear).toHaveBeenCalledTimes(1);
    expect(await sendActions(host, launch)).toEqual([expect.objectContaining({ result: 'rejected', code: 'wrong-phase' })]);
    expect(hostClock.scheduled).toHaveBeenCalledTimes(1);
    const summary = hostClock.room.state.roundSummary?.toJSON();
    await guest.leave();
    const remaining = await waitForRoomState(host, (state) => state.crew.size === 1);
    expect(remaining.roundSummary?.toJSON()).toEqual(summary);
  } finally {
    await harness.close();
  }
});

it('wins with distinct-seat repair and ends a separate stable round without cooperation at the deadline', async () => {
  let now = 0;
  const harness = await startMultiplayerHarness({}, () => now);
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM, twoSeats);
    const guest = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    const solo = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM, twoSeats);
    const observer = await harness.joinRoom<SynchronizedRoomState>(solo.roomId);
    const crew = controlRoomClock(host);
    const independent = controlRoomClock(solo);
    await ready(host, 'engineer');
    await ready(guest, 'operator');
    await ready(solo, 'engineer');
    await ready(observer, 'operator');
    await sendActions(host, launch);
    await sendActions(solo, launch);
    const winningRoundId = crew.room.state.roundId;
    const soloRoundId = independent.room.state.roundId;
    const winningTimer = crew.scheduled.mock.results[0]?.value;
    const soloTimer = independent.scheduled.mock.results[0]?.value;
    if (!winningRoundId || !soloRoundId || !winningTimer || !soloTimer) throw new Error('Expected two active rounds');

    async function stabilize(client: ClientRoom, roundId: string, tick: number) {
      const request = { scope: 'round', roundId } as const;
      const replies = await sendActions(client,
        { ...request, requestId: `route-${tick}`, intent: { kind: 'route-power' } },
        { ...request, requestId: `cool-${tick}`, intent: { kind: 'cool' } },
      );
      expect(replies.map((reply) => reply.result)).toEqual(['accepted', 'accepted']);
    }

    for (let tick = 1; tick <= 179; tick++) {
      now += 1_000;
      winningTimer.tick(1_000);
      soloTimer.tick(1_000);
      if (tick % 10 === 5) await Promise.all([stabilize(host, winningRoundId, tick), stabilize(solo, soloRoundId, tick)]);
      if (tick === 60) {
        expect(await sendActions(host, {
          scope: 'round', roundId: winningRoundId, requestId: 'open', intent: { kind: 'request-coordinated-repair' },
        })).toEqual([expect.objectContaining({ result: 'accepted' })]);
      }
      if (tick === 63) {
        const request = crew.room.state.coordinatedRepairRequest;
        if (!request) throw new Error('Expected a pending repair request');
        expect(await sendActions(guest, {
          scope: 'round', roundId: winningRoundId, requestId: 'confirm',
          intent: { kind: 'confirm-coordinated-repair', cooperationRequestId: request.id },
        })).toEqual([expect.objectContaining({ result: 'accepted' })]);
      }
      if (tick === 90 || tick === 140) {
        const kind = tick === 90 ? 'power-fluctuation' : 'structural-instability';
        await Promise.all([host, guest].map((client) => waitForRoomState(client, (state) =>
          state.elapsedTicks === tick && state.activeIncident === kind)));
      }
    }
    expect(crew.room.state).toMatchObject({ elapsedTicks: 179, phase: 'active', cooperationComplete: true });
    expect(independent.room.state).toMatchObject({ elapsedTicks: 179, phase: 'active', cooperationComplete: false });
    expect(independent.room.state.roundSummary).toBeUndefined();
    winningTimer.tick(1_000);
    const victory = await Promise.all([host, guest].map((client) => waitForRoomState(client, (state) =>
      state.phase === 'ended' && state.outcome === 'victory' && state.outcomeReason === 'stabilized')));
    for (const state of victory) {
      expect(state).toMatchObject({ elapsedTicks: 180, temperature: 47, energy: 59, integrity: 85, finalScore: 882 });
      expect(state.roundSummary).toMatchObject({
        roundId: winningRoundId, elapsedTicks: 180, outcome: { result: 'victory', reason: 'stabilized' },
        finalResources: { temperature: 47, energy: 59, integrity: 85 }, finalScore: 882, cooperationComplete: true,
        scoreBreakdown: { survival: 300, integrity: 170, energy: 59, stability: 53, cooperation: 100, victory: 200 },
      });
    }
    const [hostSnapshot, guestSnapshot] = victory;
    expect(guestSnapshot?.toJSON()).toEqual(hostSnapshot?.toJSON());
    const publicEvents = hostSnapshot?.toJSON().reactorEvents;
    expect(publicEvents?.filter((event) => event.incident).map(({ kind, incident, tick }) => [kind, incident, tick]))
      .toEqual([
        ['incident-started', 'cooling-malfunction', 40], ['incident-ended', 'cooling-malfunction', 50],
        ['incident-started', 'power-fluctuation', 90], ['incident-ended', 'power-fluctuation', 102],
        ['incident-started', 'structural-instability', 140], ['incident-ended', 'structural-instability', 155],
      ]);
    expect(publicEvents?.filter((event) => event.requestType).map((event) => event.kind))
      .toEqual(['request-opened', 'request-completed']);
    expect(publicEvents?.at(-1)).toMatchObject({ kind: 'round-ended', tick: 180, outcome: 'victory' });
    const serializedEvents = JSON.stringify(publicEvents);
    expect(serializedEvents).not.toContain(host.sessionId);
    expect(serializedEvents).not.toContain(guest.sessionId);
    expect(serializedEvents).not.toContain('"requestId"');
    expect(independent.room.state.phase).toBe('active');
    soloTimer.tick(1_000);
    const defeat = await waitForRoomState(solo, (state) => state.phase === 'ended');
    expect(defeat).toMatchObject({
      elapsedTicks: 180, temperature: 47, energy: 67, integrity: 75,
      outcome: 'defeat', outcomeReason: 'cooperation-incomplete', finalScore: 570,
    });
    expect(defeat.roundSummary).toMatchObject({
      roundId: soloRoundId, finalScore: 570, cooperationComplete: false,
    });
    expect(crew.room.state.roundSummary).toMatchObject({ roundId: winningRoundId, finalScore: 882 });
    expect(defeat.reactorEvents.some((event) => event.requestType === 'coordinated-repair')).toBe(false);
    expect(defeat.reactorEvents.at(-1)).toMatchObject({ kind: 'round-ended', outcomeReason: 'cooperation-incomplete' });
  } finally {
    await harness.close();
  }
});

async function deliverScenarioStep(
  { room, clients, roundId }: { room: ReactorRescueRoom; clients: Record<ReactorScenarioStep['actor'], ClientRoom>; roundId: string },
  step: ReactorScenarioStep,
  index: number,
) {
  let intent: RoundIntent;
  if (step.kind === 'confirm-coordinated-repair' || step.kind === 'confirm-emergency-shutdown') {
    const request = step.kind === 'confirm-coordinated-repair'
      ? room.state.coordinatedRepairRequest : room.state.emergencyShutdownRequest;
    if (!request) throw new Error(`Missing cooperative request at tick ${step.tick}`);
    intent = { kind: step.kind, cooperationRequestId: request.id };
  } else {
    intent = { kind: step.kind };
  }
  const action = { scope: 'round', roundId, requestId: `scenario-${index}`, intent } as const;
  const before = room.state.toJSON();
  const [reply, duplicate] = await sendActions(clients[step.actor], ...(step.repeat ? [action, action] : [action]));
  if (step.rejection) {
    expect(reply).toMatchObject({ result: 'rejected', code: step.rejection });
    expect(room.state.toJSON()).toEqual(before);
  } else {
    expect(reply).toMatchObject({ result: 'accepted' });
  }
  if (step.repeat) expect(duplicate).toEqual(reply);
}

it('replays a complete two-seat strategy and isolates cooperation and deadline resource failures', async () => {
  let now = 0;
  const harness = await startMultiplayerHarness({}, () => now);
  try {
    async function launchScenario(options: ReactorScenarioOptions) {
      const engineer = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM, twoSeats);
      const operator = await harness.joinRoom<SynchronizedRoomState>(engineer.roomId);
      const { room, scheduled } = controlRoomClock(engineer);
      await ready(engineer, 'engineer');
      await ready(operator, 'operator');
      await sendActions(engineer, launch);
      const { roundId } = room.state;
      const timer = scheduled.mock.results[0]?.value;
      if (!roundId || !timer) throw new Error('Expected an active round');
      return { clients: { engineer, operator }, room, roundId, timer, steps: reactorScenario(options) };
    }

    type Scenario = Awaited<ReturnType<typeof launchScenario>>;
    function comparable({ room }: Scenario) {
      const {
        phase, elapsedTicks, durationTicks, temperature, energy, integrity, criticalExposureTicks,
        activeIncident, incidentExpirationTick, outcome, outcomeReason, reactorEvents,
        cooperationComplete, emergencyShutdownUsed, coordinatedRepairRequest, emergencyShutdownRequest,
      } = room.state.toJSON();
      return {
        phase, elapsedTicks, durationTicks, temperature, energy, integrity, criticalExposureTicks,
        activeIncident, incidentExpirationTick, outcome, outcomeReason, cooperationComplete, emergencyShutdownUsed,
        repairDeadline: coordinatedRepairRequest?.lastEligibleTick,
        shutdownDeadline: emergencyShutdownRequest?.lastEligibleTick,
        events: reactorEvents.map((event) => ({
          ...event,
          cooperationRequestId: Boolean(event.cooperationRequestId),
          requestingSeatId: Boolean(event.requestingSeatId),
        })),
      };
    }

    const winningPlan = { coordinatedRepair: true, finalPowerRoute: true };
    const winner = await launchScenario(winningPlan);
    const replay = await launchScenario(winningPlan);
    const noCooperation = await launchScenario({ ...winningPlan, coordinatedRepair: false });
    const unstable = await launchScenario({ ...winningPlan, finalPowerRoute: false });
    const scenarios = [winner, replay, noCooperation, unstable];
    expect(comparable(winner)).toEqual(comparable(replay));

    for (let tick = 1; tick <= 180; tick++) {
      now += 1_000;
      await Promise.all(scenarios.map(async (scenario) => {
        scenario.timer.tick(1_000);
        for (const [index, step] of scenario.steps.entries()) {
          if (step.tick === tick) await deliverScenarioStep(scenario, step, index);
        }
        const { temperature, energy, integrity } = scenario.room.state;
        for (const value of [temperature, energy, integrity]) {
          expect(value).toBeGreaterThanOrEqual(0);
          expect(value).toBeLessThanOrEqual(100);
        }
        expect(scenario.room.state).toMatchObject({ elapsedTicks: tick, phase: tick < 180 ? 'active' : 'ended' });
      }));
      expect(comparable(replay), `independent replay at tick ${tick}`).toEqual(comparable(winner));
    }

    const stableReadings = { temperature: 62, energy: 39, integrity: 85 };
    expect(winner.room.state).toMatchObject({ ...stableReadings, outcome: 'victory', outcomeReason: 'stabilized' });
    expect(noCooperation.room.state).toMatchObject({
      ...stableReadings, emergencyShutdownUsed: true, cooperationComplete: false,
      outcome: 'defeat', outcomeReason: 'cooperation-incomplete',
    });
    expect(unstable.room.state).toMatchObject({
      temperature: 61, energy: 19, integrity: 85, cooperationComplete: true,
      outcome: 'defeat', outcomeReason: 'unstable-reactor',
    });

    for (const scenario of scenarios) {
      const final = scenario.room.state.toJSON();
      await Promise.all(Object.values(scenario.clients).map(async (client) => {
        const snapshot = await waitForRoomState(client, (state) => state.phase === 'ended');
        expect(snapshot.toJSON()).toEqual(final);
      }));
      expect(final.reactorEvents.filter(({ kind }) => kind === 'incident-started').map(({ incident, tick }) => [incident, tick]))
        .toEqual([['cooling-malfunction', 40], ['power-fluctuation', 90], ['structural-instability', 140]]);
      expect(final.reactorEvents.filter(({ kind, requestType }) => kind === 'request-completed' && requestType === 'emergency-shutdown'))
        .toHaveLength(1);
      expect(scenario.timer.active).toBe(false);
      scenario.timer.tick(1_000);
      expect(await sendActions(scenario.clients.engineer, {
        scope: 'round', roundId: scenario.roundId, requestId: 'post-outcome', intent: { kind: 'cool' },
      })).toEqual([expect.objectContaining({ result: 'rejected', code: 'wrong-phase' })]);
      expect(scenario.room.state.toJSON()).toEqual(final);
    }
  } finally {
    await harness.close();
  }
}, 10_000);

it('isolates scores, requests, and telemetry across a victory, defeat, and another launch in the same room', async () => {
  let now = 0;
  const harness = await startMultiplayerHarness({}, () => now);
  try {
    const engineer = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM, twoSeats);
    const invite = (await waitForRoomState(engineer, (state) => state.roomCode !== undefined)).roomCode;
    const invitedRoomId = await harness.resolveRoomCode(invite);
    expect(invitedRoomId).toBe(engineer.roomId);
    const operator = await harness.joinRoom<SynchronizedRoomState>(invitedRoomId);
    const other = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM, twoSeats);
    const { room, scheduled } = controlRoomClock(engineer);
    const independent = controlRoomClock(other);
    const clients = { engineer, operator };

    async function synchronized() {
      const { phase, roundId, elapsedTicks } = room.state;
      const snapshots = await Promise.all(Object.values(clients).map((client) => waitForRoomState(client, (state) =>
        state.phase === phase && state.roundId === roundId && state.elapsedTicks === elapsedTicks)));
      for (const snapshot of snapshots) expect(snapshot.toJSON()).toEqual(room.state.toJSON());
      return snapshots;
    }

    async function launchNextRound() {
      await ready(engineer, 'engineer');
      await ready(operator, 'operator');
      expect(await sendActions(engineer, launch)).toEqual([expect.objectContaining({ result: 'accepted' })]);
      await synchronized();
      const { roundId } = room.state;
      const timer = scheduled.mock.results.at(-1)?.value;
      const callback = scheduled.mock.lastCall?.[0];
      if (!roundId || !timer || !callback) throw new Error('Expected an active round');
      expect(room.state).toMatchObject({
        phase: 'active', elapsedTicks: 0, durationTicks: 180, temperature: 40, energy: 70, integrity: 90,
        criticalExposureTicks: 0, emergencyShutdownUsed: false, cooperationComplete: false,
        outcome: undefined, outcomeReason: undefined, finalScore: undefined, roundSummary: undefined,
        activeIncident: undefined, incidentExpirationTick: undefined,
        coordinatedRepairRequest: undefined, emergencyShutdownRequest: undefined,
      });
      expect(room.state.reactorEvents.toJSON()).toEqual([{ sequence: 1, tick: 0, kind: 'round-started' }]);
      return { roundId, timer, callback };
    }

    async function replayRound(roundId: string) {
      expect(await sendActions(engineer, { requestId: `replay-${roundId}`, intent: { kind: 'replay', roundId } }))
        .toEqual([expect.objectContaining({ result: 'accepted' })]);
      await synchronized();
      expect(room.state).toMatchObject({ phase: 'lobby', elapsedTicks: 0, roundId: undefined, lobbyReady: false });
      expect(room.state.reactorEvents).toHaveLength(0);
      expect(await harness.resolveRoomCode(invite)).toBe(invitedRoomId);
    }

    await ready(other, 'commander');
    await sendActions(other, launch);
    const otherTimer = independent.scheduled.mock.results[0]?.value;
    if (!otherTimer) throw new Error('Expected the independent round timer');
    otherTimer.tick(1_000);
    const otherBefore = (await waitForRoomState(other, (state) => state.elapsedTicks === 1)).toJSON();
    expect(otherBefore.roomCode).not.toBe(invite);
    expect(await harness.resolveRoomCode(otherBefore.roomCode)).toBe(other.roomId);

    const first = await launchNextRound();
    const identity = { roomCode: room.state.roomCode, hostSeatId: room.state.hostSeatId, crewSize: room.state.crewSize };
    const roster = [...room.state.crew.entries()].map(([seatId, { playerId, role }]) => [seatId, playerId, role]);
    const steps = reactorScenario({ coordinatedRepair: true, finalPowerRoute: true });
    const lateCool = { tick: 179, actor: 'engineer', kind: 'cool' } as const;
    const lateRepair = { tick: 179, actor: 'engineer', kind: 'repair' } as const;
    steps.push(lateCool, lateRepair);
    const scenario = { room, clients, roundId: first.roundId };
    for (let tick = 1; tick <= 180; tick++) {
      now += 1_000;
      first.timer.tick(1_000);
      for (const [index, step] of steps.entries()) {
        if (step.tick === tick) await deliverScenarioStep(scenario, step, index);
      }
    }
    expect(room.state).toMatchObject({
      outcome: 'victory', outcomeReason: 'stabilized', elapsedTicks: 180, finalScore: 865,
      emergencyShutdownUsed: true, cooperationComplete: true, temperature: 50, energy: 25, integrity: 95,
    });
    const firstSummary = room.state.roundSummary;
    if (!firstSummary) throw new Error('Expected the winning summary');
    const captured = firstSummary.toJSON();
    const clientSummaries = (await synchronized()).map((state) => state.roundSummary);
    const completed = room.state.reactorEvents.filter(({ kind }) => kind === 'request-completed');
    const oldRepair = completed.find(({ requestType }) => requestType === 'coordinated-repair')?.cooperationRequestId;
    const oldShutdown = completed.find(({ requestType }) => requestType === 'emergency-shutdown')?.cooperationRequestId;
    if (!oldRepair || !oldShutdown) throw new Error('Expected both completed requests');
    expect(room.state.reactorEvents.filter(({ kind }) => kind === 'incident-started')).toHaveLength(3);

    await replayRound(first.roundId);
    expect(room.state).toMatchObject(identity);
    expect(room.state.roundSummary).toBe(firstSummary);
    expect(first.timer.active).toBe(false);
    first.callback();
    expect(room.state.elapsedTicks).toBe(0);
    const second = await launchNextRound();
    expect(second.roundId).not.toBe(first.roundId);
    expect(room.state).toMatchObject(identity);
    expect([...room.state.crew.entries()].map(([seatId, { playerId, role }]) => [seatId, playerId, role])).toEqual(roster);
    const fresh = room.state.toJSON();
    first.callback();
    expect(second.timer.active).toBe(true);

    const route = { scope: 'round', roundId: first.roundId, intent: { kind: 'route-power' },
      requestId: `scenario-${steps.findIndex(({ tick }) => tick === 177)}` } as const;
    expect(await sendActions(operator, route)).toEqual([expect.objectContaining({ code: 'wrong-round' })]);
    expect(room.state.toJSON()).toEqual(fresh);
    const nextRoute = { ...route, roundId: second.roundId };
    expect(await sendActions(operator, nextRoute, nextRoute)).toEqual([
      expect.objectContaining({ result: 'accepted' }), expect.objectContaining({ result: 'accepted' }),
    ]);
    expect(room.state).toMatchObject({ elapsedTicks: 0, temperature: 41, energy: 90 });
    const nextScenario = { room, clients, roundId: second.roundId };
    await deliverScenarioStep(nextScenario, lateCool, steps.length - 2);
    await deliverScenarioStep(nextScenario, lateRepair, steps.length - 1);
    expect(room.state).toMatchObject({ temperature: 29, energy: 76, integrity: 100 });

    for (let tick = 1; tick <= 59; tick++) second.timer.tick(1_000);
    now += 59_000;
    expect(room.state).toMatchObject({ phase: 'active', elapsedTicks: 59, temperature: 98, energy: 17 });
    const currentRound = { scope: 'round', roundId: second.roundId } as const;
    expect(await sendActions(engineer,
      { ...currentRound, requestId: 'second-repair', intent: { kind: 'request-coordinated-repair' } },
      { ...currentRound, requestId: 'second-shutdown', intent: { kind: 'arm-emergency-shutdown' } },
    )).toEqual([expect.objectContaining({ result: 'accepted' }), expect.objectContaining({ result: 'accepted' })]);
    expect(room.state.coordinatedRepairRequest).toMatchObject({ id: `${second.roundId}:59`, lastEligibleTick: 67 });
    expect(room.state.emergencyShutdownRequest).toMatchObject({ id: `${second.roundId}:shutdown:59`, lastEligibleTick: 65 });
    const pending = room.state.toJSON();
    expect(await sendActions(operator,
      { ...currentRound, requestId: 'old-repair', intent: { kind: 'confirm-coordinated-repair', cooperationRequestId: oldRepair } },
      { ...currentRound, requestId: 'old-shutdown', intent: { kind: 'confirm-emergency-shutdown', cooperationRequestId: oldShutdown } },
    )).toEqual([expect.objectContaining({ code: 'repair-request-not-active' }), expect.objectContaining({ code: 'shutdown-request-not-active' })]);
    expect(room.state.toJSON()).toEqual(pending);
    second.timer.tick(1_000);
    second.timer.tick(1_000);
    await synchronized();
    expect(room.state).toMatchObject({
      outcome: 'defeat', outcomeReason: 'meltdown', elapsedTicks: 61, finalScore: 248, cooperationComplete: false,
      temperature: 100, energy: 15, integrity: 66, coordinatedRepairRequest: undefined, emergencyShutdownRequest: undefined,
    });
    expect(room.state.roundSummary).toMatchObject({ roundId: second.roundId, finalScore: 248 });
    expect(firstSummary.toJSON()).toEqual(captured);
    for (const summary of clientSummaries) expect(summary?.toJSON()).toEqual(captured);
    expect(independent.room.state.toJSON()).toEqual(otherBefore);
    expect(other.state.toJSON()).toEqual(otherBefore);

    const secondFinal = room.state.toJSON();
    expect(await sendActions(engineer, {
      requestId: `replay-${first.roundId}`, intent: { kind: 'replay', roundId: first.roundId },
    })).toEqual([expect.objectContaining({ code: 'wrong-round' })]);
    expect(room.state.toJSON()).toEqual(secondFinal);
    await replayRound(second.roundId);
    expect(room.state.roundSummary).toMatchObject({ roundId: second.roundId, finalScore: 248 });
    const third = await launchNextRound();
    expect(new Set([first.roundId, second.roundId, third.roundId, otherBefore.roundId]).size).toBe(4);
    expect(scheduled).toHaveBeenCalledTimes(3);
    second.callback();
    expect(room.state.elapsedTicks).toBe(0);
    expect(third.timer.active).toBe(true);
    otherTimer.tick(1_000);
    expect(independent.room.state).toMatchObject({ elapsedTicks: 2, roundId: otherBefore.roundId, cooperationComplete: false });
    expect(independent.room.state.coordinatedRepairRequest?.id).toBe(`${otherBefore.roundId}:2`);
    await waitForRoomState(other, (state) =>
      state.elapsedTicks === 2 && state.coordinatedRepairRequest?.id === `${otherBefore.roundId}:2`);
    expect(room.state).toMatchObject({ elapsedTicks: 0, energy: 70, coordinatedRepairRequest: undefined });
  } finally {
    await harness.close();
  }
}, 15_000);

it('keeps playing through sustained heat and depleted energy until integrity fails', async () => {
  const harness = await startMultiplayerHarness({});
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM, twoSeats);
    const observer = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    const { room, scheduled } = controlRoomClock(host);
    await ready(host, 'engineer');
    await ready(observer, 'operator');
    await sendActions(host, launch);
    const timer = scheduled.mock.results[0]?.value;
    const { roundId } = room.state;
    if (!timer || !roundId) throw new Error('Expected an active round');
    const round = { scope: 'round', roundId } as const;
    for (let tick = 1; tick <= 78; tick++) {
      timer.tick(1_000);
      if (tick === 58) {
        expect(await sendActions(host, { ...round, requestId: 'route', intent: { kind: 'route-power' } }))
          .toEqual([expect.objectContaining({ result: 'accepted' })]);
      }
      if (tick === 48 || tick === 58 || tick === 68) {
        expect(await sendActions(host, { ...round, requestId: `cool-${tick}`, intent: { kind: 'cool' } }))
          .toEqual([expect.objectContaining({ result: 'accepted' })]);
      }
    }
    expect(room.state).toMatchObject({ phase: 'active', elapsedTicks: 78, temperature: 93, energy: 0, integrity: 3 });
    timer.tick(1_000);
    const ended = await waitForRoomState(host, (state) => state.phase === 'ended');
    expect(ended).toMatchObject({
      elapsedTicks: 79, temperature: 94, energy: 0, integrity: 0, outcome: 'defeat', outcomeReason: 'system-failure',
    });
  } finally {
    await harness.close();
  }
});

it('rejects unauthorized, malformed, unready, and invalid-crew launches without mutation', async () => {
  const harness = await startMultiplayerHarness({});
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM);
    const guest = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    const localRoom = matchMaker.getLocalRoomById(host.roomId);
    if (!(localRoom instanceof ReactorRescueRoom)) throw new Error('Expected production room');
    const room = localRoom;
    const scheduled = vi.spyOn(room.clock, 'setInterval');

    async function expectRejected(client: ClientRoom, code: string, action: TestAction = launch) {
      const before = room.state.toJSON();
      expect(await sendActions(client, action)).toEqual([expect.objectContaining({ result: 'rejected', code })]);
      expect(room.state.toJSON()).toEqual(before);
    }

    await ready(host, 'engineer');
    await expectRejected(guest, 'host-required');
    await expectRejected(host, 'lobby-not-ready');
    await ready(guest, 'operator');
    await waitForRoomState(host, (state) => state.lobbyReady === true);
    await expectRejected(guest, 'host-required');
    await expectRejected(host, 'invalid-payload', { ...launch, intent: { ...launch.intent, roundId: 'forged' } });

    const guestSeat = [...room.state.crew.entries()].find(([id]) => id !== room.state.hostSeatId)?.[1];
    if (!guestSeat) throw new Error('Expected a guest seat');
    guestSeat.role = 'engineer';
    await expectRejected(host, 'role-unavailable');
    guestSeat.role = 'operator';
    const extra = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    await ready(extra, 'commander');
    await waitForRoomState(host, (state) => state.lobbyReady === true);
    room.state.crewSize = 2;
    await expectRejected(host, 'capacity-below-occupancy');
    expect(room.state.phase).toBe('lobby');
    expect(room.state.roundId).toBeUndefined();
    expect(scheduled).not.toHaveBeenCalled();
  } finally {
    await harness.close();
  }
});

it('manages lobby bots with host authority, reserved capacity, exclusive roles and synchronized identities', async () => {
  const harness = await startMultiplayerHarness({});
  const compatible = { protocolVersion: MULTIPLAYER_PROTOCOL_VERSION };
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM, { ...compatible, crewSize: 3 });
    const guest = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    const { room } = controlRoomClock(host);
    const add = { requestId: 'add', intent: { kind: 'add-bot' } };
    const remove = (botSeatId: string) => ({ requestId: 'remove', intent: { kind: 'remove-bot', botSeatId } });
    const accepted = expect.objectContaining({ result: 'accepted' });
    function rejected(code: string) {
      return expect.objectContaining({ result: 'rejected', code });
    }

    await ready(host, 'engineer');
    expect(await sendActions(guest, add)).toEqual([rejected('host-required')]);
    const reservationResponse = await fetch(`${harness.origin}/matchmake/joinById/${host.roomId}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(compatible),
    });
    expect(reservationResponse.ok).toBe(true);
    const reservation: SeatReservation = await reservationResponse.json();
    expect(await sendActions(host, add)).toEqual([rejected('room-full')]);
    const reservedHuman = await new Client(harness.origin).consumeSeatReservation(reservation);
    await reservedHuman.leave();
    await waitForRoomState(host, (state) => state.crew.size === 2);

    const simultaneous = await sendActions(host, add, { ...add, requestId: 'add-again' });
    expect(simultaneous).toEqual(expect.arrayContaining([
      expect.objectContaining({ requestId: 'add', result: 'accepted' }),
      expect.objectContaining({ requestId: 'add-again', result: 'rejected', code: 'room-full' }),
    ]));
    const bot = [...room.state.crew.entries()].find(([, seat]) => seat.isBot);
    if (!bot) throw new Error('Expected a lobby bot');
    const [botId, botSeat] = bot;
    expect(botSeat).toMatchObject({ role: 'operator', isBot: true, ready: true, botOrigin: 'lobby' });
    expect(new Set([...room.state.crew.values()].map((seat) => seat.playerId)).size).toBe(3);
    await Promise.all([host, guest].map(async (client) => {
      const state = await waitForRoomState(client, (snapshot) => snapshot.crew.get(botId)?.isBot === true);
      expect(state.crew.get(botId)?.toJSON()).toEqual(botSeat.toJSON());
    }));
    expect(await sendActions(host, launch)).toEqual([rejected('lobby-not-ready')]);
    expect(await sendActions(guest, { requestId: 'taken', intent: { kind: 'select-role', role: 'operator' } }))
      .toEqual([rejected('role-unavailable')]);
    expect(await sendActions(guest, remove(botId))).toEqual([rejected('host-required')]);
    if (!room.state.hostSeatId) throw new Error('Expected a host seat');
    expect(await sendActions(host, remove(room.state.hostSeatId))).toEqual([rejected('bot-not-found')]);
    expect(await sendActions(host, { requestId: 'shrink', intent: { kind: 'set-crew-size', crewSize: 2 } }))
      .toEqual([rejected('capacity-below-occupancy')]);
    await expect(harness.joinRoom(host.roomId)).rejects.toMatchObject({ code: ROOM_FULL_MATCHMAKE_CODE });

    expect(await sendActions(host, remove(botId))).toEqual([accepted]);
    await expect(harness.joinRoom(host.roomId, { ...compatible, isBot: true, botSeatId: botId }))
      .rejects.toMatchObject({ code: IDENTITY_CLAIM_MATCHMAKE_CODE });
    const newcomer = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    await ready(newcomer, 'operator');
    await ready(guest, 'technician');
    expect(await sendActions(host, launch)).toEqual([accepted]);
    const state = await waitForRoomState(guest, (snapshot) => snapshot.phase === 'active');
    expect(state.crew.size).toBe(3);
    expect([...state.crew.values()].every((seat) => !seat.isBot)).toBe(true);
    expect(await sendActions(host, add, remove(botId))).toEqual([rejected('wrong-phase'), rejected('wrong-phase')]);
  } finally {
    await harness.close();
  }
});

it('keeps configured bot identities at launch and disposes bot-filled rooms after the last human leaves', async () => {
  const harness = await startMultiplayerHarness({});
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM);
    const other = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM);
    const { room } = controlRoomClock(host);
    await ready(host, 'commander');
    await sendActions(host, { requestId: 'add', intent: { kind: 'add-bot' } });
    const configured = [...room.state.crew.entries()].find(([, seat]) => seat.botOrigin === 'lobby');
    if (!configured) throw new Error('Expected a configured bot');
    expect(await sendActions(host, launch)).toEqual([expect.objectContaining({ result: 'accepted' })]);
    const state = await waitForRoomState(host, (snapshot) => snapshot.phase === 'active');
    expect(state.crew.get(configured[0])?.toJSON()).toEqual(configured[1].toJSON());
    expect([...state.crew.values()].filter((seat) => seat.botOrigin === 'launch-fill').map((seat) => seat.role))
      .toEqual(['operator', 'technician']);
    if (!state.roundId) throw new Error('Expected a round ID');
    expect(await sendActions(host, {
      scope: 'round', roundId: state.roundId, requestId: 'spoof', intent: { kind: 'cool', seatId: configured[0] },
    })).toEqual([expect.objectContaining({ code: 'identity-claim-not-allowed' })]);
    const isolated = await waitForRoomState(other, (snapshot) => snapshot.crew.size === 1);
    expect([...isolated.crew.values()].some((seat) => seat.isBot)).toBe(false);
    await host.leave();
    await vi.waitFor(() => expect(matchMaker.getLocalRoomById(host.roomId)).toBeUndefined());
  } finally {
    await harness.close();
  }
});

it('identifies each adapter connection by its own public seat and follows host transfer', async () => {
  const harness = await startMultiplayerHarness({});
  const host = createRoomConnection(harness.origin);
  const guest = createRoomConnection(harness.origin);
  try {
    expect(await host.create()).toBe(true);
    const hostSnapshot = host.getSnapshot();
    if (hostSnapshot.status !== 'connected') throw new Error('Expected a connected host');
    expect(await guest.join(hostSnapshot.roomId)).toBe(true);
    const lobby = matchMaker.getLocalRoomById(hostSnapshot.roomId);
    if (!(lobby instanceof ReactorRescueRoom)) throw new Error('Expected production room');
    const [hostSeat, guestSeat] = [...lobby.state.crew.keys()];
    await vi.waitFor(() => {
      expect(host.getSnapshot()).toMatchObject({ seatId: hostSeat, state: { hostSeatId: hostSeat } });
      expect(guest.getSnapshot()).toMatchObject({ seatId: guestSeat, state: { hostSeatId: hostSeat } });
    });
    await host.leave();
    await vi.waitFor(() => expect(guest.getSnapshot()).toMatchObject({ seatId: guestSeat, state: { hostSeatId: guestSeat } }));
  } finally {
    try { await Promise.all([host.leave(), guest.leave()]); } finally { await harness.close(); }
  }
});
