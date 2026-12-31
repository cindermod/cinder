// A response started before a tab became visible can arrive after the next one.
import assert from 'node:assert/strict';
import test from 'node:test';

test('settings never go back to an older revision, even when the newer data looks the same', async (t) => {
  const snapshot = (revision, announcement, hiddenPages = []) => ({
    revision,
    settings: { announcement, hiddenPages, pluginAuthors: {}, pluginCredits: {} },
  });
  const doc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  t.after(() => {
    if (doc) Object.defineProperty(globalThis, 'document', doc);
    else delete globalThis.document;
  });
  const style = {};
  globalThis.document = {
    documentElement: { dataset: {}, classList: { toggle() {}, add() {} } },
    getElementById(id) {
      if (id === 'site-settings') return { textContent: JSON.stringify(snapshot(10, 'first')) };
      if (id === 'site-hidden') return style;
      return null;
    },
  };
  const pending = [];
  t.mock.method(globalThis, 'fetch', () => new Promise((resolve) => {
    pending.push((data) => resolve({ ok: true, json: async () => data }));
  }));
  const { get, refresh, subscribe, cameWithPage } = await import('../components/site-store.mjs');
  const seen = [];
  const stop = subscribe(() => seen.push(get().announcement));
  // There has been no explicit read yet. The page already carries revision 10.
  const early = refresh();
  pending.shift()(snapshot(9, 'obsolete'));
  await early;
  assert.equal(get().announcement, 'first');
  assert.equal(cameWithPage(), true);

  const first = refresh();
  const second = refresh();
  const [older, newer] = pending.splice(0);
  newer(snapshot(12, 'second'));
  await second;
  const current = get();
  older(snapshot(11, 'late', ['library']));
  await first;
  assert.equal(get(), current);
  assert.deepEqual(get().hiddenPages, []);
  assert.doesNotMatch(style.textContent, /library/);

  async function send(data) {
    const update = refresh();
    pending.shift()(data);
    await update;
  }
  await send(snapshot(14, 'second'));
  await send(snapshot(13, 'late again'));
  await send(snapshot(undefined, 'unversioned'));
  assert.equal(get(), current);
  assert.deepEqual(seen, ['second']);
  // Restoring older settings is a new revision.
  await send(snapshot(15, 'first', ['library']));
  stop();
  assert.deepEqual(seen, ['second', 'first']);
  assert.match(style.textContent, /library/);
});
