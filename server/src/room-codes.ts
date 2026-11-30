import { randomInt } from 'node:crypto';

const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const codeLength = 6;
const maxAttempts = 32;
const validInput = new RegExp(`^[${alphabet}${alphabet.toLowerCase()}]{${codeLength}}$`);

export function normalizeRoomCode(input: string) {
  const trimmed = input.trim();
  return validInput.test(trimmed) ? trimmed.toUpperCase() : undefined;
}

function generateRoomCode() {
  return Array.from({ length: codeLength }, () => alphabet.charAt(randomInt(alphabet.length))).join('');
}

export class RoomCodes {
  private readonly active = new Map<string, string>();
  private readonly issued = new Set<string>();
  private readonly generate: () => string;

  constructor(generate = generateRoomCode) {
    this.generate = generate;
  }

  assign(roomId: string) {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const code = this.generate();
      if (this.issued.has(code)) continue;
      this.active.set(code, roomId);
      this.issued.add(code);
      return code;
    }
    throw new Error('room-code-unavailable');
  }

  resolve(input: string) {
    const code = normalizeRoomCode(input);
    if (!code) return { error: 'invalid-room-code' } as const;
    const roomId = this.active.get(code);
    if (roomId) return { roomId };
    return { error: this.issued.has(code) ? 'expired-room-code' : 'unknown-room-code' } as const;
  }

  release(code: string) {
    this.active.delete(code);
  }
}
