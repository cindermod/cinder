// The runner of the tests: the same engine in a thread of Node, with the same questions and answers as in the browser.
import { Worker } from 'node:worker_threads';
import { LIMIT } from './frame.mjs';
import { asks, plain } from './runner.mjs';

const SHIM = `const { parentPort } = require('node:worker_threads');
globalThis.postMessage = (data) => parentPort.postMessage(data);
parentPort.on('message', (data) => globalThis.onmessage({ data }));\n`;

export function createRunner(engine) {
  let worker, answered;
  let count = 0;
  const next = (ms, kind) =>
    new Promise((resolve) => {
      const timer = setTimeout(() => {
        close();
        resolve({ error: { kind } });
      }, ms);
      answered = (data) => {
        clearTimeout(timer);
        resolve(data);
      };
    });
  function close() {
    worker?.terminate();
    worker = null;
  }
  async function ask(type, more) {
    if (!worker) return { error: { kind: 'stopped' } };
    const answer = next(LIMIT, 'stopped');
    worker.postMessage({ id: ++count, type, ...more });
    return plain(await answer);
  }
  const all = asks(ask);
  return {
    ...all,
    async load(code, values) {
      close();
      worker = new Worker(SHIM + engine, { eval: true });
      worker.on('message', (data) => answered(data));
      await next(15000, 'slow start');
      return all.load(code, values);
    },
    close,
  };
}
