import { Room } from '@colyseus/core';
import type { RoomCodes } from './room-codes.ts';
import { SynchronizedRoomState } from './room-state.ts';

export const REACTOR_RESCUE_ROOM = 'reactor-rescue';

export class ReactorRescueRoom extends Room<{ state: SynchronizedRoomState }> {
  readonly #roomCodes: RoomCodes;
  #code?: string;

  constructor(roomCodes: RoomCodes) {
    super();
    this.#roomCodes = roomCodes;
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
