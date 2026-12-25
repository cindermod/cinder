// The page reads what a reader types and what their plugin sends back. No text may keep it busy: a pattern with two ways to read
// the same letters can take longer than anybody waits.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { isBig, readMessage } from '../components/practice.mjs';

const at = (path) => JSON.stringify(new URL(path, import.meta.url).href);
// Pieces that the patterns look for, alone and in pairs, many times over, with an end that fits none of them. The times come from
// a thread that can be ended, because a slow pattern can't be stopped from outside.
const WORK = `
const { parentPort } = require('node:worker_threads');
(async () => {
  const { isBig, readMessage, titleOf } = await import(${at('../components/practice.mjs')});
  const { levels, isCloser, newLines, startOf, stepAt, troubleText } = await import(${at('../course/course.mjs')});
  const { getText, ownIn, putBlock, setText } = await import(${at('../course/edit.mjs')});
  const { about, wordsOf } = await import(${at('../course/explain.mjs')});
  const { meaning, offers } = await import(${at('../course/offers.mjs')});
  const { places } = await import(${at('../course/source.mjs')});
  const { enter, indent } = await import(${at('../course/typing.mjs')});
  const { nameProblem } = await import(${at('../course/wants.mjs')});
  const { creditProblem } = await import(${at('../course/steps/credit.mjs')});
  const names = { modules: { '@utils/types': [] }, members: {}, fields: [], item: [], option: [], events: [], menus: [], types: [] };
  const first = levels.first.steps[1];
  const steps = Object.entries(levels).flatMap(([level, { steps }]) => steps.map((step, i) => [level, i, step])).filter(([, , step]) => !step.quiet);
  const message = { isBig, readMessage, titleOf, troubleText: (text) => troubleText({ kind: 'syntax', text }) + troubleText({ kind: 'threw', text }), stepAt, nameProblem };
  const code = {
    places, getText: (text) => ['name', 'description', 'author'].map((name) => getText(text, name)), setText: (text) => getText(text, 'name') !== null && setText(text, 'name', 'x'),
    offers: (text) => offers(text, text.length, names, true), meaning: (text) => meaning(text, text.length - 1, names),
    about: (text) => about('first', first, text.split('\\n'), 0), wordsOf, isCloser, newLines: (text) => newLines(first, text),
    enter: (text) => enter(text, text.length, text.length), indent: (text) => indent(text, 0, text.length, true),
    steps: (text) => steps.map(([level, i, step]) => [
      !step.aside && startOf(level, i, { project: text, reached: [step.id] }),
      step.show?.code && (step.ideas ?? [undefined]).map((idea) => step.show.code(text, levels[level].words, idea)), step.slot && putBlock(step, text, null, ['x']),
      step.isNew?.(text),
    ]),
  };
  parentPort.on('message', ({ kind, text }) => {
    for (const [name, run] of Object.entries(kind === 'code' ? code : message)) {
      parentPort.postMessage({ name });
      const start = performance.now();
      run(text);
      parentPort.postMessage({ name, took: performance.now() - start });
    }
    parentPort.postMessage({ done: true });
  });
})();`;

const worst = [];
async function measure(jobs, limit) {
  let worker, name, finish, timer;
  const begin = () => {
    worker = new Worker(WORK, { eval: true });
    worker.on('message', (answer) => {
      clearTimeout(timer);
      if (answer.done) return finish();
      name = answer.name;
      if (answer.took === undefined) timer = setTimeout(() => finish(limit), limit);
      else worst.push([Math.round(answer.took), name]);
    });
    worker.on('error', (error) => finish(error));
  };
  const slow = [];
  begin();
  for (const job of jobs) {
    const bad = await new Promise((done) => {
      finish = done;
      worker.postMessage(job);
    });
    if (bad instanceof Error) throw bad;
    if (!bad) continue;
    slow.push(`${name}: ${JSON.stringify(job.text.slice(0, 40))} … ${JSON.stringify(job.text.slice(-12))}, ${job.text.length} letters`);
    await worker.terminate();
    begin();
  }
  await worker.terminate();
  return slow;
}

// Pairs of pieces, repeated until the text is `size` letters long.
function* jobs(kind, size, heads, pieces, ends) {
  for (const head of heads)
    for (const one of pieces)
      for (const two of ['', ...pieces])
        for (const end of ends) yield { kind, text: head + (one + two).repeat(size).slice(0, size) + end };
}

test('emoji with spaces and a word at the end are read at once', async () => {
  const slow = await measure([{ kind: 'message', text: `${'👍  '.repeat(26)}hi` }, { kind: 'message', text: `${':a:  '.repeat(26)}hi` }], 2000);
  assert.deepEqual(slow, []);
  assert.ok(isBig('  👍  :tada: ❤️ ') && isBig('👍'.repeat(27)) && !isBig('👍'.repeat(28)) && !isBig(`${'👍  '.repeat(26)}hi`));
  assert.deepEqual(readMessage('👍  hi'), ['👍  hi']);
});

test('no message and no name keeps the page busy', { timeout: 600000 }, async () => {
  const pieces = [' ', '\n', 'a', 'A', '1', ':', ':a', ':a:', '👍', '👍  ', '*', '**', '_', '__', '~~', '\u0060', '\u0060\u0060\u0060', 'http://', '@', '.', '"', "'", '<', '#1'];
  assert.deepEqual(await measure(jobs('message', 2000, [''], pieces, ['', 'hi', '\n!']), 1500), []);
});

test('no code keeps the page busy', { timeout: 900000 }, async () => {
  const heads = ['', 'definePlugin({\n', '        message.content = ', '                action: () => copyWithToast('];
  const pieces = [' ', '\n', '\r\n', '\t', 'a', '\\', '"', "'", '\u0060', '/', '[', ']', '(', '{', '}', ',', '.', '=', 'import ', 'definePlugin(', 'message.content.replace("', '"\\"', 'const a ', '1'];
  assert.deepEqual(await measure(jobs('code', 3000, heads, pieces, ['', '!']), 1500), []);
});
if (process.env.SHOW) test('the slowest', () => console.log(worst.sort((a, b) => b[0] - a[0]).slice(0, 25).map((one) => one.join(' ')).join('\n')));
