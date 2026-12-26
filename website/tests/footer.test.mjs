// The footer as people see it: whatever the width, no link may lie over another one, stand beside a text or be cut off.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { browserPath, openBrowser, serve } from './browser.mjs';

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
let skip = false;
if (!process.env.CI && !browserPath) skip = 'no Chrome or Edge here';
if (!process.env.CI && !existsSync(here('../node_modules/react-dom'))) skip = 'needs "npm ci" in website';

async function footer() {
  const esbuild = createRequire(here('../../runtime/tools/package.json'))('esbuild');
  const { outputFiles } = await esbuild.build({
    stdin: {
      contents: `import { createRoot } from 'react-dom/client'; import Footer from './components/Footer.tsx';
        createRoot(document.getElementById('page')).render(<Footer />);`,
      resolveDir: here('..'),
      loader: 'jsx',
    },
    bundle: true,
    write: false,
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"', 'process.env': '{}' },
    logLevel: 'error',
  });
  return outputFiles[0].text;
}

// Runs in the page.
function problems() {
  const found = [];
  const box = (node) => node.getBoundingClientRect();
  const cross = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
  const links = [...document.querySelectorAll('footer li a, footer .brand')];
  const texts = [...document.querySelectorAll('footer p, footer h2')];
  for (const [i, link] of links.entries()) {
    const at = box(link);
    if (at.left < 0 || at.right > innerWidth || link.scrollWidth > link.clientWidth + 1) found.push(`${link.innerText} is cut off`);
    if (at.height < 44 || at.width < 44) found.push(`${link.innerText} is hard to tap`);
    for (const other of [...links.slice(i + 1), ...texts]) if (cross(at, box(other))) found.push(`${link.innerText} lies over ${other.innerText}`);
  }
  // Every link begins right below its heading, short ones too.
  for (const link of document.querySelectorAll('.footer-links li a')) {
    const words = document.createRange();
    words.selectNodeContents(link);
    if (Math.abs(box(words).left - box(link.closest('ul').previousElementSibling).left) > 1) found.push(`${link.innerText} is not in line`);
  }
  // A paragraph may stand beside the whole block of links, as the disclaimer does, but never inside of it.
  const block = box(document.querySelector('.footer-links'));
  for (const text of document.querySelectorAll('footer p')) if (cross(block, box(text))) found.push(`${text.innerText} stands among the links`);
  const last = box(document.querySelector('.official'));
  if (last.top < block.bottom || last.width < box(document.querySelector('footer .rail')).width - 1) found.push('the last line needs the full width');
  // One line of text is as high as the page's own lines.
  const { lineHeight, fontSize } = getComputedStyle(document.querySelector('.official'));
  if (last.height % parseFloat(lineHeight) > 1 && parseFloat(lineHeight) - (last.height % parseFloat(lineHeight)) > 1) found.push(`uneven lines: ${last.height} px`);
  if (parseFloat(lineHeight) > 1.7 * parseFloat(fontSize)) found.push('too much space between the lines');
  if (document.documentElement.scrollWidth > innerWidth) found.push('the page is too wide');
  return found;
}

test('the footer has room for every link', { skip, timeout: 120000 }, async (t) => {
  const files = {
    '/': ['text/html', '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/night.css"><div id="page"></div><script src="/page.js"></script>'],
    '/night.css': ['text/css', readFileSync(here('../static/night.css'), 'utf8')],
    '/page.js': ['text/javascript', await footer()],
    '/static/spark.svg': ['image/svg+xml', readFileSync(here('../static/spark.svg'), 'utf8')],
  };
  const server = await serve((path) => files[path]);
  const browser = await openBrowser('--hide-scrollbars');
  t.after(async () => (await browser.close(), server.close()));
  await browser.call('Page.navigate', { url: server.address });
  await browser.until("!!document.querySelector('footer .official') && document.styleSheets.length === 1");
  assert.ok((await browser.run("document.querySelectorAll('.footer-links a').length")) >= 9);
  const check = async (what) => {
    for (const width of [360, 768, 1024, 1300, 1920]) {
      await browser.call('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 });
      assert.deepEqual(await browser.run(`(${problems})()`), [], `${what}, ${width} px`);
    }
  };
  await check('as it is');
  // More links and another group later on.
  await browser.run(`(() => {
    const [group] = document.querySelectorAll('.footer-links > div');
    for (const name of ['Something new', 'One more page for everybody']) group.querySelector('ul').insertAdjacentHTML('beforeend', '<li><a href="/">' + name + '</a></li>');
    group.parentElement.append(group.cloneNode(true));
  })()`);
  await check('with more links');
  // The check itself notices the old mistake: a paragraph among the links.
  await browser.run("document.querySelector('.footer-links').prepend(document.querySelector('.official'))");
  assert.notDeepEqual(await browser.run(`(${problems})()`), []);
});
