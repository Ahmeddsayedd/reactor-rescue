import type { ComponentProps } from 'react';

/** Unavailable in-place controls remain discoverable and retain keyboard focus. */
export function FocusableButton({ disabled, onClick, ...props }: ComponentProps<'button'>) {
  return <button {...props} aria-disabled={disabled || undefined}
    onClick={disabled ? (event) => event.preventDefault() : onClick} />;
}
