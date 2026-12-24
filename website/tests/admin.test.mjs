import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { defaults, publishedSettings, settings as check } from '../admin/settings.mjs';
import { server } from '../admin/server.mjs';

test('old default button labels follow the release, custom button text stays', () => {
  const saved = { homeButton: 'Install Cinder', homeTitle: 'My title' };
  const page = publishedSettings(saved);
  assert.equal(page.homeButton, '');
  assert.equal(publishedSettings({ homeButton: 'Preview installation' }).homeButton, '');
  assert.equal(page.homeTitle, saved.homeTitle);
  assert.equal(saved.homeButton, 'Install Cinder');
  assert.equal(publishedSettings({ homeButton: 'Read the guide' }).homeButton, 'Read the guide');
});

test('Discord PKCE, owner check, session, write protection, persistence and history', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cinder-admin-'));
  const owner = '123456789012345678',
    file = join(dir, 'history.json'),
    stats = join(dir, 'totals.json');
  assert.throws(() => server({ owner: [owner], file }));
  assert.throws(() => server({ owner: owner + ',' + owner, file }));
  const { mapReviews, announcementType, announcementTitle, announcementEnabled, ...rest } = defaults;
  const { pluginAuthors, pluginCredits, ...legacy } = rest;
  writeFileSync(file, JSON.stringify([{ revision: 0, at: null, settings: legacy }]));
  let identity = '999999999999999999',
    challenge;
  const request = async (url, opts) => {
    if (url.endsWith('token')) {
      assert.equal(
        createHash('sha256').update(opts.body.get('code_verifier')).digest('base64url'),
        challenge,
      );
      assert.equal(opts.body.get('client_secret'), null);
      return Response.json({ access_token: 'test-value' });
    }
    assert.equal(opts.headers.Authorization, 'Bearer test-value');
    return Response.json({ id: identity, username: 'test' });
  };
  let api, url;
  async function start() {
    api = server({ owner, file, stats, request });
    await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
    url = 'http://127.0.0.1:' + api.address().port;
  }
  await start();
  t.after(() => {
    api.close();
    rmSync(dir, { recursive: true });
  });
  const get = (path, cookie = '') => fetch(url + path, { redirect: 'manual', headers: { cookie } });
  async function login() {
    const init = await get('/api/auth/login');
    const params = new URL(init.headers.get('location')).searchParams;
    assert.equal(params.get('scope'), 'identify');
    challenge = params.get('code_challenge');
    const cb = '/api/auth/callback?code=example&state=' + params.get('state');
    const pending = init.headers.get('set-cookie').split(';')[0];
    assert.match((await get(cb)).headers.get('location'), /error=state/);
    const result = await get(cb, pending);
    assert.match((await get(cb, pending)).headers.get('location'), /error=state/);
    return result;
  }
  assert.equal((await get('/api/admin')).status, 401);
  assert.match((await login()).headers.get('location'), /error=denied/);
  identity = owner;
  const auth = await login();
  assert.equal(auth.headers.get('location'), '/admin');
  const session = auth.headers.getSetCookie().at(-1);
  assert.match(session, /Secure; HttpOnly; SameSite=Lax/);
  const cookie = session.split(';')[0];
  const { csrf, settings, ownerId } = await (await get('/api/admin', cookie)).json();
  assert.equal(ownerId, owner);
  assert.equal((await get('/api/admin/stats')).status, 401);
  assert.equal((await get('/api/admin/stats', cookie)).status, 404);
  writeFileSync(stats, '{"2026-12-24":{"visit windows":2}}');
  assert.deepEqual(await (await get('/api/admin/stats', cookie)).json(), { '2026-12-24': { 'visit windows': 2 } });
  assert.deepEqual(settings.mapReviews, {});
  assert.deepEqual(settings.pluginAuthors, {});
  assert.deepEqual(settings.pluginCredits, {});
  assert.equal(settings.announcementType, 'info');
  assert.equal(settings.announcementEnabled, true);
  assert.equal(settings.announcementTitle, '');
  const post = (body, headers = {}, path = '/api/admin') =>
    fetch(url + path, {
      method: 'POST',
      headers: {
        origin: 'https://cinder.inimi.dev',
        'x-cinder-csrf': csrf,
        cookie,
        'content-type': 'application/json',
        ...headers,
      },
      body: JSON.stringify(body),
    });
  assert.equal((await post({}, { origin: 'https://example.org' })).status, 403);
  assert.equal((await post({}, { 'x-cinder-csrf': '' })).status, 403);
  assert.equal((await post({ revision: 0, settings: {} })).status, 400);
  const hash = 'e'.repeat(64),
    alice = 'a'.repeat(12),
    bob = 'b'.repeat(12),
    carol = 'c'.repeat(12);
  for (const extra of [
    { ownerId: identity },
    { announcementType: '__proto__' },
    { announcementEnabled: 1 },
    { announcementTitle: 'a'.repeat(101) },
    { mapReviews: { [hash]: 'supported' } },
    { mapReviews: { fake: 'testing' } },
    { pluginAuthors: { [alice]: { name: 'x', link: 'javascript:alert(1)', show: 'shown' } } },
    { pluginCredits: { Example: [{ name: '', link: '' }] } },
  ]) {
    assert.equal((await post({ revision: 0, settings: { ...settings, ...extra } })).status, 400);
  }
  const value = {
    revision: 0,
    settings: {
      ...settings,
      mapReviews: { [hash]: 'testing' },
      announcement: 'Live',
      announcementType: 'warning',
      announcementTitle: 'Maintenance',
      announcementEnabled: false,
      hiddenMaps: ['win/x64/stable/1'],
      pluginAuthors: {
        [alice]: { name: ' Alice B ', link: 'https://example.org', show: 'shown' },
        [bob]: { name: 'Secret', link: 'https://example.org/bob', show: 'hidden' },
        [carol]: { name: 'Private', link: '', show: 'anonymous' },
      },
      pluginCredits: { Example: [{ name: 'Dana', link: '' }] },
    },
  };
  assert.equal((await post(value)).status, 200);
  assert.equal((await post(value)).status, 409);
  const site = await (await get('/api/site')).json();
  const panel = await (await get('/api/admin', cookie)).json();
  assert.equal(panel.settings.announcement, 'Live');
  assert.equal(panel.settings.announcementTitle, 'Maintenance');
  assert.equal(site.settings.announcement, '');
  assert.equal(site.settings.announcementType, 'warning');
  assert.equal(site.settings.announcementEnabled, false);
  assert.equal(site.settings.announcementTitle, '');
  assert.equal(site.csrf, undefined);
  assert.equal(site.ownerId, undefined);
  assert.equal(site.settings.mapReviews[hash], 'testing');
  assert.deepEqual(site.settings.pluginAuthors, {
    [alice]: { name: 'Alice B', link: 'https://example.org/', show: 'shown' },
    [bob]: { name: '', link: '', show: 'hidden' },
    [carol]: { name: '', link: '', show: 'anonymous' },
  });
  assert.equal(panel.settings.pluginAuthors[bob].name, 'Secret');
  // An editor from before this version doesn't send the fields. They stay as they are.
  const { pluginAuthors: a, pluginCredits: c, ...older } = panel.settings;
  assert.equal((await post({ revision: 1, settings: { ...older, accent: 'mint' } })).status, 200);
  const kept = await (await get('/api/admin', cookie)).json();
  assert.deepEqual(kept.settings.pluginAuthors, a);
  assert.deepEqual(kept.settings.pluginCredits, { Example: [{ name: 'Dana', link: '' }] });
  assert.equal((await post({ revision: 2, restore: 0 })).status, 200);
  assert.deepEqual((await (await get('/api/site')).json()).settings.pluginAuthors, {});
  assert.equal((await post({ revision: 3, restore: 1 })).status, 200);
  assert.deepEqual((await (await get('/api/admin', cookie)).json()).settings.pluginAuthors, a);
  assert.equal((await post({ revision: 4, restore: 0 })).status, 200);
  assert.deepEqual((await (await get('/api/site')).json()).settings.mapReviews, {});
  assert.equal((await post({}, {}, '/api/auth/logout')).status, 200);
  assert.equal((await get('/api/admin', cookie)).status, 401);
  await new Promise((resolve) => api.close(resolve));
  await start();
  assert.equal((await (await get('/api/site')).json()).revision, 5);
});

test('author settings refuse bad ids, names and links', () => {
  const id = '0123456789ab';
  const author = (value) => ({ ...defaults, pluginAuthors: { [id]: { name: '', link: '', show: 'shown', ...value } } });
  const own = (list) => ({ ...defaults, pluginCredits: { Example: list } });
  const good = check(author({ name: ' José 👩‍💻 ', link: ' https://example.org/a?b=1#c ' }));
  assert.deepEqual(good.pluginAuthors[id], {
    name: 'José 👩‍💻',
    link: 'https://example.org/a?b=1#c',
    show: 'shown',
  });
  assert.deepEqual(check(author({})).pluginAuthors, {}, 'nothing changed, nothing saved');
  assert.deepEqual(check(own([])).pluginCredits, { Example: [] }, 'an empty list hides the authors');
  const bidi = String.fromCharCode(0x202e),
    zero = String.fromCharCode(0x200b);
  for (const value of [
    { name: 'x'.repeat(61) },
    { name: 'a' + bidi + 'b' },
    { name: 'a' + zero + 'b' },
    { name: 'a\nb' },
    { name: String.fromCharCode(0x200d) },
    { name: 1 },
    { show: 'secret' },
    { show: 'toString' },
    { extra: '' },
    { link: 'http://example.org' },
    { link: 'javascript:alert(1)' },
    { link: 'data:text/html,x' },
    { link: '//example.org' },
    { link: 'https://user:password@example.org' },
    { link: 'https://user@example.org' },
    { link: 'https:example.org' },
    { link: 'https://' },
    { link: 'https://example.org\\@evil.example' },
    { link: 'https://example.org/a b' },
    { link: 'https://example.org/' + bidi },
    { link: 'https://example.org/' + 'x'.repeat(300) },
  ])
    assert.throws(() => check(author(value)), /Invalid settings/, JSON.stringify(value));
  for (const bad of ['ABCDEF012345', 'short', '__proto__', 'Alice'])
    assert.throws(() => check({ ...defaults, pluginAuthors: JSON.parse(`{"${bad}":{"name":"a","link":"","show":"shown"}}`) }));
  const one = { name: 'Alice', link: '' };
  for (const list of [{}, 'Alice', [null], ['Alice'], [{ name: 'Alice' }], [{ name: ' ', link: '' }], Array(21).fill(one)])
    assert.throws(() => check(own(list)), /Invalid settings/);
  assert.throws(() => check({ ...defaults, pluginCredits: { 'a b': [one] } }));
});
