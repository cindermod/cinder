import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { after } from 'node:test';
import { fromOtherTab } from '../components/courseProgress.mjs';
import { buildEngine } from '../course/build.mjs';
import { checkStep, explain, isCloser, levels, newLines, shownCode, startCode, stepAt, troubleText, words } from '../course/course.mjs';
import { addAfter, addAtEnd, getText, setText } from '../course/edit.mjs';
import { createRunner } from '../course/node-runner.mjs';
import { places } from '../course/source.mjs';

const engine = await buildEngine();
const runner = createRunner(engine);
after(() => runner.close());

for (const [level, { steps }] of Object.entries(levels)) {
  const own = {};
  for (const [i, step] of steps.entries())
    test(`${level}: ${step.id}`, async () => {
      const start = startCode(level, i, own);
      const broken = (await runner.load(start)).error;
      if (!step.broken) assert.equal(broken, undefined, 'the starting code runs');
      const before = await checkStep(step, runner, start, { start });
      assert.ok(!before.ok && before.say, 'the starting code is not the answer');
      const sends = step.show?.sends;
      const shown = step.show?.code ? shownCode(level, i, start) : start;
      // The last step wants a name of the reader's own.
      const answer = step.take ? shown.replace(/authors: .*/, 'authors: [{ name: "Lin", id: 100000000000000003n }],') : shown;
      const chat = [];
      if (sends) {
        await runner.load(answer);
        chat.push({ typed: sends, text: (await runner.send(sends)).text });
      }
      const result = await checkStep(step, runner, answer, { chat, start, saved: true });
      assert.ok(result.ok, `the answer passes: ${result.say}`);
      if (!step.aside) own[step.id] = answer;
      for (const line of `${start}\n${answer}`.split('\n'))
        if (line.trim() && (!step.take || !isCloser(line))) assert.ok(explain(step, line), `explained: ${line}`);
      if (step.isNew) assert.ok(newLines(step, start).some(Boolean), 'something is new');
      if (level !== 'first') assert.ok(step.fuller, 'has the longer explanation');
      const said = JSON.stringify({ ...step, known: null });
      for (const [, , word] of said.matchAll(/\[\[(?!\")(?:([^\]|]*)\|)?([^\]]+)\]\]/g)) assert.ok(words[word], `word: ${word}`);
      assert.doesNotMatch(step.title + step.what + step.learned, /`|\[\[|\]\(/, 'shown as it is');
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
    const { ok, say, number } = await checkStep(credit, runner, plugin(`    authors: [${author}],`));
    if (wanted === true) assert.ok(ok, say);
    else assert.match(say, wanted), assert.equal(number, 5);
  }
});

test('mistakes are said in words, with their line', async () => {
  const hook = (body) => plugin(`    onBeforeMessageSend(channelId, message) {\n        ${body}\n    },`);
  assert.deepEqual((await runner.load(plugin('    start() { greet(); },'))).error.line, 5);
  assert.match(troubleText((await runner.load(plugin('    start() { greet(); },'))).error), /line 5.*called greet/);
  assert.equal((await runner.load(plugin('    description "x",'))).error.kind, 'syntax');
  assert.match(troubleText({ kind: 'syntax' }), /comma/);
  assert.match(troubleText({ kind: 'threw' }), /went wrong/);
  assert.match(troubleText((await runner.load('')).error), /no plugin/);
  assert.match((await runner.load(plugin('', 'import x from "@utils/typos";'))).error.text, /no module called/);
  await runner.load(hook('message.text.trim();'));
  assert.equal((await runner.send('hi')).error.line, 6);
  await runner.load(hook('for (;;);'));
  assert.equal((await runner.send('hi')).error.kind, 'stopped');
  assert.equal((await runner.send('hi')).error.kind, 'stopped', 'and it stays ended');
  assert.equal((await runner.load(plugin('    start() { for (;;); },'))).error.kind, 'stopped');
});

test('no real person is in the script', async () => {
  const people = readFileSync(new URL('../../runtime/js/@utils/constants.js', import.meta.url), 'utf8');
  const known = [...people.matchAll(/name: "([^"]+)", id: (\d{15,})n/g)];
  assert.ok(known.length);
  for (const [, name, id] of known) assert.ok(!engine.includes(id) && !engine.includes(name), 'somebody is named');
  // Every long number in it is one that we made up.
  for (const [id] of engine.matchAll(/(?<!\d)\d{17,20}(?!\d)/g)) assert.match(id, /^[19]0{12,}\d$/);
  const { plugin } = await runner.load('import { Devs } from "@utils/constants";\nimport definePlugin from "@utils/types";\nexport default definePlugin({ name: "A", authors: [Devs.Ada] });');
  assert.deepEqual(plugin.authors, [{ name: 'Ada', id: '0', idKind: 'bigint' }]);
});

test('what another tab writes is noticed', () => {
  const saved = (send) => JSON.stringify({ level: 'first', first: { at: 'send', code: { send } } });
  const event = { key: 'cinder-course', oldValue: saved('a'), newValue: saved('b') };
  assert.equal(fromOtherTab(event, 'first', 'send'), 'b');
  assert.equal(fromOtherTab(event, 'first', 'name'), null);
  assert.equal(fromOtherTab(event, 'some', 'send'), null);
  assert.equal(fromOtherTab({ ...event, newValue: saved('a') }, 'first', 'send'), null);
  assert.equal(fromOtherTab({ ...event, newValue: null }, 'first', 'send'), null);
  assert.equal(fromOtherTab({ ...event, key: 'theme' }, 'first', 'send'), null);
});

test('stopping and waiting', async () => {
  await runner.load(plugin('    onBeforeMessageSend: () => ({ cancel: true }),'));
  assert.equal((await runner.send('hi')).stopped, true);
  await runner.load(plugin('    async onBeforeMessageSend(_, m) { await new Promise((r) => setTimeout(r, 100)); m.content += "!"; },'));
  assert.equal((await runner.send('hi')).text, 'hi!');
});

test('what a plugin can use here', async () => {
  const code = `import definePlugin, { OptionType } from "@utils/types";
import { definePluginSettings } from "@api/Settings";
import { showToast } from "@webpack/common";

const settings = definePluginSettings({
    level: { type: OptionType.SELECT, description: "Level", options: [{ label: "Low", value: 1, default: true }, { label: "High", value: 2 }] },
    loud: { type: OptionType.BOOLEAN, description: "Loud", default: false },
});
export default definePlugin({
    name: "Tools",
    settings,
    start() { setTimeout(() => showToast("later"), 100); },
    flux: { MESSAGE_CREATE({ message }) { showToast(message.author.username + settings.store.level + settings.store.loud); } },
});`;
  const { plugin: made } = await runner.load(code, { loud: true });
  assert.deepEqual(made.settings, [
    { key: 'level', type: 4, description: 'Level', value: 1, options: [{ label: 'Low', value: 1 }, { label: 'High', value: 2 }] },
    { key: 'loud', type: 3, description: 'Loud', value: true, options: [] },
  ]);
  assert.deepEqual([made.listens, made.menu], [true, false]);
  await runner.set('level', 2);
  assert.deepEqual((await runner.receive('hi')).toasts, ['robin2true']);
  assert.deepEqual((await runner.send('hi')).toasts, ['you2true'], 'your own messages come back too');
  assert.deepEqual((await runner.wait(200)).toasts, ['later']);
  await runner.power(false);
  assert.deepEqual((await runner.receive('hi')).toasts, []);
  // Cinder's engine has neither.
  await runner.load(plugin('    onBeforeMessageSend(_, m) { m.content = typeof navigator + typeof Intl.Segmenter + typeof Intl.Collator; },'));
  assert.equal((await runner.send('hi')).text, 'undefinedundefinedfunction');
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
  assert.match(startCode('first', 3, { credit: startCode('first', 2).replace('Your name', 'Lin') }), /Lin/);
});

test('the code of the reader goes on from step to step', () => {
  const at = (id) => levels.first.steps.findIndex((step) => step.id === id);
  const mine = startCode('first', at('setting')).replace('Ada', 'Lin');
  const later = startCode('first', at('take'), { setting: mine, break: 'their plugin' });
  assert.match(later, /Lin[\s\S]*settings\.store\.greeting[\s\S]*MESSAGE_CREATE[\s\S]*stop\(\)/);
  assert.match(startCode('first', at('break'), { setting: mine }), /LoudVoice/);
  // One small mistake is kept: the next step still finds its places.
  assert.match(startCode('first', at('if'), { setting: mine.replace('👋', '') }), /default: ""/);
});

test('an address is a step or nothing', () => {
  for (const hash of ['', '#', '#level', '#first-nothing', '#often-name', '#first-send-x', '#constructor-start']) assert.equal(stepAt(hash), null);
});
