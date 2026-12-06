import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { ActionAcknowledgement } from '../../shared/src/multiplayer.ts';

type DisplayNameFormProps = {
  displayName: string;
  acknowledgement?: ActionAcknowledgement;
  onSave: (name: string) => string | undefined;
};

export function DisplayNameForm({ displayName, acknowledgement, onSave }: DisplayNameFormProps) {
  const [draft, setDraft] = useState<string>();
  const [pendingId, setPendingId] = useState<string>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!pendingId || acknowledgement?.scope !== 'lobby' || acknowledgement.requestId !== pendingId) return;
    setPendingId(undefined);
    if (acknowledgement.result === 'accepted') {
      setDraft(undefined);
    } else {
      const { code } = acknowledgement;
      setError(code === 'display-name-too-long' ? 'Use a display name with 24 characters or fewer.'
        : code === 'invalid-display-name' ? 'Use a name with at least one letter or number. Spaces, periods, apostrophes, and hyphens are allowed.'
          : 'Could not save your display name. Try again.');
    }
  }, [acknowledgement, pendingId]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pendingId) return;
    const requestId = onSave(draft ?? displayName);
    setPendingId(requestId);
    setError(requestId ? undefined : 'Could not save your display name. Try again.');
  }

  return <form className="crew-name-form" onSubmit={submit}>
    <label htmlFor="crew-display-name">Display name</label>
    <div className="room-field-actions">
      <input id="crew-display-name" autoComplete="nickname" value={draft ?? displayName} readOnly={!!pendingId}
        aria-invalid={!!error || undefined} aria-describedby={error ? 'crew-display-name-error' : undefined}
        onChange={(event) => {
          setDraft(event.currentTarget.value);
          setError(undefined);
        }} />
      <button type="submit" aria-disabled={!!pendingId || undefined}>{pendingId ? 'Saving…' : 'Save name'}</button>
    </div>
    {error && <p id="crew-display-name-error" className="crew-name-error" role="alert">{error}</p>}
  </form>;
}

export async function copyRoomField(
  field: Pick<HTMLInputElement, 'value' | 'focus' | 'select'>,
  clipboard: Pick<Clipboard, 'writeText'> | undefined,
) {
  try {
    if (clipboard) {
      await clipboard.writeText(field.value);
      return true;
    }
  } catch {
    // Permission and browser restrictions can prevent writing to the clipboard.
  }
  field.focus();
  field.select();
  return false;
}

function CopyField({ id, label, value }: { id: string; label: 'Room code' | 'Invite link'; value: string }) {
  const input = useRef<HTMLInputElement>(null);
  const [feedback, setFeedback] = useState('');
  const subject = label.toLowerCase();

  async function copy() {
    const field = input.current;
    if (!field) return;
    const copied = await copyRoomField(field, navigator.clipboard);
    setFeedback(copied ? `${label} copied.` : `Could not copy the ${subject}. Copy the selected text manually.`);
  }

  return <div className="invite-copy-field">
    <label htmlFor={id}>{label}</label>
    <div className="room-field-actions">
      <input id={id} ref={input} value={value} readOnly spellCheck={false} onFocus={(event) => event.currentTarget.select()} />
      <button type="button" onClick={() => void copy()}>Copy {subject}</button>
    </div>
    <span role="status">{feedback}</span>
  </div>;
}

export function ShareInvite({ code, link }: { code: string; link?: string }) {
  return <section className="invite-share" aria-label="Room invitation">
    <CopyField id="invite-room-code" label="Room code" value={code} />
    {link && <CopyField id="invite-link" label="Invite link" value={link} />}
  </section>;
}
