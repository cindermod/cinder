// The course's practice Discord in a real browser, with real mouse and key events. The plugin behind it is a stand-in here:
// course-sandbox.test.mjs has the real one. Skipped where there is no browser.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { delimiter } from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { answers, isBig, menuGroups, readMessage, titleOf, together } from '../components/practice.mjs';
import { browserPath, openBrowser, serve } from './browser.mjs';

const skip = !browserPath && !process.env.CI && 'no Chrome or Edge here';
const HERE = fileURLToPath(new URL('..', import.meta.url));

// ---- what needs no browser
test('a message is read as Discord does', () => {
  assert.deepEqual(readMessage('plain'), ['plain']);
  assert.deepEqual(readMessage('a **b *c*** `*d*`'), [
    'a ', { kind: 'bold', inside: ['b ', { kind: 'italic', inside: ['c'] }] }, ' ', { kind: 'code', text: '*d*' },
  ]);
  assert.deepEqual(readMessage('see https://example.org/a_b_c.'), ['see ', { kind: 'link', text: 'https://example.org/a_b_c' }, '.']);
  assert.deepEqual(readMessage('```js\nlet a;\n```'), [{ kind: 'block', text: 'let a;' }]);
  assert.deepEqual(readMessage(':fire: :nothing: me@robin.example'), ['🔥 :nothing: me@robin.example']);
  assert.deepEqual(readMessage('snake_case_name 2 * 3 * 4'), ['snake_case_name 2 * 3 * 4']);
  assert.deepEqual(readMessage('<b>hi</b>'), ['<b>hi</b>']);
});
test('a long message with many signs is read quickly', () => {
  const start = performance.now();
  for (const sign of ['*', '_', '`', '**', '~~', '__', ':a', '* a', 'https://', '```'])
    readMessage(sign.repeat(2000).slice(0, 2000));
  assert.ok(performance.now() - start < 3000);
});
test('only emoji are big', () => {
  assert.ok(isBig('🔥 :tada:'));
  assert.ok(!isBig('🔥 hot') && !isBig(':nothing:') && !isBig('12') && !isBig(''));
});
test('an entry of the plugin stands where it was put, and one of Discord’s can be hidden', () => {
  const looks = (own, items, hide = []) => menuGroups(own, items, hide).map((group) => group.map(({ id, item }) => id ?? item.id));
  assert.deepEqual(looks(false, [{ id: 1 }, { id: 2, after: 'copy-id' }]), [['reply'], ['copy-text', 1, 2]]);
  assert.deepEqual(looks(true, [{ id: 1, after: 'edit' }, { id: 2, after: 'edit' }, { id: 3, after: 'forward' }]), [['edit', 1, 2, 'reply', 3], ['copy-text'], ['delete']]);
  assert.deepEqual(looks(false, [{ id: 1, after: 'report' }], ['reply']), [['copy-text'], [1]]);
});
test('small rules', () => {
  assert.equal(titleOf('showTimestamps'), 'Show Timestamps');
  assert.deepEqual([1, 2, 3, 4].map(answers), [true, false, true, false]);
  const at = (who, minute, reply) => ({ who, at: minute * 60000, reply });
  assert.ok(together(at('You', 0), at('You', 6)));
  assert.ok(!together(at('You', 0), at('You', 8)) && !together(at('You', 0), at('Robin', 1)) && !together(at('You', 0), at('You', 1, {})));
  assert.ok(!together(undefined, at('You', 0)));
});

// ---- the page: the practice Discord with a small bench that does what CourseBench does and writes down what it is asked
const PAGE = `
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import CourseDiscord from './components/CourseDiscord';
const asked = (globalThis.asked = []);
const settings = [
  { key: 'greeting', type: 0, description: 'What a wave becomes', value: 'hey', options: [] },
  { key: 'howMany', type: 1, description: 'How many', value: 2, options: [] },
  { key: 'loud', type: 3, description: 'Shout', value: false, options: [] },
  { key: 'mood', type: 4, description: 'Which mood', value: 'good', options: [{ label: 'Good', value: 'good' }, { label: 'Great', value: 'great' }] },
  { key: 'size', type: 5, description: 'How big', value: 1, options: [], markers: [1, 2, 4] },
  { key: 'other', type: 6, description: 'Something else', value: null, options: [] },
];
const plugin = { name: 'Waver <b>x</b>', description: 'Waves back', authors: [{ name: 'Ada' }], settings, menu: true };
function Bench() {
  const [chat, setChat] = useState([]);
  const [notes, setNotes] = useState([]);
  const [values, setValues] = useState({});
  const [draft, setDraft] = useState('');
  const [on, setOn] = useState(true);
  const [ready, setReady] = useState(true);
  globalThis.bench = { setReady, note: (text, look) => setNotes((old) => [...old, { kind: 'toast', text, look }].slice(-20)) };
  const log = (way) => (...args) => void asked.push([way, ...args]);
  const act = {
    draft: setDraft,
    send(typed, inServer) {
      asked.push(['send', typed, inServer]);
      const stopped = typed.includes('TODO');
      setChat((old) => [...old, { typed, text: on ? typed.replaceAll('o/', '👋') : typed, stopped, notes: [] }].slice(-20));
      setDraft(stopped ? typed : '');
    },
    receive(text, inServer) {
      asked.push(['receive', text, inServer]);
      setChat((old) => [...old, { from: 'Robin', text }].slice(-20));
    },
    async menu(...args) {
      asked.push(['menu', ...args]);
      return { items: [{ id: 7, label: 'Wave <i>back</i>', icon: 'Eye' }, { id: 8, label: 'Not now', disabled: true }], hide: [] };
    },
    click(id) {
      asked.push(['click', id]);
      globalThis.bench.note('Waved <img src=x onerror=alert(1)>');
    },
    power: (next) => (asked.push(['power', next]), setOn(next)),
    set: (key, value) => (asked.push(['set', key, value]), setValues((old) => ({ ...old, [key]: value }))),
    async edit(id, text, inServer) {
      asked.push(['edit', id, text, inServer]);
      return { text: text.replaceAll('o/', '👋'), stopped: text.includes('TODO'), notes: [] };
    },
    remove: log('remove'),
  };
  return <CourseDiscord {...{ plugin, on, values, chat, notes, draft, ready, act }} />;
}
createRoot(document.getElementById('root')).render(<main id="content"><div className="learn"><Bench /></div></main>);
`;
let browser, server;
before(async () => {
  if (skip) return;
  const esbuild = createRequire(new URL('../../runtime/tools/package.json', import.meta.url))('esbuild');
  const made = await esbuild.build({
    stdin: { contents: PAGE, resolveDir: HERE, loader: 'jsx' },
    bundle: true,
    write: false,
    outdir: 'out',
    nodePaths: process.env.NODE_PATH?.split(delimiter), // for a checkout without its own node_modules
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    logLevel: 'error',
  });
  const text = (end) => made.outputFiles.find(({ path }) => path.endsWith(end)).text;
  const files = {
    '/': ['text/html; charset=utf-8', '<!doctype html><html lang="en"><title>Test</title><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/night.css"><link rel="stylesheet" href="/page.css"><body><div id="root"></div><script src="/page.js"></script>'],
    '/page.js': ['text/javascript; charset=utf-8', text('.js')],
    '/night.css': ['text/css; charset=utf-8', readFileSync(new URL('../static/night.css', import.meta.url), 'utf8')],
    '/page.css': ['text/css; charset=utf-8', text('.css')],
  };
  server = await serve((path) => files[path]);
  browser = await openBrowser();
});
after(async () => {
  await browser?.close();
  server?.close();
});

const $ = (selector) => `document.querySelector(${JSON.stringify(selector)})`;
const see = (selector) => browser.until(`!!${$(selector)}`, 5000);
const gone = (selector) => browser.until(`!${$(selector)}`, 5000);
// It is there once it has its place and the focus.
const menuOpen = () => browser.until(`!!${$('.pd-menu [data-mine]')} && ${$('.pd-menu')}.contains(document.activeElement)`, 5000);
const textOf = (selector) => browser.run(`${$(selector)}?.innerText`);
const focused = () => browser.run('document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.innerText');
const asked = (way) => browser.run(`asked.filter(([name]) => name === '${way}').map((all) => all.slice(1))`);
const newest = '.pd-log li:last-child';
const spot = (selector) =>
  browser.run(`(() => {
    const { x, y, width, height } = ${$(selector)}.getBoundingClientRect();
    return [x + width / 2, y + height / 2];
  })()`);
async function mouse(selector, button = 'left') {
  const [x, y] = await spot(selector);
  const does = (type, more) => browser.call('Input.dispatchMouseEvent', { type, x, y, button, clickCount: 1, ...more });
  await does('mouseMoved', { button: 'none', clickCount: 0 });
  await does('mousePressed');
  await does('mouseReleased');
}
const CODES = { Enter: 13, Escape: 27, ArrowUp: 38, ArrowDown: 40, Tab: 9, End: 35 };
async function key(name, modifiers = 0) {
  const all = { key: name, code: name, windowsVirtualKeyCode: CODES[name], modifiers };
  await browser.call('Input.dispatchKeyEvent', { type: 'keyDown', ...all, ...(name === 'Enter' && { text: '\r' }) });
  await browser.call('Input.dispatchKeyEvent', { type: 'keyUp', ...all });
}
const SHIFT = 8;
const type = (text) => browser.call('Input.insertText', { text });
async function write(text) {
  await mouse('.pd-box textarea');
  await type(text);
  await key('Enter');
}
async function open(width = 1000, height = 900) {
  await browser.call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await browser.call('Page.navigate', { url: `${server.address}/?${Math.random()}` });
  await browser.until(`location.search && !!globalThis.bench && !!${$('.pd')}`);
  await browser.run(`${$('.pd')}.scrollIntoView({ block: 'center' })`);
}

test('Enter sends, Shift+Enter makes a line, and what the plugin changed is marked for a moment', { skip }, async () => {
  await open();
  await mouse('.pd-box textarea');
  await type('hi o/');
  await key('Enter', SHIFT);
  await type('two');
  await key('Enter');
  await see(`${newest}.pd-marked`);
  assert.deepEqual(await asked('send'), [['hi o/\ntwo', true]]);
  assert.equal(await textOf(`${newest} .pd-text`), 'hi 👋\ntwo');
  assert.match(await textOf(newest), /Changed by your plugin/);
  assert.match(await textOf('.pd-tools ol'), /Changed hi o\/\s*two to hi 👋\s*two/);
  await gone('.pd-message.pd-marked');
  await browser.until(`asked.some(([way]) => way === 'receive')`, 8000);
  assert.equal((await asked('receive'))[0][1], true);
});
test('the Send button sends, and a message that the plugin holds back stays in the box', { skip }, async () => {
  await open();
  assert.equal(await browser.run(`${$('.pd-box [aria-label=Send]')}.disabled`), true);
  await mouse('.pd-box textarea');
  await type('TODO');
  await mouse('.pd-box [aria-label=Send]');
  await see('.pd-box.pd-marked');
  assert.match(await textOf('.pd-box'), /Held back by your plugin/);
  assert.equal(await browser.run(`${$('.pd-box textarea')}.value`), 'TODO');
  assert.doesNotMatch(await textOf('.pd-log'), /TODO/);
});
test('messages by the same person stand together', { skip }, async () => {
  await open();
  await write('one');
  await see('[data-own]');
  await write('two');
  await see('[data-own].close');
  assert.equal(await browser.run(`document.querySelectorAll('[data-own]').length`), 2);
});
test('arrow up edits the last message, Enter keeps it and Escape does not', { skip }, async () => {
  await open();
  await write('first');
  await see('[data-own]');
  await key('ArrowUp');
  await see('.pd-edit textarea');
  await type(' and more');
  await key('Escape');
  await gone('.pd-edit');
  assert.equal(await focused(), 'Message #general');
  await key('ArrowUp');
  await see('.pd-edit textarea');
  await type('!');
  await key('Enter');
  await gone('.pd-edit');
  assert.equal(await textOf('[data-own] .pd-text'), 'first! (edited)');
  assert.deepEqual((await asked('edit')).map(([, ...rest]) => rest), [['first!', true]]);
  // The plugin sees an edit too: it can change it or hold it back.
  for (const [more, left] of [[' o/', 'first! 👋 (edited)'], [' TODO', 'first! 👋 (edited)']]) {
    await key('ArrowUp');
    await see('.pd-edit textarea');
    await type(more);
    await key('Enter');
    await gone('.pd-edit');
    await browser.until(`${$('.pd-tools ol')}.innerText.includes(${JSON.stringify(more.trim())})`, 4000);
    assert.equal(await textOf('[data-own] .pd-text'), left);
  }
});
test('a right-click opens the menu with the plugin’s entries after "Copy Text"', { skip }, async () => {
  await open();
  await mouse(`${newest} .pd-text`, 'right');
  await menuOpen();
  const labels = await browser.run(`[...document.querySelectorAll('.pd-menu > button')].map((one) => one.innerText)`);
  assert.deepEqual(labels, ['Reply', 'Copy Text', 'Wave <i>back</i>', 'Not now']);
  assert.deepEqual(await asked('menu'), [['Hey @You! Did you make something?', true, 'Robin', '900000000000000004']]);
  assert.equal(await browser.run(`${$('.pd-menu [data-mine]')}.classList.contains('pd-marked')`), true);
  await mouse('.pd-menu [data-mine]');
  await see('.pd-toasts [data-mine]');
  assert.deepEqual(await asked('click'), [[7]]);
  assert.equal(await textOf('.pd-toasts p'), 'Waved <img src=x onerror=alert(1)>');
  assert.equal(await browser.run(`document.querySelectorAll('.pd img, .pd .pd-toasts i').length`), 0);
  await gone('.pd-menu');
  await browser.run('new Promise((resolve) => setTimeout(resolve, 2000))');
  assert.equal(await browser.run(`document.querySelectorAll('.pd-toasts p').length`), 1);
  await gone('.pd-toasts p');
});
test('a menu at the bottom leaves its message and the message box free', { skip }, async () => {
  await open();
  await mouse(`${newest} .pd-text`, 'right');
  await menuOpen();
  const [menu, row] = await browser.run(`['.pd-menu', '${newest}'].map((one) => document.querySelector(one).getBoundingClientRect().toJSON())`);
  assert.ok(menu.bottom <= row.top, `${menu.bottom} is above ${row.top}`);
});
test('the menu works with the keys, and the focus goes back', { skip }, async () => {
  await open();
  await browser.run(`${$(newest)}.focus()`);
  await key('Enter');
  await menuOpen();
  await key('End');
  assert.equal(await focused(), 'Wave <i>back</i>');
  await key('ArrowUp');
  assert.equal(await focused(), 'Copy Text');
  await key('Escape');
  await gone('.pd-menu');
  assert.equal(await browser.run(`document.activeElement === ${$(newest)}`), true);
});
test('a long press opens the menu, a short touch does not', { skip }, async () => {
  await open();
  const [x, y] = await spot(`${newest} .pd-text`);
  const touch = (kind, touchPoints) => browser.call('Input.dispatchTouchEvent', { type: kind, touchPoints });
  await touch('touchStart', [{ x, y }]);
  await touch('touchEnd', []);
  await browser.run('new Promise((resolve) => setTimeout(resolve, 700))');
  assert.equal(await browser.run(`!!${$('.pd-menu')}`), false);
  await touch('touchStart', [{ x, y }]);
  await menuOpen();
  await touch('touchEnd', []);
  await browser.run('new Promise((resolve) => setTimeout(resolve, 200))');
  assert.equal(await browser.run(`!!${$('.pd-menu')}`), true);
});
test('the small bar comes with the mouse: react, reply, delete', { skip }, async () => {
  await open();
  await write('bye');
  await see('[data-own]');
  await mouse('[data-own] .pd-text');
  await browser.until(`getComputedStyle(${$('[data-own] .pd-bar')}).opacity === '1'`);
  await mouse('[data-own] .pd-bar [aria-label="React with 👍"]');
  await see('[data-own] .pd-signs button');
  await mouse('[data-own] .pd-bar [aria-label=Reply]');
  await see('.pd-replying');
  await key('Escape');
  await gone('.pd-replying');
  await mouse('[data-own] .pd-text', 'right');
  await menuOpen();
  await mouse('.pd-menu .danger');
  await see('.pd-sure');
  assert.equal(await focused(), 'Delete');
  await key('Enter');
  await gone('[data-own]');
  assert.equal((await asked('remove')).length, 1);
});
test('the settings: list, search, switch, and every kind of control', { skip }, async () => {
  await open();
  await mouse('[aria-label="User Settings"]');
  await see('.pd-settings');
  assert.equal(await textOf('[data-mine] b'), 'Waver <b>x</b>');
  await mouse('.pd-search input');
  await type('counter');
  await gone('.pd-grid [data-mine]');
  assert.equal(await browser.run(`document.querySelectorAll('.pd-grid article').length`), 1);
  await mouse('.pd-grid .pd-switch');
  await browser.run(`${$('.pd-search input')}.select()`);
  await mouse('.pd-search input');
  await browser.run(`${$('.pd-search input')}.select()`);
  await type('waver');
  await see('.pd-grid [data-mine]');
  await mouse('[data-mine] .pd-switch');
  assert.deepEqual(await asked('power'), [[false]]);
  await mouse('[data-mine] .pd-tool');
  await see('.pd-modal');
  await browser.run(`${$('#pd-set-greeting')}.select()`);
  await type('hello');
  await browser.run(`(${$('#pd-set-howMany')}.focus(), ${$('#pd-set-howMany')}.select())`);
  await type('2.');
  await type('5');
  await browser.run(`${$('#pd-set-loud')}.scrollIntoView({ block: 'nearest' })`);
  await mouse('#pd-set-loud');
  await browser.run(`${$('#pd-set-mood')}.focus()`);
  await key('ArrowDown');
  await browser.run(`${$('#pd-set-size')}.focus()`);
  await key('End');
  const last = Object.fromEntries(await asked('set'));
  assert.deepEqual(last, { greeting: 'hello', howMany: 2.5, loud: true, mood: 'great', size: 4 });
  assert.match(await textOf('.pd-modal-body'), /only appears in the real Discord/);
  await key('Escape');
  await gone('.pd-modal');
  await browser.until(`document.activeElement === ${$('[data-mine] .pd-tool')}`);
  await key('Escape');
  await gone('.pd-settings');
  await browser.until(`document.activeElement === ${$('[aria-label="User Settings"]')}`);
  await see('.pd-count');
});
test('Robin writes where the reader is, and other places have their own chat', { skip }, async () => {
  await open();
  await mouse('.pd-side .pd-entry');
  await see('.pd-locked');
  await mouse('[aria-label="Direct Messages"]');
  await see('[placeholder="Message @Robin"]');
  await browser.run(`${$('#pd-robin')}.scrollIntoView({ block: 'center' })`);
  await mouse('#pd-robin');
  await type('psst');
  await key('Enter');
  await browser.until(`${$(newest)}.innerText.includes('psst')`);
  assert.deepEqual(await asked('receive'), [['psst', false]]);
  await browser.run(`${$('.pd')}.scrollIntoView({ block: 'center' })`);
  await mouse('[aria-label="Plant Club"]');
  await see('[placeholder="Message #general"]');
  assert.doesNotMatch(await textOf('.pd-log'), /psst/);
});
test('while the plugin is busy nothing is sent', { skip }, async () => {
  await open();
  await browser.run('bench.setReady(false)');
  await write('wait');
  assert.deepEqual(await asked('send'), []);
  assert.equal(await browser.run(`${$('.pd-box textarea')}.value`), 'wait');
});
test('it fits: member list in a wide window, only the chat on a phone', { skip }, async () => {
  await open();
  const shown = (selector) => browser.run(`${$(selector)}.checkVisibility()`);
  await open(1100);
  assert.deepEqual([await shown('.pd-people'), await shown('.pd-side')], [true, true]);
  await open(390, 844);
  assert.deepEqual([await shown('.pd-people'), await shown('.pd-side'), await shown('.pd-account')], [false, false, false]);
  assert.ok((await browser.run('document.documentElement.scrollWidth')) <= 390);
  await mouse('.pd-narrow');
  assert.deepEqual([await shown('.pd-side'), await shown('.pd-account')], [true, true]);
  await key('Escape');
  await browser.until(`!${$('.pd-side')}.checkVisibility()`);
  await mouse('.pd-people-button');
  assert.equal(await shown('.pd-people'), true);
});
test('less motion: nothing moves, and the mark still shows', { skip }, async () => {
  await open();
  await browser.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  try {
    await write('o/');
    await see(`${newest}.pd-marked .pd-by`);
    assert.equal(await browser.run(`getComputedStyle(${$('.pd-marked')}).transitionProperty`), 'none');
  } finally {
    await browser.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  }
});
test('every button has a name, and the class names are not those of the page', { skip }, async () => {
  await open();
  assert.deepEqual(
    await browser.run(`[...document.querySelectorAll('.pd-all button')].filter((one) => !(one.innerText.trim() || one.ariaLabel)).map((one) => one.outerHTML)`),
    [],
  );
  assert.doesNotMatch(readFileSync(new URL('../static/night.css', import.meta.url), 'utf8'), /\.pd\b/);
});
