import { Room } from '@colyseus/core';
import { SynchronizedRoomState } from './room-state.ts';

export const REACTOR_RESCUE_ROOM = 'reactor-rescue';

// Colyseus manages joins, leaves, and automatic disposal after the last client leaves.
export class ReactorRescueRoom extends Room<{ state: SynchronizedRoomState }> {
  onCreate() {
    this.setState(new SynchronizedRoomState());
  }
}
