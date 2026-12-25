// The header in a real browser: one row at any width, and on a phone a menu that opens, closes and can be used by keyboard.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { browserPath, openBrowser, serve } from './browser.mjs';

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
let skip = false;
if (!process.env.CI && !browserPath) skip = 'no Chrome or Edge here';
if (!process.env.CI && !existsSync(here('../node_modules/react-dom'))) skip = 'needs "npm ci" in website';
const css = readFileSync(here('../static/night.css'), 'utf8');
const SWITCH = 16 * Number(css.match(/@media\(max-width:([\d.]+)em\) \{\s*@supports selector\(:popover-open\)/)[1]);
const NAMES = ['Plugins', 'Builds', 'Developers', 'Security', 'About', 'Discord'];

// The finished page has the header in its HTML already, so it is there without scripts too.
async function made() {
  const esbuild = createRequire(here('../../runtime/tools/package.json'))('esbuild');
  const bundle = (contents, more) =>
    esbuild.build({
      stdin: { contents, resolveDir: here('..'), loader: 'jsx' },
      bundle: true,
      write: false,
      jsx: 'automatic',
      define: { 'process.env.NODE_ENV': '"production"' },
      logLevel: 'error',
      plugins: [
        {
          name: 'address',
          setup(build) {
            build.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: 'address', namespace: 'made' }));
            build.onLoad({ filter: /.*/, namespace: 'made' }, () => ({ contents: "export const usePathname = () => '/library';" }));
          },
        },
      ],
      ...more,
    });
  const server = await bundle(
    "import { renderToString } from 'react-dom/server.browser'; import Navigation from './components/Navigation.tsx'; globalThis.navigation = renderToString(<Navigation />);",
  );
  // In a window of its own, as this is code for a browser.
  const client = await bundle(
    "import { hydrateRoot } from 'react-dom/client'; import Navigation from './components/Navigation.tsx'; hydrateRoot(document.getElementById('top'), <Navigation />); setTimeout(() => (window.ready = true));",
  );
  return [server.outputFiles[0].text, client.outputFiles[0].text];
}

let browser, server;
before(async () => {
  if (skip) return;
  const [render, script] = await made();
  browser = await openBrowser('--hide-scrollbars');
  const html = await browser.run(`${render}; navigation`);
  const page = (more = '') =>
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>x</title><link rel="stylesheet" href="/night.css"><div id="top">${html}</div><main style="height:3000px"><p id="beside" style="margin-top:560px">Text</p></main>${more}`;
  const files = {
    '/': ['text/html', page('<script src="/page.js"></script>')],
    '/plain': ['text/html', page()],
    '/night.css': ['text/css', css],
    '/page.js': ['text/javascript', script],
    '/static/spark.svg': ['image/svg+xml', readFileSync(here('../static/spark.svg'), 'utf8')],
  };
  server = await serve((path) => files[path] ?? (path === '/api/site' ? undefined : ['text/html', '<!doctype html><title>there</title>']));
});
after(async () => {
  await browser?.close();
  server?.close();
});

async function open(width, path = '/', height = 640) {
  await browser.call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < SWITCH });
  await browser.call('Page.navigate', { url: server.address + path });
  await browser.until(`location.href === '${server.address + path}' && document.readyState === 'complete' && !!document.querySelector('nav')${path === '/' ? ' && window.ready' : ''}`);
}
async function press(x, y) {
  for (const type of ['mousePressed', 'mouseReleased']) await browser.call('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
}
async function pressOn(selector) {
  const [x, y] = await browser.run(`(({ left, top, width, height }) => [left + width / 2, top + height / 2])(document.querySelector('${selector}').getBoundingClientRect())`);
  await press(x, y);
}
async function key(name, code, text) {
  for (const type of ['keyDown', 'keyUp']) await browser.call('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: code, text: type === 'keyDown' ? text : undefined });
}
const isOpen = () => browser.run("document.getElementById('site-menu').matches(':popover-open')");
const focus = () => browser.run('document.activeElement.innerText?.trim()');
// What a screen reader is told about the button.
async function expanded() {
  const { nodes } = await browser.call('Accessibility.getFullAXTree');
  const button = nodes.find(({ role, name }) => role?.value === 'button' && name?.value === 'Site menu');
  return button?.properties.find(({ name }) => name === 'expanded')?.value.value;
}
const layout = `(() => {
  const seen = (node) => node.getClientRects().length > 0;
  const box = (node) => node.getBoundingClientRect();
  const parts = [...document.querySelectorAll('nav > a, nav > button, #site-menu a')].filter(seen);
  const row = parts.filter((part) => !part.closest(':popover-open'));
  const middle = row.map((part) => Math.round((box(part).top + box(part).bottom) / 2));
  return {
    row: row.map((part) => part.innerText.trim()),
    oneRow: Math.max(...middle) - Math.min(...middle) <= 1,
    over: row.some((part, i) => i && box(part).left < Math.max(...row.slice(0, i).map((other) => box(other).right)) - .5),
    out: parts.some((part) => box(part).left < 0 || box(part).right > innerWidth || part.scrollWidth > part.clientWidth + 1),
    small: parts.filter((part) => box(part).height < 44 || box(part).width < 44).map((part) => part.innerText.trim()),
    wide: document.documentElement.scrollWidth > innerWidth,
    spare: Math.round(box(row[1]).left - box(row[0]).right),
  };
})()`;

test('one row at every width, and the menu from where the links stop fitting', { skip, timeout: 120000 }, async () => {
  for (const width of [320, 360, SWITCH, SWITCH + 1, 768, 941, 1280]) {
    await open(width);
    const { row, spare, ...rest } = await browser.run(layout);
    assert.deepEqual(rest, { oneRow: true, over: false, out: false, small: [], wide: false }, `${width} px`);
    assert.deepEqual(row, width <= SWITCH ? ['Cinder', 'Install', 'Site menu'] : ['Cinder', ...NAMES, 'Install'], `${width} px`);
    if (width === SWITCH + 1) console.log(`${spare} px to spare at ${width} px`);
  }
});

test('the open menu', { skip, timeout: 120000 }, async () => {
  for (const [width, height] of [[320, 568], [360, 640], [640, 360], [SWITCH, 900]]) {
    await open(width, '/', height);
    assert.equal(await expanded(), false);
    await browser.run('scrollTo(0, 20)');
    await pressOn('.menu-button');
    assert.equal(await isOpen(), true, `${width} px`);
    assert.equal(await expanded(), true);
    assert.equal(await browser.run('scrollY'), 20, 'the page stays where it is');
    const { oneRow, out, small, wide } = await browser.run(layout);
    assert.deepEqual({ oneRow, out, small, wide }, { oneRow: true, out: false, small: [], wide: false }, `${width} px`);
    const menu = await browser.run(`(() => {
      const menu = document.getElementById('site-menu');
      const links = [...menu.querySelectorAll('a')];
      const { top, bottom, right, height } = menu.getBoundingClientRect();
      const button = document.querySelector('.menu-button').getBoundingClientRect();
      return { names: links.map((a) => a.innerText.trim()), now: links.filter((a) => a.getAttribute('aria-current') === 'page').map((a) => a.innerText),
        below: top >= button.bottom, atButton: Math.abs(right - button.right) <= 2, small: height <= links.length * 60, fits: bottom <= innerHeight || menu.scrollHeight > menu.clientHeight };
    })()`);
    assert.deepEqual(menu, { names: NAMES, now: ['Plugins'], below: true, atButton: true, small: true, fits: true }, `${width} px`);
    await pressOn('.menu-button');
    assert.equal(await isOpen(), false, 'the button closes it again');
  }
});

for (const [what, path] of [['with scripts', '/'], ['without scripts', '/plain']])
  test(`it closes with Escape, beside it and on a link, ${what}`, { skip, timeout: 120000 }, async () => {
    await open(360, path);
    await browser.run("document.querySelector('.install-link').focus()");
    await key('Tab', 9);
    assert.equal(await focus(), 'Site menu');
    await key('Enter', 13, '\r');
    assert.equal(await isOpen(), true);
    await key('Tab', 9);
    assert.equal(await focus(), 'Plugins');
    await key('Tab', 9);
    assert.equal(await focus(), 'Builds');
    await key('Escape', 27);
    assert.equal(await isOpen(), false);
    assert.equal(await focus(), 'Site menu', 'the focus goes back to the button');
    assert.equal(await expanded(), false);
    await pressOn('.menu-button');
    assert.equal(await isOpen(), true);
    await press(20, 600);
    assert.equal(await isOpen(), false, 'a tap beside it');
    assert.equal(await browser.run('scrollY'), 0);
    await pressOn('.menu-button');
    if (path === '/') {
      // The page stays here, so that one can see what happened to the menu.
      await browser.run("addEventListener('click', (event) => event.preventDefault(), { once: true })");
      await pressOn('#site-menu li:nth-child(2) a');
      assert.equal(await isOpen(), false, 'a tap on a link');
      await pressOn('.menu-button');
      await browser.call('Emulation.setDeviceMetricsOverride', { width: 900, height: 500, deviceScaleFactor: 1, mobile: false });
      await browser.until("!document.getElementById('site-menu').matches(':popover-open')", 3000);
      assert.deepEqual((await browser.run(layout)).row, ['Cinder', ...NAMES, 'Install'], 'turned to the wide side');
    } else {
      await pressOn('#site-menu li:nth-child(2) a');
      await browser.until("location.pathname === '/builds'", 5000);
    }
  });
