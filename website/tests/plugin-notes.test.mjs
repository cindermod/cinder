import test from 'node:test';
import assert from 'node:assert/strict';
import { notesFor, privacyShown, showPrivacy } from '../components/plugin-notes.mjs';

const said = { privacy: ['Sends the text to Example.'], security: ['Turns a warning off.'] };

test('security comes first and stays when the privacy notes are off', () => {
  assert.deepEqual(notesFor(said, true), [
    ['Security', said.security],
    ['Privacy', said.privacy],
  ]);
  assert.deepEqual(notesFor(said, false), [['Security', said.security]]);
  assert.deepEqual(notesFor({ privacy: [], security: [] }, true), []);
  assert.deepEqual(notesFor(undefined, true), []);
});
test('the notes show until somebody turns them off, and nothing is kept for on', () => {
  const kept = new Map();
  const storage = () => ({
    getItem: (k) => kept.get(k) ?? null,
    setItem: (k, v) => kept.set(k, v),
    removeItem: (k) => kept.delete(k),
  });
  assert.equal(privacyShown(storage), true);
  showPrivacy(storage, false);
  assert.equal(privacyShown(storage), false);
  showPrivacy(storage, true);
  assert.equal(privacyShown(storage), true);
  assert.equal(kept.size, 0);
});
test('a browser that keeps nothing shows them', () => {
  const none = () => {
    throw new Error('SecurityError');
  };
  showPrivacy(none, false);
  assert.equal(privacyShown(none), true);
});
