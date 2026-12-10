export const MAX_MULTIPLAYER_MESSAGE_BYTES = 4 * 1024;
export const MAX_MATCHMAKING_BODY_BYTES = 1024;
export const MATCHMAKING_BODY_TIMEOUT_MS = 5_000;
export const MAX_PENDING_ADMISSIONS_PER_PEER = 8;
export const MAX_PENDING_LOBBY_ACTIONS = 8;
export const MAX_ROOM_MESSAGES_PER_SECOND = 120;
export const ACTION_BURST = 24;
export const ACTIONS_PER_SECOND = 8;
export const ACTION_REJECTION_INTERVAL_MS = 1_000;
export const MAX_ADMISSION_PEERS = 2_048;
const ADMISSION_BURST = 60;
const ADMISSIONS_PER_SECOND = 10;
const ADMISSION_IDLE_MS = 60_000;

export class TokenBucket {
  readonly #capacity: number;
  readonly #perSecond: number;
  #tokens: number;
  #updatedAt: number;

  constructor(capacity: number, perSecond: number, now: number) {
    this.#capacity = capacity;
    this.#perSecond = perSecond;
    this.#tokens = capacity;
    this.#updatedAt = now;
  }

  take(now: number) {
    const elapsed = Math.max(0, now - this.#updatedAt);
    this.#tokens = Math.min(this.#capacity, this.#tokens + elapsed * this.#perSecond / 1_000);
    this.#updatedAt += elapsed;
    if (this.#tokens < 1) return false;
    this.#tokens--;
    return true;
  }
}

type Peer = { bucket: TokenBucket; lastSeen: number; pending: number };

export class AdmissionTraffic {
  readonly #peers = new Map<string, Peer>();
  #nextSweep = 0;

  take(peerAddress: string | undefined, now: number) {
    if (now >= this.#nextSweep) {
      for (const [address, peer] of this.#peers) {
        if (peer.pending === 0 && now - peer.lastSeen >= ADMISSION_IDLE_MS) this.#peers.delete(address);
      }
      this.#nextSweep = now + 1_000;
    }

    const key = peerAddress ?? '';
    let peer = this.#peers.get(key);
    if (!peer) {
      if (this.#peers.size >= MAX_ADMISSION_PEERS) return;
      peer = { bucket: new TokenBucket(ADMISSION_BURST, ADMISSIONS_PER_SECOND, now), lastSeen: now, pending: 0 };
      this.#peers.set(key, peer);
    }
    peer.lastSeen = now;
    if (peer.bucket.take(now)) return peer;
  }

  clear() {
    this.#peers.clear();
  }
}
