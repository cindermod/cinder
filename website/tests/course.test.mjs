import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { after } from 'node:test';
import { fromOtherTab } from '../components/courseProgress.mjs';
import { buildEngine } from '../course/build.mjs';
import { checkStep, explain, isCloser, levels, newLines, shownCode, startCode, stepAt, troubleText, words } from '../course/course.mjs';
import { addAfter, addAtEnd, getText, ownIn, putBlock, setText, withOwn } from '../course/edit.mjs';
import { about, wordsOf } from '../course/explain.mjs';
import { createRunner } from '../course/node-runner.mjs';
import { places } from '../course/source.mjs';
import { close, enter, indent } from '../course/typing.mjs';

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
    { key: 'level', type: 4, description: 'Level', value: 1, options: [{ label: 'Low', value: 1 }, { label: 'High', value: 2 }], markers: [] },
    { key: 'loud', type: 3, description: 'Loud', value: true, options: [], markers: [] },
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

// Steps in the new form: the reader writes the line, and the check looks at what the plugin does.
const written = Object.entries(levels).flatMap(([level, { steps }]) => steps.flatMap((step, i) => (step.blocks ? [{ level, i, step }] : [])));

test('their own line counts if it does the right thing', async () => {
  const { step, i } = written.find(({ step }) => step.id === 'send');
  const start = startCode('first', i);
  const words = { from: 'brb "now"', to: 'back in $& 5 🙂' };
  const [from, to] = [JSON.stringify(words.from), JSON.stringify(words.to)];
  const say = async (line) => checkStep(step, runner, start.replace(step.gap, () => line), { start, words });
  for (const line of [
    `message.content = message.content.split(${from}).join(${to});`,
    `message.content = message.content.replace(/brb "now"/g, () => ${to})`,
    `const text = message.content; if (text.includes(${from})) message.content = text.split(${from}).join(${to});`,
  ])
    assert.ok((await say(line)).ok, line);
  for (const [line, wanted] of [
    [`message.content.replaceAll(${from}, ${to});`, /put the new text back/],
    [`message.content = message.content.replace(${from}, () => ${to});`, /stops after one/],
    [`message.content = ${to};`, /but it should be/],
    [`message.content = message.content.split(${from}).join(${to}) + "";  message.content = message.content.replace("good", "bad");`, /should stay as it is/],
    [step.gap, /still empty/],
  ]) {
    const { ok, say: said, number } = await say(line);
    assert.ok(!ok && wanted.test(said), `${line}: ${said}`);
    assert.equal(number, start.split('\n').findIndex((one) => one.includes(step.gap)) + 1, 'their line');
  }
  assert.match((await checkStep(step, runner, start, { words: { from: 'a', to: ' ' } })).say, /fields is still empty/);
});

test('the building blocks make a right line', async () => {
  for (const { level, i, step } of written) {
    const start = startCode(level, i);
    const [text, is, change] = step.blocks(step.words.start).map(([code]) => code);
    let now = { code: start, at: null };
    for (const block of [text, is, text, change]) now = putBlock(now.code, step.gap, now.at, block);
    assert.ok((await checkStep(step, runner, now.code, { start })).ok, now.code);
    for (const to of ['a $& b', '$$', "$'$`", '5 $', 'ü "x" \\']) {
      const words = { from: 'o/', to };
      const { ok, say } = await checkStep(step, runner, shownCode(level, i, start, words), { start, words });
      assert.ok(ok, `${to}: ${say}`);
    }
    assert.equal(putBlock('nothing', step.gap, null, 'x'), null);
    assert.ok(now.code.includes(step.begin[0]));
  }
});

test('a line of the reader is explained truly or not at all', () => {
  const step = levels.first.steps.find(({ id }) => id === 'send');
  const say = (line) => about('first', step, [line], 0);
  assert.match(say('        message.content = message.content.replaceAll("x", "y");').text, /puts the second one there/);
  const mine = say('        message.content = message.content.toUpperCase();');
  assert.ok(mine.own && /all letters big/.test(mine.text) && !/looks for/.test(mine.text), mine.text);
  assert.match(say('foo(bar);').text, /don’t want to guess/);
  assert.match(say('message.').text, /isn’t finished/);
  assert.match(say('// if this').text, /note for people/);
  assert.deepEqual(wordsOf('"if replaceAll"'), []);
  assert.match(about('first', step, ['a {', '    b {', '    }', '}'], 2).text, /line 2/);
});

test('name, sentence and author are the same in all steps and levels', () => {
  const own = { name: 'Ä "b" 🙂', description: 'x'.repeat(200), author: 'Li\\n' };
  for (const [level, { steps }] of Object.entries(levels))
    for (const [i, step] of steps.entries()) {
      if (step.aside) continue;
      const code = withOwn(startCode(level, i), own);
      for (const name of ['name', 'description', 'author']) if (getText(code, name) !== null) assert.equal(getText(code, name), own[name], `${level} ${step.id}`);
      if (step.id !== 'name') assert.equal(getText(code, 'author'), own.author, `${level} ${step.id}`);
    }
  const ours = startCode('some', 0);
  assert.deepEqual(ownIn(ours, ours, {}), {}, 'our own examples are not theirs');
  const theirs = setText(ours, 'name', 'Mine');
  assert.deepEqual(ownIn(theirs, ours, {}), { name: 'Mine' });
  assert.equal(ownIn(ours, ours, { name: 'Mine' }).name, getText(ours, 'name'), 'and back again');
});

test('the texts of the new steps are short', () => {
  for (const { level, step } of written)
    for (const text of [step.what, step.why, step.about, step.task, step.hint, step.show.text, step.begin[1], ...step.lines.map(([, text]) => text), ...step.blocks(step.words.start).map(([, text]) => text)]) {
      assert.ok(text.split(/\s+/).length <= 45, `${level} ${step.id}: ${text}`);
      assert.ok(text.split(/[.!?](?=\s|$)/).filter((part) => part.trim()).length <= 3, `${level} ${step.id}: ${text}`);
    }
});

test('an address is a step or nothing', () => {
  for (const hash of ['', '#', '#level', '#first-nothing', '#often-name', '#first-send-x', '#constructor-start']) assert.equal(stepAt(hash), null);
});

// A text with its mark: "a|b" has the cursor between the two, "a[b]c" has b marked with ⟦ ⟧.
const marked = (text) => {
  const start = text.search(/[|⟦]/);
  const end = text.includes('⟧') ? text.indexOf('⟧') - 1 : start;
  return [text.replace(/[|⟦⟧]/g, ''), start, end];
};
function typed(how, before, ...more) {
  const [text, start, end] = marked(before);
  const change = how(text, start, end, ...more);
  if (!change) return null;
  const now = text.slice(0, change.from) + change.put + text.slice(change.to);
  const [a, b] = [change.start, change.end];
  return a === b ? `${now.slice(0, a)}|${now.slice(a)}` : `${now.slice(0, a)}⟦${now.slice(a, b)}⟧${now.slice(b)}`;
}
test('Tab moves lines in and out, and what is marked stays marked', () => {
  assert.equal(typed(indent, 'a\nb|c\nd'), 'a\n    b|c\nd');
  assert.equal(typed(indent, '|'), '    |');
  assert.equal(typed(indent, 'a⟦b\n\nc⟧d'), '    a⟦b\n\n    c⟧d');
  assert.equal(typed(indent, '⟦a\n⟧b'), '    ⟦a\n⟧b', 'the line after the mark stays');
  assert.equal(typed(indent, '    a|', true), 'a|');
  assert.equal(typed(indent, 'x\n  | a', true), 'x\n|a', 'never into the line above');
  assert.equal(typed(indent, '\ta⟦b\n      c⟧', true), 'a⟦b\n  c⟧');
  assert.equal(typed(indent, 'a|', true), null);
});
test('Enter keeps the place of the line, and a closing bracket goes back', () => {
  assert.equal(typed(enter, '    a;|'), '    a;\n    |');
  assert.equal(typed(enter, '    if (x) {|'), '    if (x) {\n        |');
  assert.equal(typed(enter, '  f({|});'), '  f({\n      |\n  });');
  assert.equal(typed(enter, 'a {|\n}'), 'a {\n    |\n}', 'a bracket in the next line stays there');
  assert.equal(typed(enter, 'a⟦b⟧  c'), 'a\n|c');
  assert.equal(typed(enter, '|    a'), '\n|a');
  assert.equal(typed(close, 'a {\n        |', '}'), 'a {\n    }|');
  assert.equal(typed(close, 'a |', '}'), null);
  assert.equal(typed(close, '    |', 'x'), null);
});

// ---- what the practice Discord hands over and gets back
test('place, author, ids, edits, deleted messages, icons and markers reach the plugin and the page', async () => {
  const code = `import definePlugin, { OptionType } from "@utils/types";
import { definePluginSettings } from "@api/Settings";
import { Menu, showToast, Toasts } from "@webpack/common";
const settings = definePluginSettings({ size: { type: OptionType.SLIDER, description: "Size", markers: [4, 1, 2], default: 2 } });
export default definePlugin({
    name: "Look", description: "Looks", settings,
    onBeforeMessageEdit(channelId, messageId, message) {
        if (message.content.includes("TODO")) return { cancel: true };
        message.content = [channelId, messageId, message.content].join(" ");
    },
    contextMenus: {
        message(children, { message }) {
            const group = children.find(one => [one.props.children].flat().some(item => item?.props?.id === "reply"));
            const row = [group.props.children].flat();
            row.splice(row.findIndex(item => item.props.id === "reply") + 1, 0, Menu.MenuItem({ id: "who", icon: "Eye", label: [message.author.username, message.channel_id, message.id].join(" "), action() {} }));
            group.props.children = row.filter(item => item.props.id !== "copy-text" && item.props.id !== "edit");
        },
    },
    flux: {
        MESSAGE_CREATE({ channelId, message }) { showToast([channelId, message.author.username].join(" "), Toasts.Type.SUCCESS); },
        MESSAGE_UPDATE({ message }) { showToast("now " + message.content); },
        MESSAGE_DELETE({ id, channelId }) { showToast(["gone", channelId, id].join(" "), Toasts.Type.FAILURE); },
    },
});`;
  const loaded = await runner.load(code);
  assert.equal(loaded.error, undefined);
  assert.deepEqual(loaded.plugin.settings[0].markers, [1, 2, 4]);
  const sent = await runner.send('hi', true);
  assert.match(sent.id, /^\d{17,20}$/);
  assert.deepEqual([sent.toasts, sent.looks], [['2 you'], ['good']]);
  const heard = await runner.receive('hello', false);
  assert.deepEqual(heard.toasts, ['1 robin']);
  assert.notEqual(heard.id, sent.id);
  const edited = await runner.edit(sent.id, 'hi there', true);
  assert.deepEqual([edited.text, edited.stopped, edited.toasts, edited.looks], [`2 ${sent.id} hi there`, false, [`now 2 ${sent.id} hi there`], ['plain']]);
  const held = await runner.edit(sent.id, 'TODO', true);
  assert.deepEqual([held.stopped, held.toasts], [true, []]);
  const gone = await runner.remove(sent.id, true);
  assert.deepEqual([gone.toasts, gone.looks], [[`gone 2 ${sent.id}`], ['bad']]);
  const { items, hide } = await runner.menu('a', true, 'Sam', '900000000000000001');
  assert.deepEqual(items.map(({ label, icon, after }) => [label, icon, after]), [['sam.makes.tea 2 900000000000000001', 'Eye', 'reply']]);
  assert.deepEqual(hide, ['edit']);
});
test('what Robin writes is not what the reader sent', async () => {
  const step = levels.first.steps[0];
  const robin = { from: 'Robin', text: 'hello' };
  const say = async (chat) => checkStep(step, runner, startCode('first', 0), { chat });
  assert.match((await say([robin])).say, /Nothing was sent yet/);
  assert.match((await say([{ typed: 'hey', text: 'hey' }, robin])).say, /You sent “hey”/);
  assert.equal((await say([robin, { typed: 'o/', text: '👋' }])).ok, true);
});
