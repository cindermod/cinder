import test from 'node:test';
import assert from 'node:assert/strict';
import { defaults } from '../admin/settings.mjs';
import {
  versionGroups,
  inventory,
  listing,
  match,
  devices,
  channels,
  published,
} from '../components/map-status.mjs';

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
test('Linux on Arm, which Discord has not released, is no broken feed', () => {
  for (const targets of [{}, { 'linux/arm64/stable': { unavailable: true } }])
    assert.equal(match('linux/arm64/stable', { targets }, maps, {}, now).label, 'Not released by Discord yet');
  assert.equal(match('linux/arm64/stable', null, maps, {}, now).label, 'Feed unavailable');
  assert.equal(match('win/arm64/stable', { targets: {} }, maps, {}, now).label, 'Feed unavailable');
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

test('owner inventory includes unpublished maps and links only to the exact indexed file', () => {
  const name = 'canary-win-x64-' + build + '.json';
  const sha256 = 'c'.repeat(64);
  const id = key + '/' + build;
  const item = (extra = {}) =>
    inventory({ format: 1, maps: [{ ...entry, name, sha256, ...extra }] }).get(id);
  assert.equal(item().href, '/maps/' + name);
  assert.equal(item().hash, sha256);
  assert.equal(item({ name: '../index.json' }).href, null);
  assert.equal(item({ sha256: 'bad' }).hash, null);
  assert.equal(listing(id, item(), defaults, feed), 'Published');
  for (const flags of [{ status: 'experimental' }, { signed: false }, { status: 'unknown' }]) {
    assert.equal(
      listing(id, item(flags), { ...defaults, mapReviews: { [sha256]: 'verified' } }, feed),
      'Ineligible',
    );
  }
  for (const [field, value] of [
    ['hiddenDevices', 'win/x64'],
    ['hiddenPages', 'builds'],
    ['hiddenChannels', 'canary'],
    ['hiddenMaps', id],
  ]) {
    assert.match(listing(id, item(), { ...defaults, [field]: [value] }, feed), /hidden/i);
  }
  const tableOnly = { ...defaults, showMapHistory: false };
  assert.equal(listing(id, item(), tableOnly, feed), 'Published');
  assert.equal(listing(id, item(), tableOnly, { targets: { [key]: { build: '1' } } }), 'List hidden');
});

test('version history merges sources per target and respects publication controls', () => {
  const past = { build: '2.0.10', checked };
  const versions = { targets: { [key]: { build, checked, history: [past, { build: 'bad' }, past] } } };
  const id = key + '/2.0.10';
  const mapIndex = published({
    format: 1,
    maps: [{ ...entry, discord: { ...entry.discord, build: '2.0.10' } }, entry],
  });
  const rows = versionGroups(versions, mapIndex, defaults).get(key);
  assert.equal(rows.size, 2);
  assert.equal(rows.get(past.build).map.status, entry.status);
  assert.equal(rows.get(build).current, true);
  const hidden = { ...defaults, hiddenMaps: [id] };
  assert.equal(versionGroups(versions, mapIndex, hidden).get(key).get(past.build).map, undefined);
  assert.equal(versionGroups(versions, mapIndex, { ...defaults, hiddenChannels: ['canary'] }).size, 0);
  assert.equal(versionGroups(versions, mapIndex, { ...defaults, hiddenDevices: ['win/x64'] }).size, 0);
  assert.equal(versionGroups(null, mapIndex, { ...defaults, showMapHistory: false }).size, 0);
  assert.equal(versionGroups(null, mapIndex, hidden, true).get(key).size, 2);
});
