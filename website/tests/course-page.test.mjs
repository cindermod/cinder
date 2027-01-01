// The course as a reader uses it: the real component and styles in a real browser, with real clicks and keys. Setting the
// text by a script doesn't notice when something lies over the field.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test, { after, before, beforeEach } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildEngine } from '../course/build.mjs';
import { collectNames } from '../course/names.mjs';
import { address, explain, leavesRoom, levels, reachedBy, shownCode, startCode } from '../course/course.mjs';
import { browserPath, openBrowser, serve } from './browser.mjs';
import { catalogNames } from './catalog.mjs';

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
    outdir: 'out',
    splitting: true,
    chunkNames: '[name]-[hash]',
    format: 'esm',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    logLevel: 'error',
    plugins: [
      {
        name: 'made-by-the-build',
        setup(build) {
          build.onResolve({ filter: /(generated\/course(-names)?|links)\.json$/ }, ({ path }) => ({ path, namespace: 'made' }));
          build.onLoad({ filter: /.*/, namespace: 'made' }, ({ path }) => ({ contents: path.includes('names') ? JSON.stringify(collectNames()) : JSON.stringify({ version: 'test', plugins: catalogNames() }), loader: 'json' }));
        },
      },
    ],
  });
  // The page itself is stdin.js. The other scripts are loaded by it, codeField with the editor among them.
  return Object.fromEntries(made.outputFiles.map(({ path, text }) => [path.match(/[^\\/]+$/)[0].replace('stdin', 'page'), [path.endsWith('.css') ? 'text/css' : 'text/javascript', text]]));
}

let browser, server;
let plain = false; // true: the editor can't be loaded, so the text field has to do
const asked = []; // the files that the page has fetched
before(async () => {
  if (skip) return;
  const page = await buildPage();
  const files = {
    ...Object.fromEntries(Object.entries(page).map(([name, file]) => [`/${name}`, file])),
    '/learn': ['text/html', '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/night.css"><link rel="stylesheet" href="/page.css"><main id="main" class="rail"></main><script type="module" src="/page.js"></script>'],
    '/night.css': ['text/css', readFileSync(here('../static/night.css'), 'utf8')],
    '/static/course-engine.js': ['text/javascript', await buildEngine()],
  };
  server = await serve((path) => {
    asked.push(path);
    return plain && path.includes('codeField') ? undefined : files[path];
  });
  browser = await openBrowser('--hide-scrollbars');
});
// A browser that has opened very many pages can get stuck, so there is a new one now and then.
let opens = 0;
beforeEach(async () => {
  if (skip || opens < 40) return;
  opens = 0;
  await browser.close();
  browser = await openBrowser('--hide-scrollbars');
  await open('first-start'); // so that there is a storage, as after any other test
});
after(async () => {
  await browser?.close();
  server?.close();
});

const size = (width, height = 800) => browser.call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 });
async function open(id) {
  opens++;
  await browser.call('Page.navigate', { url: `${server.address}/learn?${Math.random()}` });
  await browser.until("!!document.querySelector('.question')"); // the address only counts for what is there already
  await browser.run(`location.hash = '#${id}'`);
  await browser.until(`document.getElementById('${id}').querySelector('.bench-live')?.scrollIntoView(), !!document.querySelector('[data-state="ready"]')`);
  if (!plain) await browser.until(`!${inStep(id, '.code-box:not(.live)')}.length`);
}
async function press(x, y, touch) {
  if (touch) {
    await browser.call('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    return browser.call('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased'])
    await browser.call('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1 });
}
async function key(name, code, modifiers = 0, commands) {
  // Enter with its text, so that the page can keep it from making a new line.
  const text = name === 'Enter' ? { text: '\r' } : {};
  for (const type of [name === 'Enter' ? 'keyDown' : 'rawKeyDown', 'keyUp'])
    await browser.call('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: code, modifiers, commands, ...(type === 'keyUp' ? {} : text) });
}
const inStep = (id, rest) => `[...document.getElementById('${id}').querySelectorAll('${rest}')]`;

const LINES = '.bench-live :is(.cm-line, .line)';
// The editor of a step, to read its text and to mark something in it.
const VIEW = `((element) => {
  const content = element.querySelector('.cm-content');
  if (!content) {
    const field = element.querySelector('.code-box textarea');
    return { get text() { return field.value; }, mark: (from, to) => field.setSelectionRange(from, to), focused: () => document.activeElement === field };
  }
  const { view } = content.cmTile.root;
  return {
    get text() { return view.state.doc.toString(); },
    get marked() { const { from, to } = view.state.selection.main; return [from, to]; },
    mark: (anchor, head) => view.dispatch({ selection: { anchor, head } }), focused: () => view.hasFocus,
  };
})`;
const view = (id) => `${VIEW}(document.getElementById('${id}').querySelector('.bench-live'))`;
const EDITOR = "document.activeElement.matches('.cm-content, .code-box textarea')";
const LOADED = "document.activeElement.matches('.cm-content')"; // not the text field that is there until the editor is

async function pressOn(what, touch) {
  await browser.until(`!!${what} && !${what}.disabled`, 45000);
  // The page still glides to the step that was opened, and nobody presses a thing that moves: wait until it stands still.
  const { x, y } = await browser.run(`(async () => {
    let what, was;
    for (let still = 0, end = performance.now() + 10000; still < 3; ) {
      if (performance.now() > end) throw Error('It never stands still');
      what = ${what};
      what.scrollIntoView({ block: 'center', behavior: 'instant' });
      await new Promise(requestAnimationFrame);
      const { left, top } = what.getBoundingClientRect(), is = [what.isConnected, left, top].join();
      still = is === was ? still + 1 : 0;
      was = is;
    }
    const { left, right, top, height } = what.getBoundingClientRect(); // on a phone a line is wider than the screen
    return { x: (Math.max(left, 0) + Math.min(right, innerWidth)) / 2, y: top + height / 2 };
  })()`);
  // Something else can lie at that place, or the page can move at that very moment. A test that only waits for the answer
  // to a press would never say so.
  await browser.run(`(() => {
    const what = ${what}, was = what.getBoundingClientRect();
    window.pressed = 'nothing: no press arrived';
    addEventListener('pointerdown', ({ target, clientX: x, clientY: y }) => {
      const is = what.getBoundingClientRect(), within = x >= is.left && x <= is.right && y >= is.top && y <= is.bottom;
      const right = within && (what.contains(target) || target.closest('.code-box')?.contains(what));
      window.pressed = right ? '' : target.outerHTML.slice(0, 120) + ' (what was meant has moved by ' + Math.round(is.top - was.top) + ' and is ' + (what.isConnected ? 'still there)' : 'gone)');
    }, { capture: true, once: true });
  })()`);
  await press(x, y, touch);
  const pressed = await browser.run('window.pressed');
  if (pressed) throw Error(`The press at ${Math.round(x)}, ${Math.round(y)} for ${what} went to ${pressed}`);
}
const button = (id, text) => `${inStep(id, '.bench-live button')}.find((button) => button.textContent.includes(${JSON.stringify(text)}))`;
async function use(width) {
  await size(width);
  await browser.call('Emulation.setTouchEmulationEnabled', { enabled: width === 390 });
}

for (const [level, { steps }] of Object.entries(levels))
  for (const [step, without] of [[steps[1], true], [steps[1], false], [steps[4], false]])
    test(`pressing a line explains it, and it can be changed: ${level}, ${step.id}${without ? ', without the editor' : ''}`, { skip, timeout: 150000 }, async (t) => {
      plain = without;
      t.after(() => (plain = false));
      const id = address(level, step.id);
      for (const width of [1366, 390]) {
        const touch = width === 390;
        await use(width);
        await open(id);
        assert.equal(await browser.run('innerWidth'), width);
        if (!step.reference) assert.ok(await browser.run(`!!${inStep(id, LINES)}.find((line) => line.matches('.new.chosen'))`), 'the first new line is chosen');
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
          await browser.until(EDITOR, 4000);
        }
        assert.ok(await browser.run(EDITOR), 'the field has the cursor');
        await key('ArrowDown', 40);
        await chosen(1);
        // What is typed goes where the cursor is, and the check looks at it.
        await key('End', 35);
        await browser.call('Input.insertText', { text: '§' });
        await browser.until(`${view(id)}.text.split('\\n')[1].endsWith('§')`, 4000);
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
    const now = touch ? `${inStep(id, LINES)}.map((line) => line.textContent.replace(/\\n$/, '')).join('\\n')` : `${view(id)}.text`;
    const code = () => browser.run(now);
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
    await browser.until(`${inStep(id, '.answer:not(.good)')}[0]?.textContent.includes('added your line yet')`, 45000);
    await pressOn(button(id, 'Help me'), touch);
    await pressOn(button(id, 'Show me the building blocks'), touch);
    for (const n of [0, 1, 0, 2]) {
      await pressOn(`${inStep(id, '.block-row button')}[${n}]`, touch);
      await browser.until(`${inStep(id, '.block-row button')}[${n}].getAttribute('aria-pressed') === 'true'`, 4000);
      const before = (await code()).length;
      await pressOn(button(id, 'Add it'), touch);
      await browser.until(`${now}.length !== ${before}`, 4000);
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
  await fresh('first-name');
  const name = 'Ä "quoted" 🙂 ' + 'long '.repeat(18);
  await pressOn(`${inStep('first-name', '.course-fields input')}[0]`);
  await browser.run('document.activeElement.select()');
  await browser.call('Input.insertText', { text: name });
  for (const id of ['first-send', 'first-take', 'some-send', 'often-test']) {
    await browser.run(`location.hash = '#${id}'`);
    await browser.until(`!!document.getElementById('${id}').querySelector('.bench-live')`, 4000);
    const text = await browser.run(`${view(id)}.text`);
    assert.equal(text.includes(JSON.stringify(name)), !levels[id.split('-')[0]].steps.find((step) => id.endsWith(`-${step.id}`)).aside, id);
  }
});

const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const saved = () => browser.run("JSON.parse(localStorage.getItem('cinder-course'))");
const answer = (id, good) => browser.until(`!!${inStep(id, good ? '.answer.good' : '.answer:not(.good)')}[0]`, 45000);
async function fresh(id, state) {
  if ((await browser.run('location.origin')) === 'null') await open(id); // the first page of all: no storage yet
  await browser.run(`localStorage.clear(), ${state ? `localStorage.setItem('cinder-course', ${JSON.stringify(JSON.stringify(state))})` : 0}`);
  await open(id);
}
const go = async (id) => {
  await browser.run(`location.hash = '#${id}'`);
  await browser.until(`!!document.getElementById('${id}')?.querySelector('.bench-live')`, 8000);
  await browser.run(`document.getElementById('${id}').querySelector('.code-box').scrollIntoView({ block: 'center', behavior: 'instant' })`);
  await browser.until(`!!document.getElementById('${id}').querySelector('.bench-live [data-state="ready"]') && !${inStep(id, '.code-box:not(.live)')}.length`, 20000);
};
const write = (id, from, to) => browser.run(`(() => {
  const { view } = document.getElementById('${id}').querySelector('.cm-content').cmTile.root, at = view.state.doc.toString().indexOf(${JSON.stringify(from)});
  view.dispatch({ changes: { from: at, to: at + ${from.length}, insert: ${JSON.stringify(to)} } });
  return at;
})()`);

test('the first step gives the plugin its name, and all levels know it', { skip, timeout: 90000 }, async () => {
  await use(1366);
  await fresh('first-plan');
  await pressOn(`${inStep('first-plan', '.choices input[value=button]')}[0]`);
  await answer('first-plan', true);
  assert.match(await browser.run(`${inStep('first-plan', '.bench-live')}[0].textContent`), /main part comes in step 8/);
  assert.ok(await browser.run(`${inStep('first-plan', '.choices input[value=button]')}[0].checked`), 'the choice stays marked');
  await go('first-name');
  assert.match(await browser.run(`${view('first-name')}.text`), /name: "HandyCopy"/);
  // A name that Cinder has already is said at once.
  await pressOn(`${inStep('first-name', '.course-fields input')}[0]`);
  await browser.run('document.activeElement.select()');
  await browser.call('Input.insertText', { text: catalogNames()[3] });
  await browser.until(`${inStep('first-name', '.course-fields .bad')}[0]?.textContent.includes('already has a plugin')`, 4000);
  await browser.run('document.activeElement.select()');
  await browser.call('Input.insertText', { text: 'Mine' });
  await go('first-button');
  assert.match(await browser.run(`${inStep('first-button', '.picked')}[0].textContent`), /picked at the start/);
  await go('some-plan');
  const text = await browser.run(`${view('some-plan')}.text`);
  assert.match(text, /name: "Mine"/);
  // Another choice changes our sentence, but not their name.
  await pressOn(`${inStep('some-plan', '.choices input[value=react]')}[0]`);
  await browser.until(`${view('some-plan')}.text.includes('certain word')`, 4000);
  assert.match(await browser.run(`${view('some-plan')}.text`), /name: "Mine"/);
});

test('a change in an earlier step reaches the later ones, and nothing is lost on the way', { skip, timeout: 120000 }, async () => {
  await use(1366);
  const project = startCode('first', 8);
  await fresh('first-event', { level: 'first', first: { at: 'event', project, reached: reachedBy('first', 8, []) } });
  await write('first-event', '// your message goes here', 'showToast(count + " times");');
  await go('first-send');
  // The whole plugin is there, with the line from the later step.
  assert.match(await browser.run(`${view('first-send')}.text`), /count \+ " times"/);
  await write('first-send', 'const settings', '// mine\nconst settings');
  await go('first-event');
  const both = await browser.run(`${view('first-event')}.text`);
  assert.ok(both.includes('// mine') && both.includes('count + " times"'), both);
  // The solution takes the place of their code, and theirs comes back with one press, also after a reload.
  await write('first-event', 'showToast(count + " times");', '// your message goes here');
  for (const name of ['Help me', 'Show me the building blocks', 'Start it for me']) await pressOn(button('first-event', name));
  const theirs = await browser.run(`${view('first-event')}.text`);
  await pressOn(button('first-event', 'Show me a solution'));
  await answer('first-event', true);
  assert.match(await browser.run(`${view('first-event')}.text`), /mine[\s\S]*showToast\("So far: " \+ count\)/, 'the rest of their code stays');
  assert.match(await browser.run(`${inStep('first-event', '.turn')}[0].textContent`), /This step is done/);
  await open('first-event');
  await pressOn(button('first-event', 'Bring my code back'));
  await browser.until(`${view('first-event')}.text === ${JSON.stringify(theirs)}`, 4000);
  // And the other way round: ours is kept as well.
  await pressOn(button('first-event', 'Bring my code back'));
  await browser.until(`${view('first-event')}.text !== ${JSON.stringify(theirs)}`, 4000);
});

test('the plugin of somebody else keeps its author, also in our solution', { skip, timeout: 60000 }, async () => {
  await use(1366);
  await fresh('often-port', { level: 'often', own: { name: 'Mine', author: 'Lin' } });
  const { blocks, begin, fuller } = levels.often.steps.find(({ id }) => id === 'port');
  for (const name of ['Help me', blocks && 'Show me the building blocks', begin && 'Start it for me', fuller && 'Explain it in more detail', 'Show me a solution']) if (name) await pressOn(button('often-port', name));
  await answer('often-port', true);
  assert.match(await browser.run(`${view('often-port')}.text`), /"Grace"/);
});

test('a step that comes into view while the page still opens starts too', { skip, timeout: 60000 }, async () => {
  await use(1366);
  // The browser can tell “out of view” and “in view” in one call.
  await browser.call('Page.enable');
  const { identifier } = await browser.call('Page.addScriptToEvaluateOnNewDocument', {
    source: `const Real = IntersectionObserver;
      IntersectionObserver = class extends Real {
        constructor(tell) { super((news) => news.some((one) => one.isIntersecting) && (window.both = true, tell([{ isIntersecting: false }, ...news]))); }
      };`,
  });
  try {
    await open('first-send'); // waits until the practice Discord and the editor are there
    assert.ok(await browser.run('window.both'));
  } finally {
    await browser.call('Page.removeScriptToEvaluateOnNewDocument', { identifier });
    await browser.call('Page.disable');
  }
});

test('our own code never takes the place of the reader’s, also after a reload', { skip, timeout: 150000 }, async () => {
  await use(1366);
  const id = 'first-send';
  const text = () => browser.run(`${view(id)}.text`);
  const is = (code) => browser.until(`${view(id)}.text === ${JSON.stringify(code)}`, 4000);
  const press = (name) => pressOn(button(id, name));
  const solution = async () => {
    for (const name of ['Help me', 'Show me the building blocks', 'Start it for me', 'Show me a solution']) await press(name);
    await answer(id, true);
  };
  for (const reload of [false, true])
    for (const way of ['solution', 'ours']) {
      const again = async () => reload && open(id);
      await fresh(id);
      const opened = await text();
      // Their own line, which works in another way than ours.
      await write(id, '// your line goes here', 'message.content = message.content.split("o/").join("👋"); // mine');
      const mine = await text();
      await again();
      if (way === 'solution') await solution();
      else await press('Start this step from our version');
      await browser.until(`${view(id)}.text !== ${JSON.stringify(mine)}`, 4000);
      await again();
      if (way === 'solution') await press('Undo my changes');
      else await solution();
      const last = way === 'solution' ? opened : await text();
      await is(last);
      await again();
      await press('Bring my code back');
      await is(mine);
      // It works in both directions, as often as they like.
      await again();
      await press('Bring my code back');
      await is(last);
      await press('Bring my code back');
      await is(mine);
      await press('Undo my changes');
      await press('Bring my code back');
      await is(mine);
      // Another wish changes our solution, and it stays ours. The help is only there again after a reload.
      if (!reload || way === 'ours') continue;
      await press('Undo my changes');
      await open(id);
      await solution();
      await pressOn(`${inStep(id, '.ideas button')}[1]`);
      await press('Undo my changes');
      await press('Bring my code back');
      await browser.until(`${view(id)}.text.includes('// mine')`, 4000);
    }
});

// Four ways in which the reader's code was once lost for good. Each begins with a line of theirs in the first step with code.
const MINE = '// MINE, an hour of work';
const ID = 'first-send';
const now = () => browser.run(`${view(ID)}.text`);
const has = (what) => browser.until(`${view(ID)}.text.includes(${JSON.stringify(what)})`, 4000);
const pressIt = (name) => pressOn(button(ID, name));
const toSolution = async () => {
  for (const name of ['Help me', 'Show me the building blocks', 'Start it for me']) await pressIt(name);
  await browser.until(`!!${button(ID, 'Show me a solution')} && !${button(ID, 'Show me a solution')}.disabled`, 9000);
};
const mineThenOurs = async () => {
  await use(1366);
  await fresh(ID);
  await write(ID, '// your line goes here', MINE);
  await toSolution();
  await pressIt('Show me a solution');
  await answer(ID, true);
};
// Theirs is saved, and the button brings it back after a few presses at most, also after a reload.
const comesBack = async (text = MINE) => {
  assert.ok((await saved()).first.kept.send.some((one) => one.includes(text)), 'saved');
  await open(ID);
  for (let n = 0; n < 6 && !(await now()).includes(text); n++) {
    await pressIt('Bring my code back');
    await wait(100);
  }
  await has(text);
};

const rename = async (name) => {
  await browser.run("location.hash = '#first-name'");
  const field = `${inStep('first-name', '.course-fields input')}[0]`;
  await browser.until(`!!${field}`, 8000);
  await browser.run(`${field}.focus(), ${field}.select()`);
  await browser.call('Input.insertText', { text: name });
  await open(ID);
  await has(name);
};

test('theirs comes back: a new name after our solution, then our version', { skip, timeout: 60000 }, async () => {
  await mineThenOurs();
  await rename('OtherName');
  await pressIt('Start this step from our version');
  await has('// your line goes here');
  await comesBack();
});

test('our own text with a new name stays ours and never pushes theirs out', { skip, timeout: 120000 }, async () => {
  await mineThenOurs();
  const { send } = (await saved()).first.kept;
  assert.equal(send.length, 1);
  for (let n = 1; n <= 7; n++) {
    await rename(`Name${n}`);
    if (n % 2) {
      await pressIt('Start this step from our version');
      await has('// your line goes here');
    } else {
      await toSolution();
      await pressIt('Show me a solution');
      await answer(ID, true);
    }
    assert.deepEqual((await saved()).first.kept.send, send, `round ${n}`);
  }
  await comesBack();
});

test('theirs comes back: “Use the other one” when two tabs are open', { skip, timeout: 60000 }, async () => {
  await use(1366);
  await fresh(ID);
  await write(ID, '// your line goes here', MINE);
  // A frame is a page of its own for the storage, so this one hears about it like from another tab.
  await browser.run(`(() => {
    const frame = document.body.appendChild(document.createElement('iframe'));
    const all = JSON.parse(localStorage['cinder-course']);
    all.first.project = all.first.project.replace(${JSON.stringify(MINE)}, '// the other tab');
    frame.contentWindow.localStorage.setItem('cinder-course', JSON.stringify(all));
  })()`);
  await pressIt('Use the other one');
  await has('// the other tab');
  assert.ok(!(await now()).includes(MINE));
  await comesBack();
  // And the other tab's isn't lost by that.
  await comesBack('// the other tab');
});

test('theirs comes back: progress from before, with one text and no word about ours', { skip, timeout: 60000 }, async () => {
  await mineThenOurs();
  await browser.run(`(() => {
    const all = JSON.parse(localStorage['cinder-course']);
    all.first.kept.send = all.first.kept.send[0];
    delete all.first.placed;
    localStorage['cinder-course'] = JSON.stringify(all);
  })()`);
  await open(ID);
  await pressIt('Undo my changes');
  await has('// your line goes here');
  await comesBack();
});

test('theirs comes back: “Undo my changes” while our solution is still being tried', { skip, timeout: 60000 }, async () => {
  await use(1366);
  await fresh(ID);
  await write(ID, 'export default', '// also mine\nexport default');
  await write(ID, '// your line goes here', MINE);
  await toSolution();
  const state = await browser.run(`(async () => {
    ${button(ID, 'Show me a solution')}.click();
    await new Promise((done) => setTimeout(done, 20));
    const { state } = document.querySelector('#${ID} [data-state]').dataset;
    ${button(ID, 'Undo my changes')}.click();
    return state;
  })()`);
  assert.equal(state, 'busy');
  await answer(ID, true);
  assert.ok(!(await now()).includes('mine'), 'the solution goes into the code that is there now');
  await comesBack();
  await has('// also mine');
});

test('theirs comes back: one letter in our solution, then “Undo my changes”', { skip, timeout: 60000 }, async () => {
  await mineThenOurs();
  await write(ID, 'export default', '// z\nexport default');
  await pressIt('Undo my changes');
  await has('// your line goes here');
  await comesBack();
  await comesBack('// z');
});

test('the last five texts can be brought back, and the page says how many there are', { skip, timeout: 90000 }, async () => {
  await use(1366);
  await fresh(ID);
  const said = () => browser.run(`${inStep(ID, '.turn > .help')}[0]?.textContent`);
  const texts = [];
  // Six texts, and the last one twice.
  for (const name of ['one', 'two', 'three', 'four', 'five', 'six', 'six']) {
    await write(ID, '// your line goes here', `// text ${name}`);
    texts.unshift(await now());
    await pressIt('Undo my changes');
    await has('// your line goes here');
    if (name === 'one') assert.equal(await said(), undefined);
  }
  const five = texts.slice(1, 6);
  assert.deepEqual((await saved()).first.kept.send, five);
  assert.match(await said(), /^We saved 5 versions of your code here\./);
  for (const [n, text] of five.entries()) {
    await pressIt('Bring my code back');
    await browser.until(`${view(ID)}.text === ${JSON.stringify(text)}`, 4000);
    assert.match(await said(), new RegExp(`^This is version ${n + 1} of the 5`));
  }
  await pressIt('Bring my code back');
  await has('// your line goes here');
  assert.deepEqual((await saved()).first.kept.send, five);
  // Also on a phone.
  await use(390);
  await open(ID);
  assert.equal(await browser.run('document.documentElement.scrollWidth'), 390);
});

test('without room for the list, the page says so and still brings theirs back', { skip, timeout: 60000 }, async () => {
  await use(1366);
  await fresh(ID);
  await browser.run("(() => { const set = Storage.prototype.setItem; Storage.prototype.setItem = function (key, value) { if (key === 'cinder-course' && value.includes('MINE') && !JSON.parse(value).first.project.includes('MINE')) throw new DOMException('full', 'QuotaExceededError'); return set.call(this, key, value); }; })()");
  const warning = `${inStep(ID, '.bench-live [role=alert]')}[0]?.textContent`;
  await write(ID, '// your line goes here', MINE);
  assert.equal(await browser.run(warning), undefined);
  await pressIt('Undo my changes');
  await browser.until(`${warning}?.includes('can’t save your code')`, 4000);
  await pressIt('Bring my code back');
  await has(MINE);
});

test('when the storage is full, the page says so at once', { skip, timeout: 60000 }, async () => {
  await use(1366);
  await fresh('first-send');
  const warning = `${inStep('first-send', '.bench-live [role=alert]')}[0]?.textContent`;
  assert.equal(await browser.run(warning), undefined);
  await browser.run("(() => { const set = Storage.prototype.setItem; Storage.prototype.setItem = function (key, value) { if (window.full && key === 'cinder-course') throw new DOMException('full', 'QuotaExceededError'); return set.call(this, key, value); }; window.full = true; })()");
  await write('first-send', '// your line goes here', '// a');
  await browser.until(`${warning}?.includes('can’t save your code')`, 4000);
  assert.match(await browser.run(`${view('first-send')}.text`), /\/\/ a\n/);
  // There is room again, and all of it is saved.
  await browser.run('window.full = false');
  await write('first-send', '// a', '// b');
  await browser.until(`${warning} === undefined`, 4000);
  assert.match((await saved()).first.project, /\/\/ b\n/);
});

test('a backtick in a wish stands in the text as it is', { skip, timeout: 60000 }, async () => {
  await use(1366);
  await fresh('first-if', { level: 'first', own: { from: 'a`b', to: 'c' } });
  assert.ok(await browser.run(`${inStep('first-if', '.step-text code')}.some((code) => code.textContent === 'https://example.com/a\`b/1')`));
});

test('code without a place for the new lines: the reader decides, and theirs is kept', { skip, timeout: 90000 }, async () => {
  const theirs = 'export default { their: "own way" }';
  for (const width of [1366, 390]) {
    await use(width);
    const touch = width === 390;
    await fresh('first-send', { level: 'first', first: { at: 'send', project: theirs, reached: ['name', 'credit'] } });
    const text = () => browser.run(`${inStep('first-send', LINES)}.map((line) => line.textContent.replace(/\\n$/, '')).join('\\n')`);
    assert.equal(await text(), theirs);
    await pressOn(button('first-send', 'Keep mine and show me'), touch);
    await browser.until(`${inStep('first-send', '.lost pre')}[0]?.textContent.includes('onBeforeMessageSend')`, 4000);
    assert.equal(await text(), theirs);
    assert.equal(await browser.run('document.documentElement.scrollWidth'), width);
    await pressOn(button('first-send', 'Start this step from our version'), touch);
    await browser.until(`!${inStep('first-send', '.lost')}.length`, 4000);
    assert.match(await text(), /your line goes here/);
    assert.deepEqual((await saved()).first.kept.send, [theirs]);
    await pressOn(button('first-send', 'Bring my code back'), touch);
    await browser.until(`!!${inStep('first-send', '.lost')}.length`, 4000);
    assert.equal(await text(), theirs);
  }
});

test('an idea gets its place, and starting over asks first', { skip, timeout: 120000 }, async () => {
  await use(1366);
  await fresh('some-feature');
  const id = 'some-feature';
  const text = () => browser.run(`${view(id)}.text`);
  await pressOn(button(id, 'A quiet night'));
  await browser.until(`/MESSAGE_CREATE.*\\n *\\/\\/ your idea goes here/.test(${view(id)}.text)`, 4000);
  await pressOn(button(id, 'How long is it?'));
  await browser.until(`/message\\(children.*\\n *\\/\\/ your idea goes here/.test(${view(id)}.text)`, 4000);
  assert.equal((await text()).split('your idea goes here').length, 2, 'only one place at a time');
  for (const name of ['Help me', 'Show me the building blocks']) await pressOn(button(id, name));
  for (const n of [0, 1]) {
    await pressOn(`${inStep(id, '.block-row button')}[${n}]`);
    await pressOn(button(id, 'Add it'));
    await wait(100);
  }
  await pressOn(button(id, 'Check'));
  await answer(id, true);
  const mine = await text();
  // "No" keeps all of it.
  for (const accept of [false, true]) {
    const asked = browser.run('window.confirm = (text) => ((window.askedFor = text), ' + accept + ')');
    await asked;
    await pressOn(`${inStep(id, '.step-bar button')}[0]`);
    assert.match(await browser.run('window.askedFor'), /deletes your code/);
    if (!accept) assert.equal(await text(), mine);
  }
  await browser.until("location.hash === '#some-plan'", 4000);
  const { some, own } = await saved();
  assert.deepEqual([some.project, some.done, own], [undefined, [], {}]);
});

test('no line of ours is wider than the box', { skip, timeout: 150000 }, async () => {
  // The longest line of the steps with the explanation beside the code, and of those with it below.
  const longest = {};
  for (const [level, { steps }] of Object.entries(levels)) {
    for (const [i, step] of steps.entries()) {
      if (step.quiet) continue;
      const start = startCode(level, i);
      const shown = step.show?.code ? shownCode(level, i, start) : start;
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
        const box = ${inStep(id, '.bench-live .code-box')}[0], number = getComputedStyle(box.querySelector('.cm-lineNumbers .cm-gutterElement')).width;
        const note = ${inStep(id, '.bench-live .line-note')}[0].getBoundingClientRect();
        return {
          room: box.clientWidth - parseFloat(number) - 14, letter: parseFloat(getComputedStyle(box.querySelector('.cm-scroller')).fontSize) * 0.62,
          beside: note.left >= box.getBoundingClientRect().right,
        };
      })()`);
      assert.equal(beside, place === 'beside', `${width} ${id}`);
      // The letters of the widest fallback font (Menlo, SF Mono) are a bit over 0.6 of their height wide.
      assert.ok(length * letter <= room, `${width}, ${id}: ${length} letters need ${length * letter} of ${room}`);
    }
  }
});

test('on a phone only the box scrolls, and the field and its copy stay together', { skip, timeout: 150000 }, async (t) => {
  plain = true;
  t.after(() => (plain = false));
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

for (const without of [true, false]) test(`Tab, Enter and undo, and the way out with the keyboard${without ? ', without the editor' : ''}`, { skip, timeout: 60000 }, async (t) => {
  plain = without;
  t.after(() => (plain = false));
  await use(1366);
  await browser.run('localStorage.clear()');
  await open('some-send');
  const id = 'some-send';
  const field = view(id);
  const line = (n) => browser.run(`${field}.text.split('\\n')[${n}]`);
  const [SHIFT, CONTROL] = [8, 2];
  await pressOn(`${inStep(id, LINES)}[0]`);
  const before = await browser.run(`${field}.text`);
  const first = before.split('\n')[0];
  await key('Tab', 9);
  assert.equal(await line(0), `    ${first}`);
  await key('Tab', 9, SHIFT);
  assert.equal(await line(0), first);
  await browser.run(`${field}.mark(0, ${before.split('\n').slice(0, 3).join('\n').length})`);
  await key('Tab', 9);
  assert.equal(await line(0), `    ${first}`);
  assert.equal(await browser.run(`${field}.text.split('\\n').slice(0, 3).filter(Boolean).every((one) => one.startsWith('    '))`), true);
  await key('z', 90, CONTROL, ['undo']);
  assert.equal(await browser.run(`${field}.text`), before, 'one undo takes all of it back');
  // After an opening bracket the next line begins further in, and the closing one stands below the first.
  await browser.run(`${field}.mark(0, 0)`);
  await key('Enter', 13);
  await browser.run(`${field}.mark(0, 0)`);
  await letters('if(1){');
  await key('Enter', 13);
  if (without) {
    assert.equal(await browser.run(`${field}.text.slice(0, 12)`), 'if(1){\n    \n');
    await key('}', 221);
    await browser.call('Input.dispatchKeyEvent', { type: 'char', key: '}', text: '}', unmodifiedText: '}' });
    assert.equal(await browser.run(`${field}.text.slice(0, 9)`), 'if(1){\n}\n');
  } else {
    // The editor has put the closing one in already.
    assert.equal(await browser.run(`${field}.text.slice(0, 14)`), 'if(1){\n    \n}\n');
    assert.deepEqual(await browser.run(`${field}.marked`), [11, 11]);
  }
  // The keyboard gets out: Escape, then Tab.
  assert.equal(await browser.run(`${field}.focused()`), true);
  await key('Escape', 27);
  await browser.until(`${inStep(id, '[role=status]')}.some((one) => one.textContent.includes('Tab leaves'))`, 4000);
  const text = await browser.run(`${field}.text`);
  await key('Tab', 9);
  assert.equal(await browser.run(`${field}.focused()`), false);
  assert.equal(await browser.run(`${field}.text`), text);
});

test('the practice Discord in the course: sent, edited, deleted, and the first step counts only the reader', { skip, timeout: 60000 }, async () => {
  await use(1366);
  await browser.run('localStorage.clear()');
  await open('first-start');
  const id = 'first-start';
  const newest = `${inStep(id, '.pd-log li')}.at(-1)`;
  await pressOn(button(id, 'Check'));
  await browser.until(`${inStep(id, '.answer:not(.good)')}[0]?.textContent.includes('Nothing was sent yet')`, 45000);
  await browser.until(`${button(id, 'Check')}.disabled === false`, 20000);
  await pressOn(`${inStep(id, '.pd-box textarea')}[0]`);
  await browser.call('Input.insertText', { text: 'hi o/' });
  await key('Enter', 13);
  await browser.until(`${newest}.querySelector('.pd-text')?.textContent === 'hi 👋'`, 8000);
  assert.equal(await browser.run(`${inStep(id, '.pd-people, .pd-servers, .pd-side, .pd-account')}.every((one) => one.checkVisibility())`), true, 'all of Discord is there');
  await pressOn(`${newest}.querySelector('.pd-text')`);
  await key('ArrowUp', 38);
  await pressOn(button(id, 'Check'));
  await browser.until(`!!${inStep(id, '.answer.good')}[0]`, 45000);
});

const OWN = `import definePlugin from "@utils/types";

export default definePlugin({
    name: "Mine",
    description: "Tries the editor.",
    authors: [{ name: "Ada", id: 0n }],
    onBeforeMessageSend(channelId, message) {
        
    },
});`;
const HOLE = OWN.indexOf('        \n') + 8;
const LIST = '.cm-tooltip-autocomplete [role=option]';
const entries = (id) => `${inStep(id, `${LIST} .cm-completionLabel`)}.map((one) => one.textContent)`;
async function writeOwn(id) {
  await browser.run(`${view(id)}.mark(0, ${view(id)}.text.length)`);
  await browser.call('Input.insertText', { text: OWN });
  await browser.run(`${view(id)}.mark(${HOLE}, ${HOLE})`);
}
async function letters(text) {
  for (const letter of text) await browser.call('Input.insertText', { text: letter });
}
const lineAt = (id) => browser.run(`${view(id)}.text.split('\\n')[7].trim()`);

test('the list of names: it opens while typing, and arrows, Enter, Tab and Escape do what they do elsewhere', { skip, timeout: 90000 }, async () => {
  await use(1366);
  await browser.call('Page.navigate', { url: `${server.address}/learn?empty` });
  await browser.until("!!document.querySelector('.question')");
  await browser.run('localStorage.clear()');
  await browser.call('Page.navigate', { url: 'about:blank' });
  await browser.until("location.href === 'about:blank'");
  asked.length = 0;
  const id = 'some-send';
  await browser.call('Page.navigate', { url: `${server.address}/learn?list` });
  await browser.until("!!document.querySelector('.question')");
  assert.ok(!asked.some((path) => path.includes('codeField')), 'nothing is fetched before an editor is in view');
  await open(id);
  assert.ok(asked.some((path) => path.includes('codeField')));
  await pressOn(`${inStep(id, LINES)}[0]`);
  await writeOwn(id);
  await letters('message.');
  await browser.until(`${entries(id)}.join() === 'content,author,id,channel_id'`, 4000);
  // The explanation stands beside its line, also in the middle of the code.
  await browser.until(`(() => {
    const line = ${inStep(id, '.cm-line.chosen')}[0]?.getBoundingClientRect(), note = ${inStep(id, '.bench-live .line-note')}[0].getBoundingClientRect();
    const code = ${inStep(id, '.code-box')}[0].getBoundingClientRect();
    return line && note.left > code.right && note.top <= line.top && note.bottom >= line.bottom && (note.top > code.top + 20 || note.height > code.height - 40);
  })()`, 4000);
  // For a screen reader: the field names its list and the entry that is chosen, and each entry has its sentence.
  const { role, names, active, said } = await browser.run(`(() => {
    const field = document.activeElement, list = document.getElementById(field.getAttribute('aria-controls'));
    const active = document.getElementById(field.getAttribute('aria-activedescendant'));
    return { role: [field.getAttribute('role'), field.getAttribute('aria-autocomplete'), list?.getAttribute('role')], names: field.getAttribute('aria-label'), active: active?.getAttribute('aria-selected'), said: active?.textContent };
  })()`);
  assert.deepEqual([role, names, active], [['textbox', 'list', 'listbox'], 'The code of your plugin', 'true']);
  assert.match(said, /^content.*The text of the message\.$/);
  await new Promise((done) => setTimeout(done, 120)); // a list that has only just opened takes no Enter
  await key('ArrowDown', 40);
  await key('Enter', 13);
  assert.equal(await lineAt(id), 'message.author');
  await letters('.');
  await browser.until(`${entries(id)}.join() === 'username,global_name,id'`, 4000);
  await new Promise((done) => setTimeout(done, 120));
  await key('Tab', 9);
  assert.equal(await lineAt(id), 'message.author.username', 'Tab takes the entry and moves no line');
  // Escape closes the list and nothing else. The next one lets the keyboard out.
  await letters('.');
  await browser.until(`${inStep(id, LIST)}.length > 5`, 4000);
  await key('Escape', 27);
  await browser.until(`!${inStep(id, LIST)}.length`, 4000);
  await key('Tab', 9);
  assert.equal(await browser.run(`${view(id)}.focused()`), true);
  // A name that has to be imported brings its import, and one undo takes both away.
  await writeOwn(id);
  await letters('showT');
  await browser.until(`${entries(id)}[0]?.startsWith('showToast(')`, 4000);
  await new Promise((done) => setTimeout(done, 120));
  await key('Enter', 13);
  const text = await browser.run(`${view(id)}.text`);
  assert.ok(text.includes('        showToast()\n') && text.includes('import { showToast } from "@webpack/common";'), text);
  assert.equal(await browser.run(`${view(id)}.marked[0]`), text.indexOf('showToast()') + 'showToast('.length);
  await key('z', 90, 2, ['undo']);
  assert.ok(!(await browser.run(`${view(id)}.text`)).includes('@webpack/common'));
  // Ctrl Space asks for the list where nothing is typed yet.
  await writeOwn(id);
  await key(' ', 32, 2);
  await browser.until(`${entries(id)}.includes('channelId')`, 4000);
  await key('Escape', 27);
});

test('a known name is explained, a mistake is underlined, and undo stays in its step', { skip, timeout: 90000 }, async () => {
  await use(1366);
  await browser.run('localStorage.clear()');
  const id = 'some-send';
  await open(id);
  await pressOn(`${inStep(id, LINES)}[0]`);
  const ours = await browser.run(`${view(id)}.text`);
  await writeOwn(id);
  await browser.run(`${view(id)}.mark(${OWN.indexOf('BeforeMessage')}, ${OWN.indexOf('BeforeMessage')})`);
  await browser.until(`${inStep(id, '.line-note .code-word')}[0]?.textContent.includes('Runs before one of your messages is sent')`, 4000);
  const spot = await browser.run(`(() => {
    const line = ${inStep(id, '.cm-line')}.find((one) => one.textContent.includes('onBefore'));
    line.scrollIntoView({ block: 'center', behavior: 'instant' });
    const { left, top, height } = line.getBoundingClientRect();
    return { x: left + 80, y: top + height / 2 };
  })()`);
  await browser.call('Input.dispatchMouseEvent', { type: 'mouseMoved', ...spot });
  await browser.until(`${inStep(id, '.cm-tooltip .code-word')}[0]?.textContent.includes('Runs before one of your messages is sent')`, 4000);
  await browser.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
  await browser.run(`${view(id)}.mark(${HOLE}, ${HOLE})`);
  await letters('message.content = ;');
  await browser.until(`${inStep(id, '.cm-lintRange-error')}.map((one) => one.textContent).join('').includes('message.content')`, 20000);
  assert.ok(await browser.run(`!!${inStep(id, '.trouble')}[0]?.textContent && !!${inStep(id, '.cm-gutterElement.wrong')}.length`));
  // To another step and back.
  const mine = await browser.run(`${view(id)}.text`);
  await browser.run("location.hash = '#some-setting'");
  await browser.until(`!!${inStep('some-setting', '.code-box.live')}[0]`, 8000);
  const next = await browser.run(`${view('some-setting')}.text`);
  await pressOn(`${inStep('some-setting', LINES)}[0]`);
  await key('z', 90, 2, ['undo']);
  assert.equal(await browser.run(`${view('some-setting')}.text`), next, 'nothing of another step comes in');
  await browser.run(`location.hash = '#${id}'`);
  await browser.until(`!!${inStep(id, '.code-box.live')}[0]`, 8000);
  assert.equal(await browser.run(`${view(id)}.text`), mine);
  await pressOn(`${inStep(id, LINES)}[0]`);
  for (let i = 0; i < 30; i++) await key('z', 90, 2, ['undo']);
  assert.equal(await browser.run(`${view(id)}.text`), ours, 'undo goes on where it was');
});

// The letter comes after the page has noted where the cursor is, and before React would draw the editor by itself.
test('a letter typed while the editor takes the place of the text field stays in order', { skip, timeout: 60000 }, async () => {
  await use(390);
  const id = 'some-send';
  await open(id);
  await browser.run(`(() => {
    const { get } = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'selectionEnd');
    Object.defineProperty(HTMLTextAreaElement.prototype, 'selectionEnd', { configurable: true, get() {
      const at = get.call(this);
      if (!window.swapped && document.activeElement === this) {
        window.swapped = { text: this.value, at };
        queueMicrotask(() => document.execCommand('insertText', false, 'm'));
      }
      return at;
    } });
  })()`);
  await pressOn(button(id, 'Change this line'), true);
  await browser.until(LOADED);
  await letters('essage.');
  const { text, at } = await browser.run('window.swapped');
  assert.equal(await browser.run(`${view(id)}.text`), `${text.slice(0, at)}message.${text.slice(at)}`);
});

test('the line with the cursor is explained, also when it moved while the editor takes the place of the text field', { skip, timeout: 60000 }, async () => {
  await use(390);
  const id = 'some-send';
  await open(id);
  const chosen = `${inStep(id, LINES)}.findIndex((line) => line.classList.contains('chosen'))`;
  assert.ok((await browser.run(chosen)) > 0);
  // The page reads the place of the cursor outside of any event only when the editor comes.
  await browser.run(`(() => {
    const { get } = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'selectionStart');
    Object.defineProperty(HTMLTextAreaElement.prototype, 'selectionStart', { configurable: true, get() {
      if (!window.event && !window.moved && document.activeElement === this) {
        window.moved = true;
        this.setSelectionRange(0, 0);
      }
      return get.call(this);
    } });
  })()`);
  await pressOn(button(id, 'Change this line'), true);
  await browser.until(LOADED);
  assert.equal(await browser.run('window.moved'), true);
  await browser.until(`${chosen} === 0`, 4000);
});

test('the list on a phone', { skip, timeout: 60000 }, async () => {
  await use(390);
  await browser.run('localStorage.clear()');
  const id = 'some-send';
  await open(id);
  await pressOn(button(id, 'Change this line'), true);
  await browser.until(LOADED);
  await writeOwn(id);
  await letters('message.');
  await browser.until(`${inStep(id, LIST)}.length === 4`, 4000);
  const { left, right, width } = await browser.run(`(() => { const { left, right } = ${inStep(id, '.cm-tooltip-autocomplete')}[0].getBoundingClientRect(); return { left, right, width: document.documentElement.scrollWidth }; })()`);
  assert.ok(left >= 0 && right <= 390 && width === 390, JSON.stringify([left, right, width]));
  await new Promise((done) => setTimeout(done, 120));
  await pressOn(`${inStep(id, LIST)}[1]`, true);
  await browser.until(`${view(id)}.text.includes('message.author\\n')`, 4000);
  assert.equal(await browser.run(`${view(id)}.focused()`), true, 'the keyboard stays');
});
