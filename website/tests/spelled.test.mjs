import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spelled } from '../components/spelled.mjs';

test('plugin names are spelled as people type them', () => {
  for (const [name, words] of Object.entries({
    MessageLogger: 'Message Logger',
    PinDMs: 'Pin DMs',
    CopyUserURLs: 'Copy User URLs',
    AutoDNDWhilePlaying: 'Auto DND While Playing',
    MutualGroupDMs: 'Mutual Group DMs',
    XSOverlay: 'XS Overlay',
    ReviewDB: 'Review DB',
    petpet: 'petpet',
  }))
    assert.equal(spelled(name), words);
});
