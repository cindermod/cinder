// The question on the install and home pages: nothing is chosen for the reader, and without scripts both ways show.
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

let browser, server;
before(async () => {
  if (skip) return;
  const esbuild = createRequire(here('../../runtime/tools/package.json'))('esbuild');
  const made = await esbuild.build({
    stdin: {
      contents: `import { renderToStaticMarkup } from 'react-dom/server'; import HaveApp from './components/HaveApp.tsx';
        import PowerShellCommand from './components/PowerShellCommand.tsx';
        export default renderToStaticMarkup(<HaveApp name="app" yes="yes" no="no"><p>installer</p><PowerShellCommand /></HaveApp>);`,
      resolveDir: here('..'),
      loader: 'tsx',
    },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    jsx: 'automatic',
    logLevel: 'error',
  });
  const page = { exports: {} };
  new Function('module', 'exports', 'require', made.outputFiles[0].text)(page, page.exports, createRequire(import.meta.url));
  const html = `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/night.css"><main class="setup">${page.exports.default}</main>`;
  const files = { '/': ['text/html', html], '/night.css': ['text/css', readFileSync(here('../static/night.css'), 'utf8')] };
  server = await serve((path) => files[path]);
  browser = await openBrowser();
});
after(async () => {
  await browser?.close();
  server?.close();
});

const open = async () => {
  await browser.call('Page.navigate', { url: server.address });
  await browser.until('!!document.querySelector(".asks") && getComputedStyle(document.body).margin === "0px"');
};
const shown = () => browser.run('[...document.querySelectorAll(".asks > label, .asks > div, .asks-heading")].filter((one) => one.checkVisibility()).map((one) => one.htmlFor || one.className)');

test('nothing is chosen until the reader answers', { skip }, async () => {
  await open();
  assert.deepEqual(await shown(), ['yes', 'no']);
  await browser.run('document.querySelector("label[for=yes]").click()');
  assert.deepEqual(await shown(), ['yes', 'no', 'method-main']);
  assert.match(await browser.run('document.querySelector(".method-main").innerText'), /installer/);
  await browser.run('document.querySelector("label[for=no]").click()');
  assert.deepEqual(await shown(), ['yes', 'no', 'method-alt']);
  assert.match(await browser.run('document.querySelector(".method-alt").innerText'), /install\.ps1[^]*Copy button/);
  const [yes, no] = await browser.run('[...document.querySelectorAll(".asks > label")].map((one) => one.offsetWidth)');
  assert.equal(yes, no);
});

test('without scripts both ways are there with their headings', { skip }, async () => {
  await browser.call('Emulation.setScriptExecutionDisabled', { value: true });
  await open();
  assert.deepEqual(await shown(), ['method-main', 'asks-heading', 'method-alt', 'asks-heading']);
  const command = await browser.run('document.querySelector(".method-alt").innerText');
  assert.match(command, /install\.ps1[^]*You can read the install script first/);
  assert.doesNotMatch(command, /Copy button/);
});
