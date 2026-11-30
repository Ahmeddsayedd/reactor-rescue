const maxRawLength = 128;
const maxNameLength = 24;

export function validateDisplayName(input: unknown) {
  if (typeof input !== 'string') return { code: 'invalid-display-name' } as const;
  if (input.length > maxRawLength) return { code: 'display-name-too-long' } as const;

  const displayName = input.normalize('NFC').replace(/\p{Zs}+/gu, ' ').replace(/^ | $/g, '');
  if (/[^\p{L}\p{M}\p{N} .'’-]/u.test(displayName) || !/[\p{L}\p{N}]/u.test(displayName)) {
    return { code: 'invalid-display-name' } as const;
  }
  if ([...displayName].length > maxNameLength) return { code: 'display-name-too-long' } as const;
  return { displayName } as const;
}
