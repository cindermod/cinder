// How the tests start their browser. Node itself plays the browser here.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';
import { startBrowser } from './browser.mjs';

const alive = (pid) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
const play = (code) => ['-e', code];
const PORT = "require('node:fs').writeFileSync(require('node:path').join(process.argv[1], 'DevToolsActivePort'), '1234\\n/x'); setInterval(() => {}, 1000)";

test('a browser that fails once is started again with a new profile', { timeout: 60000 }, async () => {
  const folders = [];
  const { child, folder, port } = await startBrowser(process.execPath, (folder) => (folders.push(folder) === 1 ? play('process.exit(3)') : [...play(PORT), folder]), 20000);
  try {
    assert.equal(port, '1234');
    assert.equal(folders.length, 2);
    assert.equal(folder, folders[1]);
    assert.ok(!existsSync(folders[0]));
  } finally {
    child.kill('SIGKILL');
  }
});

test('a browser that never starts is ended, and the error has its own words', { timeout: 60000 }, async () => {
  const pids = [];
  const stuck = 'console.error("no room, pid " + process.pid + "."); setInterval(() => {}, 1000)';
  await assert.rejects(startBrowser(process.execPath, () => play(stuck), 3000), ({ message }) => {
    pids.push(...[...message.matchAll(/no room, pid (\d+)\./g)].map(([, pid]) => Number(pid)));
    return message.startsWith('The browser did not start\n1: no port after 3 s') && message.includes('2: no port after 3 s');
  });
  assert.equal(pids.length, 2);
  assert.ok(!pids.some(alive));
});

test('a browser that breaks at once is not waited for', { timeout: 60000 }, async () => {
  const from = Date.now();
  await assert.rejects(startBrowser(process.execPath, () => play('console.error("a library is missing"); process.exit(127)'), 45000), /it ended with 127\na library is missing/);
  assert.ok(Date.now() - from < 30000);
});
