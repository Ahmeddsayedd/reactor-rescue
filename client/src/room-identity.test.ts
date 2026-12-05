import { expect, it, vi } from 'vitest';
import { copyRoomField } from './room-identity.tsx';

it.each(['ABCD23', 'https://crew.example/?invite=ABCD23'])('copies the exact displayed value %s', async (value) => {
  const field = { value, focus: vi.fn(), select: vi.fn() };
  const clipboard = { writeText: vi.fn().mockResolvedValue(undefined) };

  await expect(copyRoomField(field, clipboard)).resolves.toBe(true);
  expect(clipboard.writeText).toHaveBeenCalledExactlyOnceWith(value);
  expect(field.focus).not.toHaveBeenCalled();
  expect(field.select).not.toHaveBeenCalled();
});

it.each([undefined, { writeText: vi.fn().mockRejectedValue(new Error('Permission denied')) }])(
  'focuses and selects the field for manual copying when clipboard access fails',
  async (clipboard) => {
    const field = { value: 'ABCD23', focus: vi.fn(), select: vi.fn() };

    await expect(copyRoomField(field, clipboard)).resolves.toBe(false);
    expect(field.focus).toHaveBeenCalledTimes(1);
    expect(field.select).toHaveBeenCalledTimes(1);
    expect(field.focus).toHaveBeenCalledBefore(field.select);
  },
);
