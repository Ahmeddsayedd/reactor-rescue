export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const ROOM_CODE_LENGTH = 6;
export const ROOM_CODE_PATH = '/room-code';

const validInput = new RegExp(`^[${ROOM_CODE_ALPHABET}${ROOM_CODE_ALPHABET.toLowerCase()}]{${ROOM_CODE_LENGTH}}$`);

export function normalizeRoomCode(input: string) {
  const trimmed = input.trim();
  return validInput.test(trimmed) ? trimmed.toUpperCase() : undefined;
}
