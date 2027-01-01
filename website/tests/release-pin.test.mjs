import { test } from 'node:test';
import assert from 'node:assert/strict';
import { automaticPin, pinFor, releaseNow } from '../admin/pin.mjs';
import { part, pinHTML, pinInclude, plannedInclude } from '../admin/parts.mjs';
import { defaults } from '../admin/settings.mjs';

const both = { released: true, systems: ['windows', 'linux'], version: '1.0.1', linuxVersion: '1.1.0' };

test('the first render and browser agree when Linux ships first', () => {
  const expected = { word: 'NEW RELEASE', text: 'Cinder v1.1.0' };
  assert.deepEqual(automaticPin(both), expected);
  const html = pinHTML(pinFor(defaults, both));
  assert.ok(pinInclude(html, both).includes('/page/pin?release=1.1.0"'));
  assert.equal(part('pin', { settings: defaults }, '1.1.0'), html);
  assert.ok(plannedInclude('', both).includes('/page/planned?release=1.0.1"'));
});

test('compare numeric versions and ignore unpublished builds', () => {
  assert.equal(releaseNow({ ...both, version: '1.1.10', linuxVersion: '1.1.9' }), '1.1.10');
  assert.equal(releaseNow({ ...both, version: '1.1.9', linuxVersion: '1.1.10' }), '1.1.10');
  assert.equal(releaseNow({ ...both, version: '1.1.0' }), '1.1.0');
  assert.equal(releaseNow({ ...both, systems: ['windows'] }), '1.0.1');
  assert.equal(releaseNow({ ...both, linuxVersion: '' }), '1.0.1');
  assert.equal(releaseNow({ ...both, released: false }), '');
});

test('an owner pin must be confirmed again for the higher version', () => {
  const custom = { ...defaults, pinOwn: true, pinText: 'Welcome', pinRelease: '1.0.1' };
  assert.equal(pinFor(custom, both).text, 'Cinder v1.1.0');
  const kept = { ...custom, pinRelease: releaseNow(both) };
  assert.equal(pinFor(kept, both).text, 'Welcome');
  assert.equal(pinFor(kept, { ...both, version: '1.1.0' }).text, 'Welcome');
});
