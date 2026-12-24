import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { buildEngine } from '../course/build.mjs';
import { checkStep, explain, levels, startCode, stepAt, troubleText, words } from '../course/course.mjs';
import { addAfter, addAtEnd, getText, setText } from '../course/edit.mjs';
import { createRunner } from '../course/node-runner.mjs';
import { places } from '../course/source.mjs';

const runner = createRunner(await buildEngine());
after(() => runner.close());

for (const [level, { steps }] of Object.entries(levels)) {
  const own = {};
  for (const [i, step] of steps.entries())
    test(`${level}: ${step.id}`, async () => {
      const start = startCode(level, i, own);
      assert.equal((await runner.load(start)).error, undefined, 'the starting code runs');
      const before = await checkStep(step, runner, start, []);
      assert.ok(!before.ok && before.say, 'the starting code is not the answer');
      const { sends } = step.show;
      const answer = step.show.code?.(start) ?? start;
      const chat = [];
      if (sends) {
        await runner.load(answer);
        chat.push({ typed: sends, text: (await runner.send(sends)).text });
      }
      const result = await checkStep(step, runner, answer, chat);
      assert.ok(result.ok, `the answer passes: ${result.say}`);
      own[step.id] = answer;
      for (const line of `${start}\n${answer}`.split('\n'))
        if (line.trim()) assert.ok(explain(step, line), `explained: ${line}`);
      assert.ok(start.split('\n').some((line) => line.trim() && step.isNew(line.trim())), 'something is new');
      if (level !== 'first') assert.ok(step.fuller, 'has the longer explanation');
      const said = JSON.stringify(step) + step.about;
      for (const [, , word] of said.matchAll(/\[\[(?:([^\]|]*)\|)?([^\]]+)\]\]/g)) assert.ok(words[word], `word: ${word}`);
      assert.doesNotMatch(said, /\b(simply|just|obviously|easy|beginner)\b|—/i);
      assert.deepEqual(stepAt(`#${level}-${step.id}`), { level, i });
    });
}

const plugin = (rest, first = 'import definePlugin from "@utils/types";') =>
  `${first}\n\nexport default definePlugin({\n    name: "Test",\n${rest}\n});`;
const credit = levels.first.steps.find((step) => step.id === 'credit');

test('what the credit step says about an ID', async () => {
  for (const [author, wanted] of [
    ['{ name: "Ada" }', true],
    ['{ name: "Grace" }, { name: "Ada", id: 100000000000000001n }', true],
    ['{ name: "Ada", id: 100000000000000001 }', /needs an n/],
    ['{ name: "Ada", id: "100000000000000001" }', /quotation marks/],
    ['{ name: "Ada", id: 12n }', /this one has 2/],
    ['', /can’t find an author/],
  ]) {
    const { ok, say, number } = await checkStep(credit, runner, plugin(`    authors: [${author}],`), []);
    if (wanted === true) assert.ok(ok, say);
    else assert.match(say, wanted), assert.equal(number, 5);
  }
});

test('mistakes are said in words, with their line', async () => {
  const hook = (body) => plugin(`    onBeforeMessageSend(channelId, message) {\n        ${body}\n    },`);
  assert.deepEqual((await runner.load(plugin('    start() { greet(); },'))).error.line, 5);
  assert.match(troubleText((await runner.load(plugin('    start() { greet(); },'))).error), /line 5.*called greet/);
  assert.equal((await runner.load(plugin('    description "x",'))).error.kind, 'syntax');
  assert.match(troubleText((await runner.load('')).error), /no plugin/);
  assert.match((await runner.load(plugin('', 'import x from "@utils/typos";'))).error.text, /no module called/);
  await runner.load(hook('message.text.trim();'));
  assert.equal((await runner.send('hi')).error.line, 6);
  await runner.load(hook('for (;;);'));
  assert.equal((await runner.send('hi')).error.kind, 'stopped');
  assert.equal((await runner.send('hi')).error.kind, 'stopped', 'and it stays ended');
  assert.equal((await runner.load(plugin('    start() { for (;;); },'))).error.kind, 'stopped');
});

test('stopping and waiting', async () => {
  await runner.load(plugin('    onBeforeMessageSend: () => ({ cancel: true }),'));
  assert.equal((await runner.send('hi')).stopped, true);
  await runner.load(plugin('    async onBeforeMessageSend(_, m) { await new Promise((r) => setTimeout(r, 100)); m.content += "!"; },'));
  assert.equal((await runner.send('hi')).text, 'hi!');
});

test('import and export lines', () => {
  assert.equal(places('import a, { b as c, d } from "x";'), 'const { default: a, b: c, d } = __use("x", ["default","b","d"]);');
  assert.equal(places('import * as a from \'x\'\nlet b'), 'const a = __use("x", []);\nlet b');
  assert.equal(places('import {\n  a,\n} from "x";\nb').split('\n').length, 4);
  for (const same of ['// import a from "b"', '"import a from \'b\'"', 'f({ import: 1 })', 'x.import', '/"/.test(a); `import a from "b"`'])
    assert.equal(places(same), same);
  assert.equal(places('export default f({ export: 1 })'), '__out.default = f({ export: 1 })');
  assert.equal(places('export const a = 1;'), 'const a = 1;');
});

test('new lines go into the code of the reader', () => {
  assert.equal(addAfter('a: 1\nb: 2', 'a:', 'c'), 'a: 1,\nc\nb: 2');
  assert.equal(addAfter('x', 'a:', 'c'), null);
  assert.equal(addAtEnd('f({\n    a: 1\n});\n', '    b'), 'f({\n    a: 1,\n\n    b\n});\n');
  assert.equal(addAtEnd('f(', 'b'), null);
  const code = '  name: "a \\"b\\"",\n  description: "",';
  assert.equal(getText(code, 'name'), 'a "b"');
  assert.equal(getText(setText(code, 'name', 'c$& "d"\\'), 'name'), 'c$& "d"\\');
  assert.equal(setText('name: x', 'name', 'y'), null);
  // Code that can't be extended: the step starts with ours.
  assert.match(startCode('first', 3, { credit: 'something else' }), /Ada[\s\S]*onBeforeMessageSend/);
  assert.match(startCode('first', 3, { credit: levels.first.steps[2].code(undefined).replace('Your name', 'Lin') }), /Lin/);
});

test('an address is a step or nothing', () => {
  for (const hash of ['', '#', '#level', '#first-nothing', '#often-name', '#first-send-x', '#constructor-start']) assert.equal(stepAt(hash), null);
});
