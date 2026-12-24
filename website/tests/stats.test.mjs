import test from 'node:test';
import assert from 'node:assert/strict';
import { summary } from '../components/stats.mjs';

const totals = {
  '2026-12-25': { 'visit windows': 2, 'visit linux': 5, 'file:CinderInstaller-windows-x86_64.exe windows': 1 },
  '2026-12-24': { 'visit windows': 4, 'script-windows windows': 3, 'script-windows other': 1 },
};

test('the totals of all days and of the newest', () => {
  const all = summary(totals);
  assert.deepEqual(all.counts, [
    ['Website visits', 11],
    ['Install script, Windows', 4],
    ['CinderInstaller-windows-x86_64.exe', 1],
  ]);
  assert.deepEqual(all.visits, [['Windows', 6], ['Linux', 5]]);
  assert.equal(all.first, '2026-12-24');
  const last = summary(totals, 1);
  assert.deepEqual(last.visits, [['Linux', 5], ['Windows', 2]]);
  assert.equal(last.first, '2026-12-25');
  assert.deepEqual(summary({}), { counts: [], visits: [], first: undefined });
});
