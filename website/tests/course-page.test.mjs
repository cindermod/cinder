// The course as a reader uses it: the real component and styles in a real browser, with real clicks and keys. Setting the
// text by a script doesn't notice when something lies over the field.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildEngine } from '../course/build.mjs';
import { address, explain, leavesRoom, levels, shownCode, startCode } from '../course/course.mjs';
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

const LINES = '.bench-live .line';

async function pressOn(what, touch) {
  await browser.until(`!!${what} && !${what}.disabled`, 45000);
  const { x, y } = await browser.run(`(() => {
    const what = ${what};
    what.scrollIntoView({ block: 'center', behavior: 'instant' });
    const { left, right, top, height } = what.getBoundingClientRect(); // on a phone a line is wider than the screen
    return { x: (Math.max(left, 0) + Math.min(right, innerWidth)) / 2, y: top + height / 2 };
  })()`);
  await press(x, y, touch);
}
const button = (id, text) => `${inStep(id, '.bench-live button')}.find((button) => button.textContent.includes(${JSON.stringify(text)}))`;
async function use(width) {
  await size(width);
  await browser.call('Emulation.setTouchEmulationEnabled', { enabled: width === 390 });
}

for (const [level, { steps }] of Object.entries(levels))
  for (const step of [steps[0], steps[4]])
    test(`pressing a line explains it, and it can be changed: ${level}, ${step.id}`, { skip, timeout: 150000 }, async () => {
      const id = address(level, step.id);
      for (const width of [1366, 390]) {
        const touch = width === 390;
        await use(width);
        await open(id);
        assert.equal(await browser.run('innerWidth'), width);
        assert.ok(await browser.run(`!!${inStep(id, LINES)}.find((line) => line.matches('.new.chosen'))`), 'the first new line is chosen');
        const chosen = (n) => browser.until(`${inStep(id, LINES)}[${n}].classList.contains('chosen')`, 4000);
        await pressOn(`${inStep(id, LINES)}[0]`, touch);
        await chosen(0);
        const text = await browser.run(`${inStep(id, LINES)}[0].textContent`);
        assert.ok((await browser.run(`${inStep(id, '.bench-live .line-note')}[0].textContent`)).includes(explain(step, text)), 'its own explanation');
        if (touch) {
          // The explanation is right below its line, and one more press opens the field.
          assert.ok(await browser.run(`(() => {
            const line = ${inStep(id, LINES)}[0].getBoundingClientRect(), note = ${inStep(id, '.bench-live .line-note')}[0].getBoundingClientRect();
            return note.top - line.bottom < 20 && note.left >= 0 && note.right <= innerWidth && document.documentElement.scrollWidth === innerWidth;
          })()`));
          await pressOn(button(id, 'Change this line'), touch);
          await browser.until("document.activeElement.tagName === 'TEXTAREA'", 4000);
        }
        assert.equal(await browser.run('document.activeElement.tagName'), 'TEXTAREA', 'the field has the cursor');
        await key('ArrowDown', 40);
        await chosen(1);
        // What is typed goes where the cursor is, and the check looks at it.
        await key('End', 35);
        await browser.call('Input.insertText', { text: '§' });
        await browser.until(`${inStep(id, 'textarea')}[0].value.split('\\n')[1].endsWith('§')`, 4000);
        await browser.run(`${button(id, 'Check')}.click()`);
        await browser.until(`!!${inStep(id, '.answer:not(.good)')}[0]?.textContent`, 45000);
      }
    });

test('a plugin of their own, with help in stages and values that stay', { skip, timeout: 150000 }, async () => {
  const id = 'first-send';
  for (const width of [1366, 390]) {
    const touch = width === 390;
    await use(width);
    await browser.run('localStorage.clear()').catch(() => {});
    await open(id);
    const code = () => browser.run(`${inStep(id, LINES)}.map((line) => line.textContent.replace(/\\n$/, '')).join('\\n')`);
    const type = async (what, text) => {
      await pressOn(what, touch);
      await browser.run('document.activeElement.select()');
      await browser.call('Input.insertText', { text });
    };
    assert.match(await code(), /your line goes here/);
    // The next stage only comes when it is asked for.
    assert.equal(await browser.run(`${inStep(id, '.block-row button')}.length`), 0);
    await type(`${inStep(id, '.wanted input')}[0]`, 'grüß "dich"');
    await type(`${inStep(id, '.wanted input')}[1]`, 'moin $& 👋🏽');
    await pressOn(button(id, 'Check'), touch);
    await browser.until(`${inStep(id, '.answer:not(.good)')}[0]?.textContent.includes('still empty')`, 45000);
    await pressOn(button(id, 'Help me'), touch);
    await pressOn(button(id, 'Show me the building blocks'), touch);
    for (const n of [0, 1, 0, 2]) {
      await pressOn(`${inStep(id, '.block-row button')}[${n}]`, touch);
      await browser.until(`${inStep(id, '.block-row button')}[${n}].getAttribute('aria-pressed') === 'true'`, 4000);
      const before = (await code()).length;
      await pressOn(button(id, 'Put it in'), touch);
      await browser.until(`${inStep(id, LINES)}.map((line) => line.textContent.replace(/\\n$/, '')).join('\\n').length !== ${before}`, 4000);
    }
    assert.ok((await code()).includes('message.content = message.content.replaceAll("grüß \\"dich\\"", "moin $$& 👋🏽");'), await code());
    await browser.until(`${button(id, 'Check')}.disabled === false`, 20000);
    await pressOn(button(id, 'Check'), touch);
    await browser.until(`!!${inStep(id, '.answer.good')}[0]`, 45000);
    // Their line gets a true explanation as well, and the wish is still there after a reload.
    await open(id);
    assert.equal(await browser.run(`${inStep(id, '.wanted input')}[1].value`), 'moin $& 👋🏽');
    assert.match(await code(), /moin/);
  }
});

test('the name goes through all steps and levels', { skip, timeout: 60000 }, async () => {
  await use(1366);
  await browser.run('localStorage.clear()');
  await open('first-name');
  const name = 'Ä "quoted" 🙂 ' + 'long '.repeat(18);
  await pressOn(`${inStep('first-name', '.course-fields input')}[0]`);
  await browser.run('document.activeElement.select()');
  await browser.call('Input.insertText', { text: name });
  for (const id of ['first-send', 'first-take', 'some-send', 'often-test']) {
    await browser.run(`location.hash = '#${id}'`);
    await browser.until(`!!document.getElementById('${id}').querySelector('.bench-live')`, 4000);
    const text = await browser.run(`${inStep(id, 'textarea')}[0].value`);
    assert.equal(text.includes(JSON.stringify(name)), !levels[id.split('-')[0]].steps.find((step) => id.endsWith(`-${step.id}`)).aside, id);
  }
});

test('no line of ours is wider than the box', { skip, timeout: 150000 }, async () => {
  // The longest line of the steps with the explanation beside the code, and of those with it below.
  const longest = {};
  for (const [level, { steps }] of Object.entries(levels)) {
    const own = {};
    for (const [i, step] of steps.entries()) {
      const start = startCode(level, i, own);
      const shown = step.show?.code ? shownCode(level, i, start) : start;
      if (!step.aside) own[step.id] = shown;
      const place = leavesRoom(`${start}\n${shown}`) ? 'beside' : 'below';
      for (const { length } of `${start}\n${shown}`.split('\n')) if (length > (longest[place]?.length ?? 0)) longest[place] = { length, id: address(level, step.id) };
    }
  }
  assert.ok(longest.beside && longest.below);
  for (const width of [1280, 1366, 1920]) {
    await use(width);
    for (const [place, { length, id }] of Object.entries(longest)) {
      await open(id);
      const { room, letter, beside } = await browser.run(`(() => {
        const box = ${inStep(id, '.bench-live .code-box')}[0], number = getComputedStyle(box.querySelector('.line'), '::before').width;
        const note = ${inStep(id, '.bench-live .line-note')}[0].getBoundingClientRect();
        return {
          room: box.clientWidth - parseFloat(number) - 14, letter: parseFloat(getComputedStyle(box.querySelector('pre')).fontSize) * 0.62,
          beside: note.left >= box.getBoundingClientRect().right,
        };
      })()`);
      assert.equal(beside, place === 'beside', `${width} ${id}`);
      // The letters of the widest fallback font (Menlo, SF Mono) are a bit over 0.6 of their height wide.
      assert.ok(length * letter <= room, `${width}, ${id}: ${length} letters need ${length * letter} of ${room}`);
    }
  }
});

test('on a phone only the box scrolls, and the field and its copy stay together', { skip, timeout: 150000 }, async () => {
  await use(390);
  await open('first-start');
  await pressOn(button('first-start', 'Change this line'), true);
  await browser.until("document.activeElement.tagName === 'TEXTAREA'", 4000);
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
