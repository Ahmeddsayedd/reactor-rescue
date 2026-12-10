import { matchMaker } from '@colyseus/core';
import { WebSocketClient } from '@colyseus/ws-transport';
import { expect, it, vi } from 'vitest';
import { createRoomConnection } from '../../client/src/room-connection.ts';
import {
  ACTION_ACKNOWLEDGEMENT_MESSAGE, ACTION_MESSAGE, REACTOR_RESCUE_ROOM, type ActionAcknowledgement,
} from '../../shared/src/multiplayer.ts';
import { startMultiplayerHarness, waitForRoomState } from '../test/multiplayer-harness.ts';
import { DISCONNECTED_SEAT_GRACE_MS } from './reactor-rescue-room.ts';
import type { SynchronizedRoomState } from './room-state.ts';

it('converges on the same ordered roster after joins, renames, voluntary leaves, and socket drops', async () => {
  const harness = await startMultiplayerHarness({});
  const observer = createRoomConnection(harness.origin);
  let now = 0;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM);
    const other = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM);
    const otherInitial = (await waitForRoomState(other, (state) => state.crew?.size === 1)).toJSON();
    expect(await observer.join(host.roomId)).toBe(true);

    async function expectRoster(names: string[], orders: number[], disconnectedOrder?: number) {
      const state = await waitForRoomState(host, (snapshot) => snapshot.crew?.size === names.length
        && [...snapshot.crew.values()].every((seat, index) => seat.displayName === names[index]
          && seat.joinOrder === orders[index] && seat.connected === (seat.joinOrder !== disconnectedOrder)));
      const seatIds = [...state.crew.keys()];
      const crew = state.toJSON().crew;
      expect(new Set(Object.values(crew).map((seat) => seat.playerId)).size).toBe(names.length);
      await vi.waitFor(() => {
        const snapshot = observer.getSnapshot();
        expect(snapshot.status === 'connected' && snapshot.state?.orderedSeatIds).toEqual(seatIds);
        expect(snapshot.status === 'connected' && snapshot.state?.crew).toEqual(crew);
      });
      return seatIds;
    }

    const survivingSeats = await expectRoster(['Player 1', 'Player 2'], [1, 2]);
    const visitor = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    const threeSeats = await expectRoster(['Player 1', 'Player 2', 'Player 3'], [1, 2, 3]);
    const visitorState = await waitForRoomState(visitor, (state) => state.crew?.size === 3);
    expect(visitorState.toJSON().crew).toEqual(host.state.toJSON().crew);
    expect(threeSeats.slice(0, 2)).toEqual(survivingSeats);

    const replies: ActionAcknowledgement[] = [];
    visitor.onMessage<ActionAcknowledgement>(ACTION_ACKNOWLEDGEMENT_MESSAGE, (ack) => replies.push(ack));
    visitor.send(ACTION_MESSAGE, { scope: 'lobby', requestId: 'rename', intent: { kind: 'set-display-name', displayName: 'Alpha' } });
    expect(await expectRoster(['Player 1', 'Player 2', 'Alpha'], [1, 2, 3])).toEqual(threeSeats);
    visitor.send(ACTION_MESSAGE, {
      scope: 'lobby', requestId: 'spoof', intent: { kind: 'set-display-name', displayName: 'Fake', connected: false, joinOrder: 1 },
    });
    await vi.waitFor(() => expect(replies[1]).toEqual({ scope: 'lobby', requestId: 'spoof', result: 'rejected', code: 'invalid-payload' }));
    expect(await expectRoster(['Player 1', 'Player 2', 'Alpha'], [1, 2, 3])).toEqual(threeSeats);

    const dropped = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    dropped.reconnection.enabled = false;
    const fourSeats = await expectRoster(['Player 1', 'Player 2', 'Alpha', 'Player 4'], [1, 2, 3, 4]);
    expect(fourSeats.slice(0, 3)).toEqual(threeSeats);
    await visitor.leave();
    expect(await expectRoster(['Player 1', 'Player 2', 'Player 4'], [1, 2, 4])).toEqual([...survivingSeats, fourSeats[3]]);

    const serverClient = matchMaker.getLocalRoomById(host.roomId)?.clients.find((client) => client.sessionId === dropped.sessionId);
    if (!(serverClient instanceof WebSocketClient)) throw new Error('Expected the visitor WebSocket');
    serverClient.ref.terminate();
    expect(await expectRoster(['Player 1', 'Player 2', 'Player 4'], [1, 2, 4], 4)).toEqual([...survivingSeats, fourSeats[3]]);
    now = DISCONNECTED_SEAT_GRACE_MS;
    expect(await expectRoster(['Player 1', 'Player 2'], [1, 2])).toEqual(survivingSeats);

    const later = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    const finalSeats = await expectRoster(['Player 1', 'Player 2', 'Player 5'], [1, 2, 5]);
    expect(finalSeats.slice(0, 2)).toEqual(survivingSeats);
    expect(new Set([threeSeats[2], fourSeats[3], finalSeats[2]]).size).toBe(3);
    expect(other.state.toJSON()).toEqual(otherInitial);
    const publicRoster = JSON.stringify(host.state.toJSON().crew);
    for (const client of [host, visitor, dropped, later, other]) {
      expect(publicRoster).not.toContain(client.sessionId);
      expect(publicRoster).not.toContain(client.reconnectionToken);
    }
  } finally {
    clock.mockRestore();
    try {
      await observer.leave();
    } finally {
      await harness.close();
    }
  }
});
