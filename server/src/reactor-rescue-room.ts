import { Room, ServerError } from '@colyseus/core';
import { MULTIPLAYER_PROTOCOL_VERSION, PROTOCOL_INCOMPATIBLE_MATCHMAKE_CODE } from '../../shared/src/multiplayer.ts';
import type { RoomCodes } from './room-codes.ts';
import { SynchronizedRoomState } from './room-state.ts';

export class ReactorRescueRoom extends Room<{ state: SynchronizedRoomState }> {
  readonly #roomCodes: RoomCodes;
  #code?: string;

  constructor(roomCodes: RoomCodes) {
    super();
    this.#roomCodes = roomCodes;
  }

  static async onAuth(_token: string, options: { protocolVersion?: unknown } | null) {
    if (options?.protocolVersion !== MULTIPLAYER_PROTOCOL_VERSION) {
      throw new ServerError(PROTOCOL_INCOMPATIBLE_MATCHMAKE_CODE, 'protocol-incompatible');
    }
    return true;
  }

  onCreate() {
    const state = new SynchronizedRoomState();
    this.setState(state);
    this.#code = this.#roomCodes.assign(this.roomId);
    state.roomCode = this.#code;
  }

  onDispose() {
    if (this.#code) this.#roomCodes.release(this.#code);
  }
}
