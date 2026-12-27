// The preview of /docs-themes in a real browser: what somebody types shows in the picture, and only as a colour.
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
      contents: `import { createRoot } from 'react-dom/client'; import ThemeLab from './components/ThemeLab.jsx';
        createRoot(document.getElementById('theme-lab')).render(<ThemeLab />);`,
      resolveDir: here('..'),
      loader: 'jsx',
    },
    bundle: true, write: false, outdir: 'out', format: 'esm', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'error',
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
  server = await serve((path) => (asked.push(path), files[path]));
  browser = await openBrowser('--hide-scrollbars');
});
after(async () => {
  await browser?.close();
  server?.close();
});
beforeEach(async () => {
  if (skip) return;
  await browser.call('Page.navigate', { url: server.address + '/' });
  await browser.until(`!!document.querySelector('#lab-field') && !!document.querySelector('.pd-log')`);
});

const look = (selector, what = 'backgroundColor') => browser.run(`getComputedStyle(document.querySelector('.pd ${selector}')).${what}`);
const press = (words) => browser.run(`[...document.querySelectorAll('#theme-lab button')].find((one) => one.innerText.trim().startsWith(${JSON.stringify(words)})).click()`);
const field = () => browser.run(`document.querySelector('#lab-field').value`);
const notes = () => browser.run(`document.querySelector('#lab-notes').innerText`);
async function type(text) {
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
  for (const [part, name] of [['.pd-mention', 'mention-foreground'], ['.lab-button', 'background-brand'], ['.pd-servers hr', 'app-frame-background']]) {
    await browser.run(`document.querySelector('.pd ${part}').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
    await browser.until(`document.querySelector('.lab-picked code')?.innerText === '${name}'`);
  }
  // Every part names something that the table on the page has.
  const known = data.groups.flatMap(({ names }) => names.map(({ name }) => name));
  const parts = await browser.run(`[...document.querySelectorAll('.pd [data-token]')].map((one) => one.dataset.token)`);
  assert.ok(parts.length > 15);
  assert.deepEqual(parts.filter((name) => !known.includes(name)), []);
});

test('it fits on a phone', { skip }, async () => {
  await browser.call('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
  await browser.until(`innerWidth === 390`);
  assert.ok((await browser.run('document.documentElement.scrollWidth')) <= 390);
  assert.ok(await browser.run(`document.querySelector('.pd-side').getBoundingClientRect().width > 80`));
  assert.ok(await browser.run(`[...document.querySelectorAll('#theme-lab button')].every((one) => one.getBoundingClientRect().height >= 44)`));
});
