// A small driver for Chrome or Edge without a window, for tests that need a real browser. It uses only what Node has.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PLACES = [
  process.env.CHROME_BIN,
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
];
export const browserPath = PLACES.find((path) => path && existsSync(path));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function remove(folder) {
  try {
    rmSync(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  } catch {
    // Windows can still hold a file for a moment. The folder is in the temporary one.
  }
}

// Starts a browser with a new profile, and once more if it gives no port in time: the first start on a new computer can take
// very long. One that failed is ended, because a test file waits for what it has started. `args` gets the profile's folder.
export async function startBrowser(path, args, ms = 45000) {
  const said = [];
  for (let attempt = 1; attempt <= 2; attempt++) {
    const folder = mkdtempSync(join(tmpdir(), 'cinder-browser-'));
    const errors = join(folder, 'errors.txt');
    const file = openSync(errors, 'w');
    const child = spawn(path, args(folder), { stdio: ['ignore', 'ignore', file] });
    closeSync(file);
    let broken;
    child.once('error', (error) => (broken = error.message));
    child.once('exit', (code, signal) => (broken ??= code || signal ? `it ended with ${signal ?? code}` : undefined));
    const place = join(folder, 'DevToolsActivePort');
    for (const end = Date.now() + ms; Date.now() < end && !broken; await sleep(100)) {
      const port = existsSync(place) && readFileSync(place, 'utf8').split('\n')[0];
      if (port) return { child, folder, port };
    }
    said.push(`${attempt}: ${broken ?? `no port after ${ms / 1000} s`}\n${readFileSync(errors, 'utf8').trim().slice(-1500)}`);
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      const gone = once(child, 'exit');
      child.kill('SIGKILL');
      await Promise.race([gone, sleep(5000)]);
    }
    child.unref();
    remove(folder);
  }
  throw Error(`The browser did not start\n${said.join('\n')}`);
}

export async function openBrowser(...more) {
  const { child, folder, port } = await startBrowser(browserPath, (folder) => {
    const args = ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${folder}`, '--no-first-run', '--disable-gpu', '--disable-extensions'];
    if (process.env.CI) args.push('--no-sandbox'); // the runner doesn't let it make its own process sandbox
    return [...args, ...more, 'about:blank'];
  });
  const [tab] = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).filter(({ type }) => type === 'page');
  const socket = new WebSocket(tab.webSocketDebuggerUrl);
  await once(socket, 'open');
  let count = 0;
  const waiting = new Map();
  socket.onmessage = ({ data }) => {
    const { id, result, error } = JSON.parse(data);
    waiting.get(id)?.(error ? Promise.reject(Error(error.message)) : result);
    waiting.delete(id);
  };
  socket.onclose = () => waiting.forEach((resolve) => resolve(Promise.reject(Error('The browser is gone'))));
  const call = (method, params = {}) =>
    new Promise((resolve, reject) => {
      // A browser that has got stuck gives no answer at all. The test has to say so and go on.
      const late = setTimeout(() => reject(Error(`The browser gave no answer to ${method} for a minute`)), 60000);
      waiting.set(++count, (answer) => (clearTimeout(late), resolve(answer)));
      socket.send(JSON.stringify({ id: count, method, params }));
    });
  async function run(expression) {
    const { result, exceptionDetails } = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }
  async function until(expression, ms = 15000) {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (await run(expression)) return;
    throw Error(`Waited too long for ${expression}`);
  }
  async function close() {
    const gone = once(child, 'exit');
    call('Browser.close').catch(() => {});
    await Promise.race([gone, sleep(5000)]);
    if (child.exitCode === null) child.kill();
    remove(folder);
  }
  // Whether things move is a setting of the computer. Here everything moves, on every computer, as for most readers.
  await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  return { call, run, until, close };
}

// Serves files on this computer only, with the rules that our server sends with every page.
export async function serve(answer) {
  const server = createServer(async (request, response) => {
    const [type, body] = (await answer(new URL(request.url, 'http://local').pathname)) ?? [];
    response.writeHead(body === undefined ? 404 : 200, {
      'Content-Type': type ?? 'text/plain',
      'Content-Security-Policy': "frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Access-Control-Allow-Origin': '*',
    });
    response.end(body);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { address: `http://127.0.0.1:${server.address().port}`, close: () => (server.closeAllConnections(), server.close()) };
}
