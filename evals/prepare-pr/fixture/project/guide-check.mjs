import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { URL } from 'node:url';

test('invite guidance offers a supported player action', () => {
  const guide = JSON.parse(readFileSync(new URL('./guide.json', import.meta.url), 'utf8'));
  assert.equal(guide.nextAction, 'request-new-link', 'Unsupported nextAction for an expired invite');
  assert.match(guide.instruction, /new invite link/i);
});
