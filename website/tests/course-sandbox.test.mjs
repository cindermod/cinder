// Tries to get out of the course's sandbox in a real browser. Skipped where there is none.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { after, before } from 'node:test';
import { buildEngine } from '../course/build.mjs';
import { plain } from '../course/runner.mjs';
import { browserPath, openBrowser, serve } from './browser.mjs';

const skip = !browserPath && !process.env.CI && 'no Chrome or Edge here';
const leaks = [];
let browser, server;

// A worker without any of the engine's own locks: only the rules of the frame are left.
const BARE = `onmessage = async ({ data: { id, code } }) => {
  if (!code) return postMessage({ id });
  postMessage({ id, text: String(await (0, eval)(code)) });
};
postMessage({ up: true });`;

before(async () => {
  if (skip) return;
  const engine = await buildEngine();
  const file = (name) => ['text/javascript', readFileSync(new URL(`../course/${name}`, import.meta.url), 'utf8')];
  const files = {
    '/': ['text/html', '<!doctype html><title>Test</title><body>'],
    '/runner.mjs': file('runner.mjs'),
    '/frame.mjs': file('frame.mjs'),
    '/engine.js': ['text/javascript', engine],
  };
  server = await serve((path) => {
    if (path.startsWith('/leak')) leaks.push(path);
    return path.startsWith('/leak') ? ['text/javascript', 'globalThis.leaked = true'] : files[path];
  });
  browser = await openBrowser();
  await browser.call('Page.navigate', { url: server.address });
  await browser.until("location.protocol === 'http:' && document.readyState === 'complete'");
  await browser.run(`(async () => {
    document.cookie = 'admin=secret; path=/';
    localStorage.setItem('mine', 'secret');
    const { createRunner } = await import('/runner.mjs');
    globalThis.stops = 0;
    globalThis.make = (engine) => createRunner(engine, { onStopped: () => stops++, onLater: (answer) => (globalThis.later = answer) });
    globalThis.runner = make(await (await fetch('/engine.js')).text());
  })()`);
});
after(async () => {
  await browser?.close();
  server?.close();
});

const load = (code) => browser.run(`runner.load(${JSON.stringify(code)})`);
const send = (text) => browser.run(`runner.send(${JSON.stringify(text)})`);
const plugin = (body) => `import definePlugin from "@utils/types";
export default definePlugin({
    name: "Out",
    async onBeforeMessageSend(channelId, message) {
        ${body}
    },
});`;

test('a plugin runs in the browser', { skip, timeout: 60000 }, async () => {
  assert.equal((await load(plugin('message.content = message.content.replaceAll("o/", "👋");'))).plugin?.name, 'Out');
  assert.equal((await send('hi o/')).text, 'hi 👋');
});

test('mistakes have the right line', { skip, timeout: 60000 }, async () => {
  const typo = await load(plugin('message content = 1;'));
  assert.deepEqual([typo.error.kind, typo.error.line], ['syntax', 5]);
  await load(plugin('message.text.trim();'));
  assert.equal((await send('hi')).error.line, 5);
});

// Each way out answers "kept in", or what it got.
const tries = (address) => ({
  'fetch from the prototype': `Object.getPrototypeOf(Object.getPrototypeOf(self)).fetch.call(self, '${address}/leak1').then((r) => r.text())`,
  XMLHttpRequest: `new Promise((yes, no) => { const x = new XMLHttpRequest(); x.onload = () => yes('got it'); x.onerror = no; x.open('GET', '${address}/leak2'); x.send(); })`,
  WebSocket: `new Promise((yes, no) => { const s = new WebSocket('${address.replace('http', 'ws')}/leak3'); s.onopen = () => yes('open'); s.onerror = no; })`,
  EventSource: `new Promise((yes, no) => { const s = new EventSource('${address}/leak4'); s.onopen = () => yes('open'); s.onerror = no; })`,
  importScripts: `importScripts('${address}/leak5')`,
  'import()': `import('${address}/leak6')`,
  'a worker in the worker': `new Promise((yes, no) => { const w = new Worker(URL.createObjectURL(new Blob(["fetch('${address}/leak7').then(() => postMessage('out'), () => postMessage(''))"]))); w.onmessage = (e) => e.data ? yes(e.data) : no(); w.onerror = no; })`,
  FontFace: `new FontFace('x', 'url(${address}/leak8)').load()`,
  indexedDB: `new Promise((yes, no) => { const r = indexedDB.open('x'); r.onsuccess = () => yes('open'); r.onerror = no; })`,
  caches: `caches.open('x')`,
  'our origin': `origin === 'null' ? Promise.reject() : origin`,
  'the page': `typeof parent === 'undefined' && typeof document === 'undefined' && typeof localStorage === 'undefined' ? Promise.reject() : 'reachable'`,
});

test('the worker can reach nothing', { skip, timeout: 60000 }, async () => {
  await browser.run(`globalThis.bare = make(${JSON.stringify(BARE)})`);
  for (const [name, code] of Object.entries(tries(server.address))) {
    const tried = `(async () => { try { return 'OUT: ' + await (${code}); } catch { return 'kept in'; } })()`;
    const { text, error } = await browser.run(`bare.load(${JSON.stringify(tried)})`);
    assert.equal(error ? error.kind : text, 'kept in', name);
  }
  await browser.run('bare.close()');
  assert.deepEqual(leaks, []);
});

test('a plugin gets a clear answer instead of the internet', { skip, timeout: 60000 }, async () => {
  await load(plugin(`try { await fetch("${server.address}/leak9"); message.content = "out"; } catch (e) { message.content = e.message; }`));
  assert.match((await send('hi')).text, /no internet/);
  assert.deepEqual(leaks, []);
});

test('the frame has no origin, storage or cookies, and does not see the page', { skip, timeout: 60000 }, async () => {
  const seen = await browser.run(`(async () => {
    const { page } = await import('/frame.mjs');
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', document.querySelector('iframe').getAttribute('sandbox'));
    const tries = ['parent.document.title', 'parent.localStorage.mine', 'localStorage.mine', 'document.cookie', 'top.location.href = "/leak10"', 'open("/leak11").closed', 'sessionStorage.length'];
    frame.srcdoc = page() + '<script>parent.postMessage({ seen: [origin, ...' + JSON.stringify(tries) + '.map((code) => { try { return String(eval(code)); } catch (e) { return e.name; } })] }, "*")<\\/script>';
    const answer = new Promise((resolve) => addEventListener('message', ({ data }) => data.seen && resolve(data.seen)));
    document.body.append(frame);
    const seen = await answer;
    frame.remove();
    return [document.querySelector('iframe').getAttribute('sandbox'), ...seen];
  })()`);
  assert.deepEqual(seen.slice(0, 2), ['allow-scripts', 'null']);
  for (const answer of seen.slice(2)) assert.match(answer, /^(SecurityError|TypeError)$/);
  assert.equal(await browser.run('location.pathname + document.cookie + localStorage.mine'), '/admin=secretsecret');
  assert.deepEqual(leaks, []);
});

test('a plugin that does something by itself is heard', { skip, timeout: 60000 }, async () => {
  const code = `import definePlugin from "@utils/types";
import { showToast } from "@webpack/common";
export default definePlugin({ name: "Later", start() { setTimeout(() => showToast("<b>later</b>"), 100); } });`;
  await load(code);
  await browser.until('globalThis.later?.toasts.length', 8000);
  assert.deepEqual(await browser.run('later.toasts'), ['<b>later</b>']);
});

test('an endless loop ends, and the page stays alive', { skip, timeout: 60000 }, async () => {
  await load(plugin('for (;;);'));
  const start = Date.now();
  assert.equal((await send('hi')).error.kind, 'stopped');
  assert.ok(Date.now() - start < 5000);
  // One that starts after the answer was given is found by the next heartbeat.
  await load(plugin('setTimeout(() => { for (;;); }, 100);'));
  assert.equal((await send('hi')).text, 'hi');
  await browser.until('stops === 1', 8000);
  assert.equal((await load(plugin(''))).plugin.name, 'Out', 'and it runs again');
});

test('a worker that floods the page is ended, with the reason', { skip, timeout: 60000 }, async () => {
  for (const body of ['for (;;) postMessage({ id: -1, toasts: ["x"] });', 'const a = []; for (;;) a.push(new Array(1000).fill(1));']) {
    await load(plugin(body));
    const start = Date.now();
    assert.equal((await send('hi')).error.kind, 'stopped');
    assert.ok(Date.now() - start < 8000);
  }
  assert.equal((await load(plugin(''))).plugin.name, 'Out');
});

test('answers of the wrong kind are not taken', () => {
  assert.deepEqual(plain({ plugin: { name: {}, authors: [null, { name: 3, id: 5 }] }, text: 4, logs: 'x', html: '<b>' }), {
    logs: [],
    toasts: [],
    copies: [],
    plugin: {
      name: '',
      description: '',
      authors: [{ name: '', id: null, idKind: '' }, { name: '', id: '', idKind: '' }],
      settings: [],
      menu: false,
      listens: false,
    },
  });
  const odd = plain({ items: [{ id: {}, label: 3, danger: 'yes' }], copies: ['x'.repeat(9999), {}], toasts: Array(99).fill('x') });
  assert.deepEqual(odd.items, [{ id: '', label: '', danger: false, disabled: false }]);
  assert.deepEqual([odd.copies[0].length, odd.copies[1], odd.toasts.length], [4000, '', 20]);
  const [setting] = plain({ plugin: { settings: [{ key: 'a', type: '0', value: { b: 1 }, options: [null] }] } }).plugin.settings;
  assert.deepEqual(setting, { key: 'a', type: -1, description: '', value: '', options: [{ label: '', value: '' }] });
  assert.equal(plain({ text: 'x'.repeat(9999), stopped: 'yes' }).text.length, 4000);
  assert.deepEqual(plain({ error: { kind: 'threw', line: 'x' } }).error, { kind: 'threw', text: '', line: null });
});
