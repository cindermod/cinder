// The preview of /docs-themes and the theme builder in a real browser: what somebody types shows in the picture, and only as a colour.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test, { after, before, beforeEach } from 'node:test';
import { fileURLToPath } from 'node:url';
import { themeData } from '../docs/themes.mjs';
import { browserPath, openBrowser, serve } from './browser.mjs';

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
let skip = false;
if (!process.env.CI && !browserPath) skip = 'no Chrome or Edge here';
if (!process.env.CI && !existsSync(here('../node_modules/react-dom'))) skip = 'needs "npm ci" in website';
const data = themeData(readFileSync(here('../../runtime/ui/themes.cpp'), 'utf8'), here('../docs/themes'));

let browser, server;
const asked = [];
before(async () => {
  if (skip) return;
  const esbuild = createRequire(here('../../runtime/tools/package.json'))('esbuild');
  const made = await esbuild.build({
    stdin: {
      contents: `import { createRoot } from 'react-dom/client'; import ThemeLab from './components/ThemeLab.jsx'; import ThemeBuilder from './components/ThemeBuilder.jsx';
        createRoot(document.getElementById('theme-lab')).render(location.pathname === '/' ? <ThemeLab /> : <ThemeBuilder />);`,
      resolveDir: here('..'),
      loader: 'jsx',
    },
    bundle: true, write: false, outdir: 'out', format: 'esm', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"', 'process.env': '{}' }, logLevel: 'error',
    plugins: [{
      name: 'made-by-the-build',
      setup(build) {
        build.onResolve({ filter: /generated\/themes\.json$/ }, ({ path }) => ({ path, namespace: 'made' }));
        build.onLoad({ filter: /.*/, namespace: 'made' }, () => ({ contents: JSON.stringify(data), loader: 'json' }));
      },
    }],
  });
  const file = (end) => made.outputFiles.find(({ path }) => path.endsWith(end)).text;
  const files = {
    '/': ['text/html', '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/night.css"><link rel="stylesheet" href="/page.css"><main class="rail"><div id="theme-lab"></div></main><script type="module" src="/page.js"></script>'],
    '/page.js': ['text/javascript', file('.js')],
    '/page.css': ['text/css', file('.css')],
    '/night.css': ['text/css', readFileSync(here('../static/night.css'), 'utf8')],
  };
  files['/theme-builder'] = files['/'];
  files['/nothing'] = ['text/html', '<!doctype html>'];
  server = await serve((path) => (asked.push(path), files[path]));
  browser = await openBrowser('--hide-scrollbars');
  await browser.call('Emulation.setFocusEmulationEnabled', { enabled: true });
  await browser.call('Page.enable');
  // A changed theme makes the browser ask before it leaves, and nobody is here to answer. This comes before the page's own listener.
  await browser.call('Page.addScriptToEvaluateOnNewDocument', { source: `addEventListener('beforeunload', (event) => event.isTrusted && event.stopImmediatePropagation())` });
  await browser.call('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
});
after(async () => {
  await browser?.close();
  server?.close();
});
const go = (path) => browser.call('Page.navigate', { url: server.address + path });
beforeEach(async () => {
  if (skip) return;
  // Every test starts with an empty tab.
  await go('/nothing');
  await browser.until(`location.pathname === '/nothing'`);
  await browser.run('sessionStorage.clear()');
  await go('/');
  await browser.until(`!!document.querySelector('#lab-field') && !!document.querySelector('.pd-log')`);
});

const look = (selector, what = 'backgroundColor') => browser.run(`getComputedStyle(document.querySelector('.pd ${selector}')).${what}`);
const press = (words) => browser.run(`[...document.querySelectorAll('#theme-lab button')].find((one) => one.innerText.trim().startsWith(${JSON.stringify(words)})).click()`);
const field = () => browser.run(`document.querySelector('#lab-field').value`);
const notes = () => browser.run(`document.querySelector('#lab-notes').innerText`);
// The builder shows either the colours or the text.
const tab = (words) => browser.run(`[...document.querySelectorAll('.lab-tabs button')].find((one) => one.innerText === '${words}')?.click()`);
async function type(text) {
  await tab('Text');
  await browser.until(`document.querySelector('#lab-field').checkVisibility()`);
  await browser.run(`document.querySelector('#lab-field').focus(); document.querySelector('#lab-field').select()`);
  await browser.call('Input.insertText', { text });
}
const theme = (colours) => JSON.stringify({ name: 'Mine', colors: colours }, null, 2);

test('what is typed shows in the picture', { skip }, async () => {
  await type(theme({ 'chat-background': '#102030', 'text-default': 'rgb(200, 210, 220)', brand: '#008000' }));
  await browser.until(`getComputedStyle(document.querySelector('.pd .pd-main')).backgroundColor === 'rgb(16, 32, 48)'`);
  assert.equal(await look('.pd-text', 'color'), 'rgb(200, 210, 220)');
  assert.equal(await look('.lab-button'), 'rgb(0, 128, 0)');
  assert.match(await notes(), /Cinder can read this. It sets 3 colours/);
});

test('a mistake is named, and the last good picture stays', { skip }, async () => {
  await type(theme({ 'chat-background': '#102030' }));
  await browser.until(`getComputedStyle(document.querySelector('.pd .pd-main')).backgroundColor === 'rgb(16, 32, 48)'`);
  await type('{\n  "colors": {\n    "chat-background": "#ff0000",\n  }\n}');
  await browser.until(`document.querySelector('#lab-notes').innerText.includes('Line 3')`);
  assert.match(await notes(), /Remove this comma[^]*the last version that worked/);
  assert.equal(await look('.pd-main'), 'rgb(16, 32, 48)');
  await type(theme({ 'chat-background': 'red', 'no-such-name': '#fff' }));
  await browser.until(`document.querySelector('#lab-notes').innerText.includes('a colour Cinder can read')`);
  assert.match(await notes(), /doesn’t know no-such-name/);
});

test('only colours get out of the text', { skip }, async () => {
  const bad = '#fff; background: url(/caught)';
  await type(theme({ name: '<img src=/caught onerror=alert(1)>', 'chat-background': bad, 'text-default': 'url(/caught)', 'text-link': 'rgb(1, 2, 3); url(/caught' }));
  await browser.until(`document.querySelector('#lab-notes').innerText.includes('a colour Cinder can read')`);
  assert.equal(await look('.pd-link', 'color'), 'rgb(1, 2, 3)');
  assert.equal(await browser.run(`document.querySelectorAll('#theme-lab img').length`), 0);
  assert.ok(!/caught/.test(await browser.run(`document.querySelector('.pd').getAttribute('style')`)));
  assert.ok(!asked.some((path) => path.includes('caught')));
});

test('an example never replaces a changed text without a question', { skip }, async () => {
  await press('Paper Garden');
  await browser.until(`document.querySelector('#lab-field').value.includes('Paper Garden')`);
  assert.equal(await browser.run(`document.querySelector('.lab-under [aria-pressed=true]').innerText`), 'Light');
  const mine = theme({ brand: '#123456' });
  await type(mine);
  await press('Ember Line');
  await browser.until(`!!document.querySelector('.lab-ask')`);
  assert.equal(await field(), mine);
  await press('Keep mine');
  await browser.until(`!document.querySelector('.lab-ask')`);
  assert.equal(await field(), mine);
  await press('Ember Line');
  await browser.until(`!!document.querySelector('.lab-ask')`);
  await press('Replace it');
  await browser.until(`document.querySelector('#lab-field').value.includes('Ember Line')`);
  await press('Bring the earlier text back');
  await browser.until(`document.querySelector('#lab-field').value.includes('123456')`);
  assert.equal(await field(), mine);
});

test('.json becomes .css and comes back', { skip }, async () => {
  const mine = theme({ 'chat-background': '#102030' });
  await type(mine);
  await browser.until(`document.querySelector('#lab-notes').innerText.includes('sets 1 colour.')`);
  await press('.css');
  await browser.until(`document.querySelector('#lab-field').value.includes('--chat-background: #102030;')`);
  assert.equal(await look('.pd-main'), 'rgb(16, 32, 48)');
  await press('.json');
  await browser.until(`document.querySelector('#lab-field').value.startsWith('{')`);
  assert.equal(await field(), mine);
});

test('a colour field and the text belong together', { skip }, async () => {
  const pick = (label, colour) => browser.run(`{
    const one = [...document.querySelectorAll('.lab-fields label')].find((one) => one.innerText.trim() === '${label}').querySelector('input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(one, '${colour}');
    one.dispatchEvent(new Event('input', { bubbles: true }));
  }`);
  const shown = (label) => browser.run(`[...document.querySelectorAll('.lab-fields label')].find((one) => one.innerText.trim() === '${label}').querySelector('input').value`);
  await type(theme({ 'chat-background': '#102030' }));
  await browser.until(`document.querySelector('#lab-notes').innerText.includes('sets 1 colour.')`);
  assert.equal(await shown('Chat'), '#102030');
  await pick('Chat', '#405060');
  await browser.until(`getComputedStyle(document.querySelector('.pd .pd-main')).backgroundColor === 'rgb(64, 80, 96)'`);
  assert.equal(await field(), theme({ 'chat-background': '#405060' }));
  await pick('Links', '#abcdef');
  await browser.until(`document.querySelector('#lab-field').value.includes('"text-link": "#abcdef"')`);
  assert.equal(await look('.pd-link', 'color'), 'rgb(171, 205, 239)');
});

test('a click on the picture says which name it is', { skip }, async () => {
  for (const [part, name] of [['.pd-mention', 'mention-foreground'], ['.lab-button', 'brand'], ['.pd-servers hr', 'border-normal'], ['.pd-servers', 'app-frame-background']]) {
    await browser.run(`document.querySelector('.pd ${part}').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
    await browser.until(`document.querySelector('.lab-picked code')?.innerText === '${name}'`);
  }
  // Every part names something that the table on the page has.
  const known = data.groups.flatMap(({ names }) => names.map(({ name }) => name));
  const parts = await browser.run(`[...document.querySelectorAll('.pd [data-uses]')].flatMap((one) => one.dataset.uses.split(' '))`);
  assert.ok(parts.length > 15);
  assert.deepEqual(parts.filter((name) => !known.includes(name)), []);
});

// What a part looks like by itself: its background, its lines, and its colour if there are words or an icon right in it.
const LOOKS = `[...document.querySelectorAll('.pd *')].filter((one) => !one.closest('svg, .pd-face') && !one.matches('.pd-here')).map((one) => {
  const { backgroundColor, borderTopWidth, borderBottomWidth, borderTopColor, borderBottomColor, color } = getComputedStyle(one);
  const own = [...one.childNodes].some((node) => (node.nodeType === 3 && node.data.trim()) || node.nodeName === 'svg');
  return [backgroundColor, parseFloat(borderTopWidth) && borderTopColor, parseFloat(borderBottomWidth) && borderBottomColor, own && color].join();
})`;
const MARKS = `[...document.querySelectorAll('.pd *')].filter((one) => !one.closest('svg, .pd-face') && !one.matches('.pd-here')).map((one) => one.dataset.blink ?? '')`;

test('exactly the parts that a colour changes blink', { skip }, async () => {
  await browser.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  const names = [...new Set(await browser.run(`[...document.querySelectorAll('.pd [data-uses]')].flatMap((one) => one.dataset.uses.split(' '))`))];
  assert.ok(names.length >= 20);
  await go('/theme-builder');
  await browser.until(`document.querySelectorAll('.lab-colour').length > 40`);
  for (const name of [...names, 'brand']) {
    await type(theme({ 'no-such-name': '#111' }));
    await tab('Colours');
    await browser.until(`document.querySelector('.lab-colour').checkVisibility()`);
    await browser.run(`document.querySelector('[data-name="${name}"] input').focus()`);
    await browser.until(`document.querySelector('.lab-picked code')?.innerText === '${name}' && !!document.querySelector('.pd [data-blink]')`);
    const [before, marks] = [await browser.run(LOOKS), await browser.run(MARKS)];
    await type(theme({ 'no-such-name': '#111', [name]: '#0a8f53' }));
    await browser.until(`getComputedStyle(document.querySelector('.pd')).getPropertyValue('--${name}').startsWith('#0a8f53')`);
    const after = await browser.run(LOOKS);
    // The frame's own colour is on the box around everything, so its parts are only see-through there.
    if (name !== 'app-frame-background') assert.deepEqual(after.map((one, i) => one !== before[i]), marks.map(Boolean), name);
    assert.match(await browser.run(`document.querySelector('.lab-picked b').innerText`), new RegExp(`^${marks.filter(Boolean).length} places? in`), name);
  }
  await browser.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
});

test('it blinks three times at most, slowly, and stands still for people who want that', { skip }, async () => {
  const moves = () => browser.run(`document.querySelector('.pd').getAnimations({ subtree: true }).map((one) => { const { duration, iterations } = one.effect.getTiming(); return [duration, iterations]; })`);
  await browser.run(`document.querySelector('[data-name=brand] input').focus()`);
  await browser.until(`document.querySelectorAll('.pd [data-blink]').length > 2`);
  const all = await moves();
  assert.ok(all.length > 2);
  for (const [duration, times] of all) assert.ok(times <= 3 && duration >= 1000 / 3, `${times} times ${duration} ms`);
  await browser.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  assert.deepEqual(await moves(), []);
  assert.equal(await browser.run(`getComputedStyle(document.querySelector('.pd .lab-button')).outlineStyle`), 'solid');
  await browser.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
});

test('one field is the chosen one, also with the mouse on another', { skip }, async () => {
  const mouse = async (label) => {
    const [x, y] = await browser.run(`{ const one = document.querySelector('[data-name="${label}"]'); one.scrollIntoView({ block: 'center', behavior: 'instant' }); const box = one.getBoundingClientRect(); [box.right - 12, box.top + box.height / 2]; }`);
    await browser.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  };
  const frames = () => browser.run(`{ const frame = (one) => getComputedStyle(one).borderTopColor; const peach = frame(document.querySelector('[data-picked=true]')); [...document.querySelectorAll('.lab-colour')].filter((one) => frame(one) === peach).map((one) => one.dataset.name); }`);
  await browser.run(`document.querySelector('[data-name=app-frame-background] input').focus()`);
  await browser.until(`!!document.querySelector('[data-picked=true]')`);
  await mouse('chat-background');
  assert.deepEqual(await frames(), ['app-frame-background']);
  await browser.until(`document.querySelector('[data-picked=true]').dataset.name === 'chat-background'`); // after a moment
  assert.deepEqual(await frames(), ['chat-background']);
});

const build = async () => {
  await go('/theme-builder');
  await browser.until(`location.pathname === '/theme-builder' && document.querySelectorAll('.lab-colour').length > 40`);
};

test('the builder has a field for every name, and finds them', { skip }, async () => {
  assert.deepEqual(await browser.run(`[...document.querySelectorAll('.lab-colour')].map((one) => one.dataset.name)`), data.groups.flatMap(({ names }) => names.filter(({ main }) => main).map(({ name }) => name)));
  await build();
  const shown = () => browser.run(`[...document.querySelectorAll('.lab-colour')].map((one) => one.dataset.name)`);
  assert.deepEqual(await shown(), data.groups.flatMap(({ names }) => names.map(({ name }) => name)));
  await browser.run(`document.querySelector('input[type=search]').focus()`);
  await browser.call('Input.insertText', { text: 'text-normal' }); // an older name
  await browser.until(`document.querySelectorAll('.lab-colour').length === 1`);
  assert.deepEqual(await shown(), ['text-default']);
  // A click on the picture brings its field back.
  await browser.run(`document.querySelector('.pd .lab-box').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
  await browser.until(`document.querySelectorAll('.lab-colour').length > 40`);
  assert.equal(await browser.run(`document.querySelector('[data-picked=true]').dataset.name`), 'channeltextarea-background');
  await browser.run(`document.querySelector('[data-name=scrollbar-thin-thumb] input').focus()`);
  await browser.until(`document.querySelector('.lab-picked').innerText.includes('Not visible in this preview')`);
});

test('a theme goes along to the builder, and undo brings everything back', { skip }, async () => {
  const mine = theme({ 'chat-background': '#102030' });
  await type(mine);
  await browser.until(`sessionStorage.getItem('cinder-theme')?.includes('102030')`);
  assert.equal(await browser.run(`document.querySelector('.lab-more a').getAttribute('href')`), '/theme-builder');
  await browser.run(`document.querySelector('.lab-more a').click()`);
  await browser.until(`location.pathname === '/theme-builder' && document.querySelectorAll('.lab-colour').length > 40`);
  assert.equal(await field(), mine);
  assert.equal(await browser.run('location.href'), server.address + '/theme-builder');
  const add = async (words) => {
    await browser.run(`{ const one = document.querySelector('.lab-add input'); one.focus(); one.select(); }`);
    await browser.call('Input.insertText', { text: words });
    await browser.run(`document.querySelector('.lab-add button').click()`);
  };
  await add('some thing');
  await browser.until(`document.querySelector('#lab-add-help').innerText.includes('letters, numbers and hyphens')`);
  assert.equal(await field(), mine);
  await add('--some-new-name');
  await browser.until(`document.querySelector('#lab-field').value.includes('"some-new-name": "#ffb078"')`);
  assert.match(await browser.run(`document.querySelector('.lab-said').innerText`), /preview can’t show it/);
  await press('Undo');
  await browser.until(`!document.querySelector('#lab-field').value.includes('some-new-name')`);
  assert.equal(await field(), mine);
  await press('Redo');
  await browser.until(`document.querySelector('#lab-field').value.includes('some-new-name')`);
  await press('Plum Evening');
  await browser.until(`!!document.querySelector('.lab-ask')`);
  assert.match(await field(), /some-new-name/);
});

test('a file opens in the builder, but not over a changed text', { skip }, async () => {
  await build();
  const give = (name, text) => browser.run(`{
    const all = new DataTransfer();
    all.items.add(new File([${JSON.stringify(text)}], ${JSON.stringify(name)}));
    const one = document.querySelector('input[type=file]');
    one.files = all.files;
    one.dispatchEvent(new Event('change', { bubbles: true }));
  }`);
  await give('mine.css', ':root {\r\n  --chat-background: #203040;\r\n}\r\n');
  await browser.until(`document.querySelector('#lab-field').value.includes('203040')`);
  assert.equal(await look('.pd-main'), 'rgb(32, 48, 64)');
  await give('other.json', theme({ brand: '#111' }));
  await browser.until(`document.querySelector('.lab-ask')?.innerText.includes('other.json')`);
  assert.match(await field(), /203040/);
  await give('picture.png', 'x');
  await browser.until(`document.querySelector('.lab-said').innerText.includes('.json or .css')`);
});

test('the browser asks before a changed theme is lost', { skip }, async () => {
  const asks = () => browser.run(`!window.dispatchEvent(new Event('beforeunload', { cancelable: true }))`);
  assert.equal(await asks(), false);
  await type(theme({ brand: '#123456' }));
  await browser.until(`document.querySelector('#lab-notes').innerText.includes('sets 1 colour.')`);
  assert.equal(await asks(), true);
  await browser.run(`{ const link = document.querySelector('.lab-more a'); link.addEventListener('click', (event) => event.preventDefault(), { once: true }); link.click(); }`);
  assert.equal(await asks(), false); // the other page has it
});

test('it fits on a phone', { skip }, async () => {
  await browser.call('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
  await browser.until(`innerWidth === 390`);
  assert.ok((await browser.run('document.documentElement.scrollWidth')) <= 390);
  assert.ok(await browser.run(`document.querySelector('.pd-side').getBoundingClientRect().width > 80`));
  assert.ok(await browser.run(`[...document.querySelectorAll('#theme-lab button')].every((one) => one.getBoundingClientRect().height >= 44)`));
  await build();
  assert.ok((await browser.run('document.documentElement.scrollWidth')) <= 390);
  // The preview stays in view, above the fields.
  await browser.run(`document.querySelector('[data-name=mention-foreground]').scrollIntoView({ block: 'center', behavior: 'instant' })`);
  await browser.until(`Math.abs(document.querySelector('.lab-look').getBoundingClientRect().top) < 2`);
  assert.ok(await browser.run(`document.querySelector('.lab-look').getBoundingClientRect().height < innerHeight * 0.6`));
});
