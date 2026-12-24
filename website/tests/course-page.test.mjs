// The course as a reader uses it: the real component and styles in a real browser, with real clicks and keys. Setting the
// text by a script doesn't notice when something lies over the field.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildEngine } from '../course/build.mjs';
import { address, explain, levels } from '../course/course.mjs';
import { browserPath, openBrowser, serve } from './browser.mjs';

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
let skip = false;
if (!process.env.CI && !browserPath) skip = 'no Chrome or Edge here';
if (!process.env.CI && !existsSync(here('../node_modules/react-dom'))) skip = 'needs "npm ci" in website';

async function buildPage() {
  const esbuild = createRequire(here('../../runtime/tools/package.json'))('esbuild');
  const made = await esbuild.build({
    stdin: {
      contents: `import { createRoot } from 'react-dom/client'; import Course from './components/Course.jsx';
        createRoot(document.getElementById('main')).render(<Course />);`,
      resolveDir: here('..'),
      loader: 'jsx',
    },
    bundle: true,
    write: false,
    format: 'esm',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    logLevel: 'error',
    plugins: [
      {
        name: 'made-by-the-build',
        setup(build) {
          build.onResolve({ filter: /(generated\/course|links)\.json$/ }, ({ path }) => ({ path, namespace: 'made' }));
          build.onLoad({ filter: /.*/, namespace: 'made' }, () => ({ contents: '{"version":"test"}', loader: 'json' }));
        },
      },
    ],
  });
  return made.outputFiles[0].text;
}

let browser, server;
before(async () => {
  if (skip) return;
  const files = {
    '/learn': ['text/html', '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/night.css"><main id="main" class="rail"></main><script type="module" src="/page.js"></script>'],
    '/page.js': ['text/javascript', await buildPage()],
    '/night.css': ['text/css', readFileSync(here('../static/night.css'), 'utf8')],
    '/static/course-engine.js': ['text/javascript', await buildEngine()],
  };
  server = await serve((path) => files[path]);
  browser = await openBrowser('--hide-scrollbars');
});
after(async () => {
  await browser?.close();
  server?.close();
});

const size = (width, height = 800) => browser.call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 });
async function open(id) {
  await browser.call('Page.navigate', { url: `${server.address}/learn?${Math.random()}` });
  await browser.until("!!document.querySelector('.question')"); // the address only counts for what is there already
  await browser.run(`location.hash = '#${id}'`);
  await browser.until(`document.getElementById('${id}').querySelector('.bench-live')?.scrollIntoView(), !!document.querySelector('[data-state="ready"]')`);
}
async function press(x, y, touch) {
  if (touch) {
    await browser.call('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    return browser.call('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased'])
    await browser.call('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1 });
}
async function key(name, code) {
  for (const type of ['rawKeyDown', 'keyUp']) await browser.call('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: code });
}
const inStep = (id, rest) => `[...document.getElementById('${id}').querySelectorAll('${rest}')]`;

const LINES = '.code-box .line';

for (const [level, { steps }] of Object.entries(levels))
  for (const step of [steps[0], steps[4]])
    test(`pressing a line explains it, and it can be changed: ${level}, ${step.id}`, { skip, timeout: 150000 }, async () => {
      const id = address(level, step.id);
      for (const width of [1366, 390]) {
        await size(width);
        await browser.call('Emulation.setTouchEmulationEnabled', { enabled: width === 390 });
        await open(id);
        const chosen = (n) => browser.until(`${inStep(id, LINES)}[${n}].classList.contains('chosen')`, 4000);
        const { x, y } = await browser.run(`(() => {
          const line = ${inStep(id, LINES)}[0];
          line.scrollIntoView({ block: 'center', behavior: 'instant' });
          const { left, top, width, height } = line.getBoundingClientRect();
          return { x: left + width / 2, y: top + height / 2 };
        })()`);
        await press(x, y, width === 390);
        await chosen(0);
        assert.equal(await browser.run('document.activeElement.tagName'), 'TEXTAREA', 'the field has the cursor');
        const text = await browser.run(`${inStep(id, LINES)}[0].textContent`);
        assert.ok((await browser.run(`${inStep(id, '.line-note')}[0].textContent`)).includes(explain(step, text)), 'its own explanation');
        await key('ArrowDown', 40);
        await chosen(1);
        // What is typed goes where the cursor is, and the check looks at it.
        await key('End', 35);
        await browser.call('Input.insertText', { text: '§' });
        await browser.until(`${inStep(id, 'textarea')}[0].value.split('\\n')[1].endsWith('§')`, 4000);
        await browser.run(`${inStep(id, '.turn-buttons button')}.find((button) => button.textContent === 'Check').click()`);
        await browser.until(`!!${inStep(id, '.answer:not(.good)')}[0]?.textContent`, 45000);
      }
    });
