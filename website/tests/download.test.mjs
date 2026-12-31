// The download card on the install page in a real browser, with real files: a wrong file must never look like the right one.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before, beforeEach } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkFile, sizeText } from '../components/fileCheck.mjs';
import { browserPath, openBrowser, serve } from './browser.mjs';

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const NAME = 'CinderInstaller-windows-x86_64.exe';
const original = Buffer.alloc(300000, 'cinder');
const changed = Buffer.from(original);
changed[150000] ^= 1;
const wanted = { name: NAME, size: original.length, sha256: createHash('sha256').update(original).digest('hex') };

test('only the original file is good news', async () => {
  const say = (data, name = NAME) => checkFile(new File([data], name), wanted);
  assert.equal(await say(original), 'original');
  assert.equal(await say(original, 'setup.exe'), 'original');
  assert.equal(await say(changed), 'different');
  assert.equal(await say(original.subarray(0, -1)), 'different');
  assert.equal(await say('', 'CinderInstaller-windows-x86_64 (1).exe.crdownload'), 'different');
  assert.equal(await say(changed, 'setup.exe'), 'different');
  assert.equal(await say('photo', 'holiday.jpg'), 'other');
  const broken = { name: NAME, size: wanted.size, arrayBuffer: () => Promise.reject(Error('gone')) };
  assert.equal(await checkFile(broken, wanted), 'unreadable');
  const huge = { name: NAME, size: 2 ** 40, arrayBuffer: () => assert.fail('read it') };
  assert.equal(await checkFile(huge, wanted), 'different');
});

test('sizes are the ones that Windows shows', () => assert.equal(sizeText(26089984), '24.9\u00a0MB'));

let skip = false;
if (!process.env.CI && !browserPath) skip = 'no Chrome or Edge here';
if (!process.env.CI && !existsSync(here('../node_modules/react-dom'))) skip = 'needs "npm ci" in website';

let browser, server, folder, page;
const paths = {};
before(async () => {
  if (skip) return;
  const esbuild = createRequire(here('../../runtime/tools/package.json'))('esbuild');
  const made = await esbuild.build({
    stdin: {
      contents: `import { hydrateRoot } from 'react-dom/client'; import { renderToString } from 'react-dom/server.browser';
        import Download from './components/Download.tsx';
        const card = <Download version="1.2.3" address="https://example.org/dl/1.2.3/${NAME}" size={${wanted.size}} sha256="${wanted.sha256}" page="https://example.org/releases/tag/v1.2.3" />;
        const main = document.getElementById('main');
        main.innerHTML = window.plain = renderToString(card);
        if (location.pathname !== '/plain') hydrateRoot(main, card);`,
      resolveDir: here('..'),
      loader: 'tsx',
    },
    bundle: true,
    write: false,
    format: 'esm',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    logLevel: 'error',
  });
  folder = mkdtempSync(join(tmpdir(), 'cinder-download-'));
  for (const [key, name, data] of [
    ['good', NAME, original],
    ['bad', 'CinderInstaller-windows-x86_64 (1).exe', changed],
    ['photo', 'holiday.jpg', 'photo'],
    ['sameSize', 'notes.txt', changed],
    ['backup', NAME + '.backup', 'saved'],
  ])
    writeFileSync((paths[key] = join(folder, name)), data);
  const html = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/night.css"><main class="inner rail setup"><section class="setup-guide"><div><ol><li id="main"></li></ol></div></section></main><script type="module" src="/page.js"></script>';
  page = {
    '/': ['text/html', html],
    '/plain': ['text/html', html],
    '/page.js': ['text/javascript', made.outputFiles[0].text],
    '/night.css': ['text/css', readFileSync(here('../static/night.css'), 'utf8')],
    '/static/spark.svg': ['image/svg+xml', readFileSync(here('../static/spark.svg'), 'utf8')],
  };
  server = await serve((path) => page[path]);
  browser = await openBrowser();
});
after(async () => {
  await browser?.close();
  server?.close();
  if (folder) rmSync(folder, { recursive: true, force: true });
});

async function open(path = '/', ready = '!document.querySelector(".download-check").hidden') {
  await browser.call('Page.navigate', { url: server.address + path });
  await browser.until(`location.pathname === ${JSON.stringify(path)} && !!document.querySelector('.download') && ${ready}`);
}
beforeEach(() => (skip ? undefined : open()));

const result = 'document.querySelector(".download-result")';
async function pick(...files) {
  const { result: field } = await browser.call('Runtime.evaluate', { expression: 'document.querySelector(".download input")' });
  await browser.call('DOM.setFileInputFiles', { files, objectId: field.objectId });
}
const said = async (state) => {
  await browser.until(`${result}.dataset.result === ${JSON.stringify(state)}`);
  return browser.run(`${result}.innerText`);
};

test('the picked file is checked', { skip }, async () => {
  await pick(paths.good);
  assert.match(await said('original'), /This is the original installer/);
  await pick(paths.bad);
  const bad = await said('different');
  assert.match(bad, /This file is different\./);
  assert.ok(bad.includes('Choose ' + NAME + ' or download a new copy.'));
  assert.doesNotMatch(bad, /delete/i);
  assert.match(bad, /\(1\)\.exe/);
  assert.doesNotMatch(bad, /original/);
  for (const file of [paths.sameSize, paths.backup]) {
    await pick(paths.good);
    await said('original');
    await pick(file);
    const message = await said('different');
    assert.doesNotMatch(message, /delete|original/i);
    assert.ok(message.includes(NAME));
  }
  await pick(paths.photo);
  assert.doesNotMatch(await said('other'), /[Dd]elete|original/);
  await pick(paths.good);
  await said('original');
});

test('a file can be dropped on the card', { skip }, async () => {
  const drop = async (...files) => {
    // Smooth scrolling can move the card between drag events. A result can also change its height.
    const box = await browser.run(`(() => {
      const card = document.querySelector(".download");
      card.scrollIntoView({ behavior: "instant", block: "start" });
      const { x, y } = card.getBoundingClientRect();
      return { x: x + 30, y: y + 30 };
    })()`);
    for (const type of ['dragEnter', 'dragOver', 'drop'])
      await browser.call('Input.dispatchDragEvent', { type, ...box, data: { items: [], files, dragOperationsMask: 1 } });
  };
  await drop(paths.bad);
  await said('different');
  await drop(paths.good);
  await said('original');
  await drop(paths.good, paths.bad);
  await said('several');
  assert.equal(await browser.run('document.querySelector(".download").hasAttribute("data-over")'), false);
});

test('a slow answer about an earlier file is dropped', { skip }, async () => {
  await browser.run(`{ const digest = crypto.subtle.digest.bind(crypto.subtle); let first = true;
    crypto.subtle.digest = async (...given) => { const answer = await digest(...given); if (first) { first = false; await new Promise((go) => (window.go = go)); window.late = true; } return answer; } }`);
  await pick(paths.good);
  assert.match(await said('checking'), /Checking\.\.\./);
  await browser.until('!!window.go');
  await pick(paths.bad);
  await said('different');
  await browser.run('window.go(), new Promise((done) => setTimeout(done, 200))');
  assert.equal(await browser.run(`${result}.dataset.result`), 'different');
});

test('without scripts there is the download and the checksum, but no check', { skip }, async () => {
  await open('/plain', 'true');
  const card = await browser.run('document.querySelector(".download").innerText');
  assert.ok(card.includes(wanted.sha256) && card.includes('Check it yourself with PowerShell'));
  assert.doesNotMatch(card, /Check your download|Choose the file/);
  assert.equal(await browser.run('document.querySelector(".download .big-button").href'), `https://example.org/dl/1.2.3/${NAME}`);
});

test('one click on a command or checksum selects all of it', { skip }, async () => {
  const at = await browser.run('(() => { const code = document.querySelector(".download-sum code"); code.scrollIntoView({ block: "center" }); const { x, y } = code.getBoundingClientRect(); return { x: x + 60, y: y + 20 } })()');
  for (const type of ['mousePressed', 'mouseReleased']) await browser.call('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
  assert.equal(await browser.run('getSelection().toString()'), wanted.sha256);
});

test('it fits on a phone and works with the keyboard', { skip }, async () => {
  await browser.call('Emulation.setDeviceMetricsOverride', { width: 360, height: 780, deviceScaleFactor: 1, mobile: true });
  try {
    await open();
    assert.ok(await browser.run('document.documentElement.scrollWidth <= 360'));
    const seen = [];
    for (let i = 0; i < 5; i++) {
      for (const type of ['keyDown', 'keyUp']) await browser.call('Input.dispatchKeyEvent', { type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
      seen.push(await browser.run('document.activeElement.type === "file" ? "file" : document.activeElement.tagName'));
    }
    assert.deepEqual(seen, ['A', 'A', 'BUTTON', 'file', 'SUMMARY']);
    assert.notEqual(await browser.run('(document.querySelector(".download input").focus(), getComputedStyle(document.querySelector(".download-check label")).outlineStyle)'), 'none');
  } finally {
    await browser.call('Emulation.clearDeviceMetricsOverride');
  }
});
