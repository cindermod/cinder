// Exercise the home and install pickers together, and search the words shown in the directory.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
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
      contents: `import { createRoot } from 'react-dom/client';
        import GetCinder from './components/GetCinder';
        import PlatformPicker from './components/PlatformPicker';
        import Platforms from './components/Platforms';
        import Directory from './components/Directory';
        const records = [
          ['Echo', 'Original words', ['A', 'B', 'C'], []],
          ['Plain', 'Another plugin', ['B', 'C', 'A'], []],
        ];
        const install = <PlatformPicker>
          <p id="device-hint" /><Platforms />
          <section id="windows" /><section id="mac" /><section id="linux" />
        </PlatformPicker>;
        const library = <Directory records={records} said={{}} date="today" />;
        createRoot(document.querySelector('main')).render(
          location.pathname === '/install' ? install : location.pathname === '/library' ? library : <GetCinder />
        );`,
      resolveDir: here('..'),
      loader: 'tsx',
    },
    bundle: true,
    write: false,
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    logLevel: 'error',
    plugins: [{
      name: 'directory-data',
      setup(build) {
        build.onResolve({ filter: /^\.\/Site$|^\.\.\/generated\/authors\.json$/ }, ({ path }) => ({ path, namespace: 'sample' }));
        build.onLoad({ filter: /.*/, namespace: 'sample' }, ({ path }) => ({
          resolveDir: here('..'),
          contents: path === './Site'
            ? `import { useState } from 'react';
               export function useSite() {
                 const [text, setText] = useState('New wording');
                 window.changeNote = setText;
                 return { hiddenPlugins: [], pluginNotes: { Echo: text }, authors: 'loading' };
               }`
            : 'export default {};',
        }));
      },
    }],
  });
  const html = '<!doctype html><meta charset="utf-8"><main></main><script src="/page.js"></script>';
  server = await serve((path) => path === '/page.js' ? ['text/javascript', made.outputFiles[0].text] : ['text/html', html]);
  browser = await openBrowser();
});
after(async () => {
  await browser?.close();
  server?.close();
});

test('the full guide opens on the system selected on the home page', { skip }, async () => {
  for (const id of ['windows', 'mac', 'linux']) {
    await browser.call('Page.navigate', { url: server.address + '/#get-linux' });
    await browser.until('!!document.querySelector("#pick-get-linux[aria-current]")');
    await browser.run(`document.querySelector('#pick-get-${id}').click()`);
    assert.equal(await browser.run('document.querySelector(".get-more a").hash'), '#' + id);
    await browser.run('document.querySelector(".get-more a").click()');
    await browser.until(`location.pathname === '/install' && !!document.querySelector('#pick-${id}[aria-current]')`);
    assert.deepEqual(await browser.run('[...document.querySelectorAll("section:not([hidden])")].map(s => s.id)'), [id]);
  }
});

test('the visible description replaces the old one in search', { skip }, async () => {
  await browser.call('Page.navigate', { url: server.address + '/library' });
  await browser.until('document.querySelector("#Echo p")?.textContent === "New wording"');
  for (const [query, result] of [['echo', ['Echo']], ['original', []], ['another', ['Plain']], ['  NEW Word  ', ['Echo']]]) {
    await browser.run(`(() => {
      const field = document.getElementById('query');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, ${JSON.stringify(query)});
      field.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await browser.until(`document.querySelector('#matches').textContent.startsWith('${result.length} ')`);
    assert.deepEqual(await browser.run('[...document.querySelectorAll(".entries > li")].map(e => e.id)'), result);
  }
  // A published note changes while the same query remains in the field.
  await browser.run("window.changeNote('Updated copy')");
  await browser.until("!!document.querySelector('#none')");
  assert.equal(await browser.run("document.querySelector('#query').value"), '  NEW Word  ');
  await browser.run("window.changeNote('More new words')");
  await browser.until("document.querySelector('#Echo p')?.textContent === 'More new words'");
  assert.equal(await browser.run("document.querySelector('#matches').textContent"), '1 plugin');
});
