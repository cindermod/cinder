import test from 'node:test';
import assert from 'node:assert/strict';
import { match, devices, channels, published } from '../components/map-status.mjs';

const key = 'win/x64/canary',
  build = '2.0.102047';
const checked = '2026-12-21T14:00:00Z',
  now = Date.parse(checked);
const feed = { targets: { [key]: { build, checked } } };
const entry = {
  signed: true,
  status: 'verified-static',
  discord: { platform: 'win', channel: 'canary', arch: 'x64', build },
};
const maps = published({ format: 1, maps: [entry] });

test('each of the 18 combinations gets a unique key', () => {
  assert.equal(
    new Set(devices.flatMap(([id]) => Object.keys(channels).map((c) => id + '/' + c))).size,
    18,
  );
});
test('match the exact build, channel, OS and architecture', () => {
  const compat = { 'win/x64': { [build]: 'partial' } };
  assert.equal(match(key, feed, maps, compat, now).state, 'signed');
  assert.equal(match(key, feed, maps, compat, now).rating, 'Partial');
  for (const other of [
    { arch: 'arm64' },
    { channel: 'ptb' },
    { platform: 'linux' },
    { build: '2.0.102033' },
  ]) {
    const older = published({
      format: 1,
      maps: [{ ...entry, discord: { ...entry.discord, ...other } }],
    });
    assert.equal(match(key, feed, older, compat, now).state, 'scan');
  }
});
test('missing sources are distinct from an absent map or stale build', () => {
  assert.equal(match(key, feed, null, {}, now).label, 'Maps unavailable');
  assert.equal(match(key, null, maps, {}, now).label, 'Feed unavailable');
  assert.equal(match(key, feed, maps, {}, now + 36 * 60000).last, checked);
  assert.equal(
    match(key, { targets: { [key]: { build, checked, unavailable: true } } }, maps, {}, now).last,
    checked,
  );
  assert.equal(match(key, feed, new Map(), {}, now).label, 'No matching map');
});
test('reject malformed indexes and exclude unsigned, experimental and malformed entries', () => {
  assert.throws(() => published({ format: 2, maps: [] }));
  assert.equal(
    published({
      format: 1,
      maps: [
        { ...entry, signed: false },
        { ...entry, status: 'experimental' },
        { ...entry, discord: { ...entry.discord, build: '<script>' } },
      ],
    }).size,
    0,
  );
});
