// The course as a reader uses it: the real component and styles in a real browser, with real clicks and keys. Setting the
// text by a script doesn't notice when something lies over the field.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildEngine } from '../course/build.mjs';
import { address, explain, levels, shownCode, startCode } from '../course/course.mjs';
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
    '/learn': ['text/html', '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/night.css"><main id="main" class="rail"></main><script type="module" src="/page.js"></script>'],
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
        assert.equal(await browser.run('innerWidth'), width);
        const chosen = (n) => browser.until(`${inStep(id, LINES)}[${n}].classList.contains('chosen')`, 4000);
        const { x, y } = await browser.run(`(() => {
          const line = ${inStep(id, LINES)}[0];
          line.scrollIntoView({ block: 'center', behavior: 'instant' });
          const { top, height } = line.getBoundingClientRect(), box = line.closest('.code-box').getBoundingClientRect();
          return { x: box.left + box.width / 2, y: top + height / 2 }; // on a phone the line is wider than the screen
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

test('no line of ours is wider than the box', { skip, timeout: 150000 }, async () => {
  const lines = Object.entries(levels).flatMap(([level, { steps }]) => {
    const own = {};
    return steps.flatMap((step, i) => {
      const start = startCode(level, i, own);
      const shown = step.show?.code ? shownCode(level, i, start) : start;
      if (!step.aside) own[step.id] = shown;
      return `${start}\n${shown}`.split('\n');
    });
  });
  const longest = lines.reduce((one, two) => (two.length > one.length ? two : one));
  for (const width of [1280, 1366, 1920]) {
    await size(width);
    await open('first-start');
    const { room, letter } = await browser.run(`(() => {
      const box = ${inStep('first-start', '.code-box')}[0], number = getComputedStyle(box.querySelector('.line'), '::before').width;
      return { room: box.clientWidth - parseFloat(number) - 14, letter: parseFloat(getComputedStyle(box.querySelector('pre')).fontSize) * 0.62 };
    })()`);
    // The letters of the widest fallback font (Menlo, SF Mono) are a bit over 0.6 of their height wide.
    assert.ok(longest.length * letter <= room, `${width}: ${longest.length} letters need ${longest.length * letter} of ${room}: ${longest}`);
  }
});

test('on a phone only the box scrolls, and the field and its copy stay together', { skip, timeout: 150000 }, async () => {
  await size(390);
  await open('first-start');
  const look = () =>
    browser.run(`(() => {
      const box = ${inStep('first-start', '.code-box')}[0], field = box.querySelector('textarea'), line = box.querySelector('.line');
      return {
        page: document.documentElement.scrollWidth, scrolled: box.scrollLeft, own: field.scrollLeft + field.scrollTop,
        off: field.getBoundingClientRect().left - box.querySelector('pre').getBoundingClientRect().left,
        wide: [field.clientWidth, field.scrollWidth, box.querySelector('pre').clientWidth],
        tall: [field.scrollHeight, box.querySelector('pre').clientHeight],
      };
    })()`);
  await browser.run(`${inStep('first-start', 'textarea')}[0].focus()`);
  for (let i = 0; i < 6; i++) await key('ArrowDown', 40);
  await key('End', 35);
  await browser.call('Input.insertText', { text: ` // ${'a long line of the reader '.repeat(4)}` });
  await browser.until(`${inStep('first-start', '.code-box')}[0].scrollLeft > 100`, 4000);
  const { page, own, off, wide, tall } = await look();
  assert.equal(page, 390, 'the page stays');
  assert.deepEqual([own, off], [0, 0]);
  assert.ok(wide[1] <= wide[0] && wide[0] === wide[2] && Math.abs(tall[0] - tall[1]) <= 1, JSON.stringify([wide, tall]));
  const place = await browser.run(`(() => {
    const box = ${inStep('first-start', '.code-box')}[0].getBoundingClientRect();
    return document.elementsFromPoint(box.left + 4, box.top + 30).length > 0 && box.left >= 0 && box.right <= innerWidth;
  })()`);
  assert.ok(place);
});
