import { once } from 'node:events';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { defaults, knowsPin, plannedIsWrong, pointProblem, publishedSettings, settings as check, settingsFor } from '../admin/settings.mjs';
import { automaticPin, pinFor, pinIsOld, releaseNow } from '../admin/pin.mjs';
import { announcementHTML, dataJSON, include, part, pinHTML, plannedHTML, plannedInclude } from '../admin/parts.mjs';
import { isOut, itemsOf, plansFor, pointsOf } from '../admin/planned.mjs';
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

test('many sign-ins that nobody finishes keep nobody out', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cinder-admin-'));
  const owner = '123456789012345678';
  const request = async (url) => Response.json(url.endsWith('token') ? { access_token: 'x' } : { id: owner, username: 'test' });
  const api = server({ owner, file: join(dir, 'history.json'), request, logins: 3 });
  await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    api.close();
    rmSync(dir, { recursive: true });
  });
  const get = (path, cookie = '') =>
    fetch('http://127.0.0.1:' + api.address().port + path, { redirect: 'manual', headers: { cookie } });
  const begun = [];
  for (let i = 0; i < 5; i++) {
    const init = await get('/api/auth/login');
    assert.equal(init.status, 303);
    begun.push([new URL(init.headers.get('location')).searchParams.get('state'), init.headers.get('set-cookie').split(';')[0]]);
  }
  const ends = [];
  for (const [state, cookie] of begun)
    ends.push((await get('/api/auth/callback?code=example&state=' + state, cookie)).headers.get('location'));
  assert.deepEqual(ends, ['/admin?error=state', '/admin?error=state', '/admin', '/admin', '/admin']);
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
    api = server({ owner, file, stats, request, planSite: () => ({ release: { released: false }, built: null }) });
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
    { pinText: '<b>x</b>' },
    { pinTone: '#ff0000' },
    { planned: { show: 'own', version: '1.0.2', points: [] } },
    { planned: { show: 'none', version: '', points: [], html: '' } },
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
  const planned = { show: 'own', version: '1.1.0', points: [{ start: 'Changes', text: 'Windows startup' }] };
  const publish = { jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'save_plans', arguments: { revision: 5, planned } } };
  const publishPlans = (headers = {}) => post(publish, headers, '/admin/mcp');
  assert.equal((await publishPlans({ cookie: '' })).status, 401);
  assert.equal((await publishPlans({ origin: 'https://example.org' })).status, 403);
  assert.equal((await publishPlans({ 'x-cinder-csrf': '' })).status, 403);
  assert.equal((await (await publishPlans()).json()).result.isError, false);
  assert.equal((await (await publishPlans()).json()).result.isError, true);
  assert.deepEqual((await (await get('/api/site')).json()).settings.planned, planned);
  assert.equal((await post({ revision: 6, restore: 5 })).status, 200);
  assert.deepEqual((await (await get('/api/site')).json()).settings.planned, defaults.planned);
  assert.equal((await post({}, {}, '/api/auth/logout')).status, 200);
  assert.equal((await get('/api/admin', cookie)).status, 401);
  assert.equal((await publishPlans()).status, 401);
  await new Promise((resolve) => api.close(resolve));
  await start();
  assert.equal((await (await get('/api/site')).json()).revision, 7);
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

// Settings from before the pin.
const old = Object.fromEntries(Object.entries(defaults).filter(([key]) => !key.startsWith('pin')));
const before = { released: false, version: '1.0.0' };
const after = { released: true, version: '1.0.0' };

test('the pin follows the release until the owner writes a text', () => {
  assert.deepEqual(pinFor(defaults, before), { ...automaticPin(before), tone: 'accent' });
  assert.equal(automaticPin(before).text, 'No public download yet.');
  assert.deepEqual(pinFor(defaults, after), { word: 'NEW RELEASE', text: 'Cinder v1.0.0', tone: 'accent' });
  const own = { ...defaults, pinOwn: true, pinWord: 'Beta', pinText: 'Ask on Discord.', pinTone: 'info' };
  const shown = { word: 'Beta', text: 'Ask on Discord.', tone: 'info' };
  assert.deepEqual(pinFor(own, before), shown);
  // Every release replaces it until the owner keeps it.
  assert.deepEqual(pinFor(own, after), { ...automaticPin(after), tone: 'info' });
  assert.equal(pinFor({ ...own, pinText: ' ' }, after), null);
  const kept = { ...own, pinRelease: releaseNow(after) };
  assert.deepEqual(pinFor(kept, after), shown);
  const later = { released: true, version: '1.1.0' };
  assert.deepEqual(pinFor(kept, later), { ...automaticPin(later), tone: 'info' });
  assert.equal(pinFor({ ...own, pinText: ' ' }, before), null, 'an empty text means no pin');
  assert.equal(pinFor({ ...own, pinEnabled: false }, before), null);
  assert.equal(pinFor({ ...defaults, pinEnabled: false }, after), null);
  assert.deepEqual(pinFor(publishedSettings(old), before), { ...automaticPin(before), tone: 'accent' });
});

test('a pin text from before the release gets a hint', () => {
  const own = { ...defaults, pinOwn: true, pinText: 'Soon.', pinRelease: releaseNow(before) };
  assert.equal(pinIsOld(own, before), false);
  assert.equal(pinIsOld(own, after), true);
  const checked = { ...own, pinRelease: releaseNow(after) };
  assert.equal(pinIsOld(checked, after), false);
  assert.equal(pinIsOld(checked, { released: true, version: '1.1.0' }), true);
  assert.equal(pinIsOld(defaults, after), false, 'the automatic pin is never old');
});

test('pin settings take plain text and known colours only', () => {
  const pin = (value) => ({ ...defaults, pinOwn: true, ...value });
  const good = check(pin({ pinWord: ' Beta 👩‍💻 ', pinText: 'x'.repeat(80), pinTone: 'success', pinRelease: '1.0.0-rc.1' }));
  assert.equal(good.pinWord, 'Beta 👩‍💻');
  assert.equal(good.pinText.length, 80);
  assert.equal(check(pin({ pinText: 'Ready ❤️ & "tested"' })).pinText, 'Ready ❤️ & "tested"');
  assert.equal(check(pin({ pinWord: 'x'.repeat(30) })).pinWord.length, 30);
  for (const value of [
    { pinWord: 'x'.repeat(31) },
    { pinText: 'x'.repeat(81) },
    { pinText: 1 },
    { pinText: '<b>Out</b>' },
    { pinText: 'a\nb' },
    ...[0x202e, 0x200b, 0x3164, 0x2800, 0xad, 0xe0041].map((c) => ({ pinText: 'a' + String.fromCodePoint(c) + 'b' })),
    { pinText: String.fromCharCode(0x200d) },
    { pinTone: 'toString' },
    { pinTone: 'red' },
    { pinEnabled: 1 },
    { pinOwn: 'yes' },
    { pinRelease: 'soon' },
    { pinRelease: '1'.repeat(41) },
    { pinLink: 'https://example.org' },
  ])
    assert.throws(() => check(pin(value)), /Invalid settings/, JSON.stringify(value));
});

test('the pin is saved, published and restored, and old records and editors keep working', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'cinder-pin-'));
  const file = join(directory, 'history.json');
  writeFileSync(file, JSON.stringify([{ revision: 0, settings: { ...old, homeTitle: 'Mine' } }]));
  const owner = '100000000000000001';
  const api = server({
    owner,
    file,
    request: async (address) => Response.json(String(address).includes('token') ? { access_token: 'x' } : { id: owner }),
  });
  api.listen(0, '127.0.0.1');
  await once(api, 'listening');
  t.after(() => {
    api.close();
    rmSync(directory, { recursive: true });
  });
  const url = 'http://127.0.0.1:' + api.address().port;
  const get = (path, cookie = '') => fetch(url + path, { redirect: 'manual', headers: { cookie } });
  const start = await get('/api/auth/login');
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  const auth = await get('/api/auth/callback?code=x&state=' + state, start.headers.get('set-cookie').split(';')[0]);
  const cookie = auth.headers.getSetCookie().at(-1).split(';')[0];
  const admin = async () => (await get('/api/admin', cookie)).json();
  const site = async () => (await (await get('/api/site')).json()).settings;
  const { csrf, settings } = await admin();
  const post = async (body) => {
    const headers = { origin: 'https://cinder.inimi.dev', 'x-cinder-csrf': csrf, cookie, 'content-type': 'application/json' };
    return (await fetch(url + '/api/admin', { method: 'POST', headers, body: JSON.stringify(body) })).status;
  };
  assert.equal(settings.homeTitle, 'Mine');
  assert.ok(knowsPin(settings));
  assert.equal(settings.pinOwn, false);
  const own = { ...settings, pinOwn: true, pinWord: 'Beta', pinText: ' Ask us. ', pinTone: 'info' };
  assert.equal(await post({ revision: 0, settings: own }), 200);
  assert.deepEqual(pinFor(await site(), before), { word: 'Beta', text: 'Ask us.', tone: 'info' });
  // An editor from before the pin leaves the pin as it is.
  assert.equal(await post({ revision: 1, settings: { ...old, accent: 'mint' } }), 200);
  assert.equal((await site()).pinText, 'Ask us.');
  // What nginx puts into the pages.
  const page = async (path) => {
    const r = await get('/page/' + path);
    return r.ok ? r.text() : r.status;
  };
  const beta = '<span class="status-pin" data-notice="info"><strong>Beta</strong> Ask us.</span>';
  assert.equal(await page('pin?release='), beta);
  assert.match(await page('pin?release=1.0.0'), /NEW RELEASE<\/strong> Cinder v1\.0\.0</, 'the own text is from before it');
  assert.deepEqual(JSON.parse(await page('settings')), await (await get('/api/site')).json());
  assert.equal(await page('announcement'), ' ');
  for (const wrong of ['pin', 'pin?release=<b>', 'pin?release=latest', 'constructor', '', 'admin']) assert.equal(await page(wrong), 404, wrong);
  assert.equal(await post({ revision: 2, settings: { ...own, pinEnabled: false } }), 200);
  assert.equal((await site()).pinText, '', 'visitors do not get the text of a pin that is off');
  assert.equal((await admin()).settings.pinText, 'Ask us.');
  assert.match(await page('pin?release='), /^<span class="status-pin none"/);
  assert.doesNotMatch(await page('settings'), /Ask us/);
  const planned = plan([point('Mine', '**too**')]);
  const list = async () => page('planned?release=1.0.0');
  assert.equal(await list(), '', 'the built list');
  assert.equal(await post({ revision: 3, settings: { ...own, planned } }), 200);
  assert.match(await list(), /Planned for 1\.0\.2.*<li><strong>Mine<\/strong> <strong>too<\/strong><\/li>/);
  assert.equal(await page('planned?release=1.0.2'), ' ');
  assert.equal(await page('planned'), 404);
  assert.deepEqual((await site()).planned, planned);
  const older = { ...own }; // an editor from before the plans leaves them as they are
  delete older.planned;
  assert.equal(await post({ revision: 4, settings: older }), 200);
  assert.deepEqual((await admin()).settings.planned, planned);
  assert.equal(await post({ revision: 5, settings: { ...own, planned: { ...planned, show: 'none' } } }), 200);
  assert.deepEqual((await site()).planned, { show: 'none', version: '', points: [] }, 'visitors do not get a list that is not shown');
  assert.deepEqual((await admin()).settings.planned.points, planned.points);
  assert.equal(await list(), ' ');
  assert.equal(await post({ revision: 6, restore: 0 }), 200);
  assert.equal(await list(), '');
  assert.deepEqual(pinFor(await site(), before), { ...automaticPin(before), tone: 'accent' });
  assert.equal(await post({ revision: 7, restore: 1 }), 200);
  assert.equal((await site()).pinText, 'Ask us.');
  // The last 50 versions stay.
  for (let revision = 8; revision < 60; revision++) assert.equal(await post({ revision, settings: own }), 200);
  assert.equal((await admin()).history.length, 50);
});

test('a service from before the pin gets no pin fields', () => {
  assert.deepEqual(settingsFor(old, publishedSettings(old)), old);
  assert.deepEqual(settingsFor(defaults, defaults), defaults);
});

const point = (start, text = '') => ({ start, text });
const plan = (points, version = '1.0.2') => ({ show: 'own', version, points });

test('the planned list takes short plain texts, marks and https links only', () => {
  const saved = (planned) => check({ ...defaults, planned }).planned;
  const good = plan([point(' The campfire ', ' on **the** `settings` page, [see](https://example.org/a?b=1) ')]);
  assert.deepEqual(saved(good).points, [point('The campfire', 'on **the** `settings` page, [see](https://example.org/a?b=1)')]);
  assert.equal(saved(plan(Array(12).fill(point('a', 'b'.repeat(199))))).points.length, 12);
  for (const show of ['built', 'none']) assert.deepEqual(saved({ show, version: '', points: [] }), { show, version: '', points: [] });
  assert.equal(saved({ ...good, show: 'none' }).points.length, 1, 'the own list stays when it is not shown');
  const bad = [
    null, [], 'own', {}, { show: 'own' }, plan([]), plan('a'), plan([null]), plan(['a']), plan([{ start: 'a' }]), plan([point('a', 5)]),
    plan([{ ...point('a'), html: 'b' }]), { ...good, more: 1 }, { ...good, show: 'toString' }, { ...good, show: ['own'] },
    plan(Array(13).fill(point('a'))), plan([point('')]), plan([point(' ', 'a')]), plan([point('a', 'b'.repeat(200))]),
    plan([point('a', '<b>b</b>')]), plan([point('a\nb')]), plan([point('a' + String.fromCodePoint(0x202e))]),
    ...['', '1.0', 'v1.0.2', '1.0.2 ', '1.0.2-rc.1', '12345.0.0', 102].map((version) => plan([point('a')], version)),
    ...['http://example.org', 'javascript:alert(1)', '//example.org', '/install', 'https://', 'https://a@example.org', 'https://example.org/a b', ''].map(
      (to) => plan([point('a', `[b](${to})`)])),
  ];
  for (const planned of bad) assert.throws(() => check({ ...defaults, planned }), /Invalid settings/, JSON.stringify(planned));
  assert.match(pointProblem(point('a', '[b](/install)')), /full address/);
  assert.equal(pointProblem(point('a', 'a list [1] (and more)')), undefined);
  assert.equal(plannedIsWrong(defaults.planned), false);
});

test('the plans are the built list, the own one or none, until their version is out', () => {
  const built = { version: '1.0.2', items: itemsOf([point('Built.', 'Drop in a `.tsx` file.')]) };
  assert.deepEqual(itemsOf(pointsOf(built.items)), built.items, 'the own list starts with the same words');
  assert.deepEqual(pointsOf([[{ kind: 'bold', text: 'A', to: '' }, { kind: 'text', text: ' ', to: '' }, { kind: 'link', text: 'b', to: '/install' }]]),
    [point('A', '[b](https://cinder.inimi.dev/install)')]);
  assert.equal(plansFor(defaults.planned, after, built), built);
  assert.equal(plansFor({ ...defaults.planned, show: 'none' }, after, built), null);
  for (const [version, out] of [['0.9.9', true], ['1.0.0', true], ['1.0.1', false], ['1.0.10', false], ['2.0.0', false]]) {
    assert.equal(isOut(version, after), out, version);
    assert.equal(!plansFor(plan([point('a')], version), after, built), out);
    assert.equal(isOut(version, before), false);
  }
  assert.equal(isOut('1.0.9', { released: true, version: '1.0.10' }), true);
  // What nginx gets: nothing keeps the built list, a space takes it away.
  const at = (planned, version = '1.0.0') => part('planned', { settings: { ...defaults, planned } }, version);
  assert.equal(at(defaults.planned), '');
  assert.equal(at({ ...defaults.planned, show: 'none' }), ' ');
  assert.equal(at(plan([point('a')], '1.0.0')), ' ');
  assert.equal(at(plan([point('a')], '1.0.0'), ''), plannedHTML(plansFor(plan([point('a')], '1.0.0'), before)));
  assert.equal(at(defaults.planned, '<b>'), undefined);
  assert.match(at(plan([point('A', 'b `c`'), point('D', ', e')])), /<li><strong>A<\/strong> b <code>c<\/code><\/li><li><strong>D<\/strong>, e<\/li>/);
  assert.match(plannedInclude('', after), /-->\u0020<!--# endblock --><!--# include virtual="\/page\/planned\?release=1\.0\.0" stub="planned" -->$/);
});

test('a service from before the plans gets no planned list', () => {
  const { planned, ...older } = defaults;
  assert.deepEqual(settingsFor(older, publishedSettings(older)), older);
  assert.deepEqual(publishedSettings(older).planned, planned);
});

test('no text of the owner can become a part of the page', () => {
  const nasty = `</script><!--# include virtual="/api/admin" --><img src=x onerror=alert(1)> & "'\u2028\u2029`;
  const json = dataJSON({ nasty });
  assert.deepEqual(JSON.parse(json), { nasty });
  assert.doesNotMatch(json, /[<>&\u2028\u2029]/);
  const pin = pinHTML({ word: nasty, text: nasty, tone: nasty });
  assert.deepEqual(pin.match(/<[^>]*>/g).length, 4, pin);
  const site = { ...defaults, announcement: nasty, announcementTitle: nasty, announcementType: 'critical' };
  const html = announcementHTML(site);
  const plans = plannedHTML({ version: nasty, items: [['text', 'bold', 'code', 'link'].map((kind) => ({ kind, text: nasty, to: nasty }))] });
  assert.equal(plans.match(/<[^>]*>/g).length, 16, plans);
  for (const text of [pin, html, plans]) assert.doesNotMatch(text, /<!--|<img|<\/script|" -->/);
  assert.match(html, /role="alert"/);
  assert.match(announcementHTML(site, true), /role="group"/);
  assert.equal(announcementHTML({ ...site, announcementEnabled: false }), '');
  assert.equal(announcementHTML(defaults), '');
  assert.equal(
    include('pin', 'x', '?release=1.0.0'),
    '<!--# block name="pin" -->x<!--# endblock --><!--# include virtual="/page/pin?release=1.0.0" stub="pin" -->',
  );
});

test('the script in the page needs nothing from outside', async () => {
  const { paint } = await import('../components/paint.mjs');
  const root = { dataset: {}, classList: { toggle: (name, on) => (root[name] = on) } };
  const styles = [];
  const document = {
    documentElement: root,
    head: { append: (style) => styles.push(style) },
    getElementById: () => styles[0],
    createElement: () => ({}),
  };
  const site = { ...defaults, accent: 'mint', showScenery: false, hiddenNav: ['builds'], hiddenPlugins: ['Wave'] };
  const run = new Function('document', 'site', `(${paint})(site)`);
  run(document, site);
  assert.deepEqual([root.dataset.accent, root['no-scenery'], root['no-play']], ['mint', true, false]);
  assert.equal(
    styles[0].textContent,
    'header nav a[href="/builds"]{display:none}.entries > li[id="Wave"]{display:none}',
  );
  run(document, defaults);
  assert.equal(styles.length, 1);
  assert.equal(styles[0].textContent, '');
});
