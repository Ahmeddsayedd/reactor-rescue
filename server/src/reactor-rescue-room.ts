import { randomUUID } from 'node:crypto';
import { Room, ServerError, type Client } from '@colyseus/core';
import {
  ACTION_ACKNOWLEDGEMENT_MESSAGE, ACTION_MESSAGE, IDENTITY_CLAIM_MATCHMAKE_CODE,
  MULTIPLAYER_PROTOCOL_VERSION, PROTOCOL_INCOMPATIBLE_MATCHMAKE_CODE,
  type ActionAcknowledgement, type ActionRejectionCode,
} from '../../shared/src/multiplayer.ts';
import { validateDisplayName } from './display-name.ts';
import type { RoomCodes } from './room-codes.ts';
import { CrewSeatState, SynchronizedRoomState } from './room-state.ts';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasIdentityClaim(value: Record<string, unknown>) {
  return ['playerId', 'seatId', 'sessionId', 'reconnectionToken'].some((key) => Object.hasOwn(value, key));
}

export class ReactorRescueRoom extends Room<{ state: SynchronizedRoomState }> {
  readonly #roomCodes: RoomCodes;
  readonly #seatsBySession = new Map<string, string>();
  #nextPlayerNumber = 1;
  #code?: string;

  constructor(roomCodes: RoomCodes) {
    super();
    this.#roomCodes = roomCodes;
  }

  static async onAuth(_token: string, options: unknown) {
    if (!isRecord(options) || options.protocolVersion !== MULTIPLAYER_PROTOCOL_VERSION) {
      throw new ServerError(PROTOCOL_INCOMPATIBLE_MATCHMAKE_CODE, 'protocol-incompatible');
    }
    if (hasIdentityClaim(options)) throw new ServerError(IDENTITY_CLAIM_MATCHMAKE_CODE, 'identity-claim-not-allowed');
    return true;
  }

  onCreate() {
    const state = new SynchronizedRoomState();
    this.setState(state);
    this.#code = this.#roomCodes.assign(this.roomId);
    state.roomCode = this.#code;
    this.onMessage<unknown>(ACTION_MESSAGE, (client, message) => this.#handleLobbyAction(client, message));
  }

  onJoin(client: Client) {
    const seatId = randomUUID();
    const player = new CrewSeatState({
      playerId: randomUUID(), displayName: `Player ${this.#nextPlayerNumber++}`, connected: true,
    });
    this.#seatsBySession.set(client.sessionId, seatId);
    this.state.crew.set(seatId, player);
  }

  onLeave(client: Client) {
    const seatId = this.#seatsBySession.get(client.sessionId);
    if (!seatId) return;
    this.#seatsBySession.delete(client.sessionId);
    this.state.crew.delete(seatId);
  }

  #handleLobbyAction(client: Client, message: unknown) {
    if (!isRecord(message) || message.scope !== 'lobby') return;
    const { requestId } = message;
    if (typeof requestId !== 'string' || requestId.length === 0 || requestId.length > 128) return;

    const code = this.#setDisplayName(client, message);
    const acknowledgement: ActionAcknowledgement = code
      ? { scope: 'lobby', requestId, result: 'rejected', code }
      : { scope: 'lobby', requestId, result: 'accepted' };
    client.send(ACTION_ACKNOWLEDGEMENT_MESSAGE, acknowledgement);
  }

  #setDisplayName(client: Client, message: Record<string, unknown>): ActionRejectionCode | undefined {
    const { intent } = message;
    if (hasIdentityClaim(message) || (isRecord(intent) && hasIdentityClaim(intent))) return 'identity-claim-not-allowed';
    if (!isRecord(intent) || intent.kind !== 'set-display-name'
      || !Object.keys(message).every((key) => key === 'scope' || key === 'requestId' || key === 'intent')
      || !Object.keys(intent).every((key) => key === 'kind' || key === 'displayName')) return 'invalid-payload';
    if (this.state.phase !== 'lobby') return 'wrong-phase';
    const seatId = this.#seatsBySession.get(client.sessionId);
    const seat = seatId && this.state.crew.get(seatId);
    if (!seat) return 'seat-not-eligible';

    const name = validateDisplayName(intent.displayName);
    if (name.code) return name.code;
    seat.displayName = name.displayName;
  }

  onDispose() {
    this.#seatsBySession.clear();
    if (this.#code) this.#roomCodes.release(this.#code);
  }
}
