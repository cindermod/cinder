import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { after } from 'node:test';
import { adapted, fromOtherTab, nextOf, progressOf, replaced, roundOf, saveProgress, written as byHand } from '../components/courseProgress.mjs';
import { buildEngine } from '../course/build.mjs';
import { checkStep, explain, fits, isCloser, levels, newLines, newPart, projectOf, reachedBy, shownCode, startCode, startOf, stepAt, told, troubleText, words, wordsFor } from '../course/course.mjs';
import { addAfter, addAtEnd, addWithin, fill, getText, ownIn, putBlock, setText, withOwn } from '../course/edit.mjs';
import { about, wordsOf } from '../course/explain.mjs';
import { createRunner } from '../course/node-runner.mjs';
import { places } from '../course/source.mjs';
import { reword } from '../course/steps/setting.mjs';
import { close, enter, indent } from '../course/typing.mjs';
import { nameProblem, wants, wish } from '../course/wants.mjs';
import { catalogNames } from './catalog.mjs';

const engine = await buildEngine();
const runner = createRunner(engine);
after(() => runner.close());

const taken = catalogNames();

// Goes through a level as a reader does, with our answers or the author's name where a step wants one. `with` gets every step.
async function walk(level, { own = {}, words: wished } = {}, see = () => {}) {
  const { steps } = levels[level];
  const words = wordsFor(level, wished);
  let progress = {};
  for (const [i, step] of steps.entries()) {
    const opened = startOf(level, i, progress, words);
    assert.ok(!opened.lost, `${level} ${step.id}: finds its place`);
    const start = step.aside ? opened.code : withOwn(opened.code, own);
    const sends = step.show?.sends;
    const wantsName = step.fields?.some(([name]) => name === 'author') && !own.author;
    const shown = step.show?.code ? shownCode(level, i, start, words, step.ideas?.[0]) : wantsName ? setText(start, 'author', 'Lin') : start;
    const chat = [];
    if (sends) {
      await runner.load(shown);
      chat.push({ typed: sends, text: (await runner.send(sends)).text });
    }
    const more = { start, words, want: 'change', taken };
    const result = await checkStep(step, runner, shown, { ...more, chat, saved: true });
    assert.ok(result.ok, `${level} ${step.id}, the answer passes: ${result.say}\n${shown}`);
    short(`${level} ${step.id}`, result.say.replaceAll(own.name ?? '\0', 'name'));
    await see({ step, i, start, shown, more });
    if (!step.aside) progress = { project: shown, reached: reachedBy(level, i, progress.reached ?? []) };
  }
  return progress.project;
}

// The rule for every text: at most three sentences and 45 words. Code in it counts as one word.
const tooLong = (text) => {
  const plain = text.replace(/`` .+? ``|`[^`]*`|“[^”]*”/g, 'code').replace(/\]\([^)]*\)/g, ']');
  const [words, sentences] = [plain.split(/\s+/).length, plain.split(/[.!?](?=\s|$)/).filter((part) => part.trim()).length];
  return words > 45 || sentences > 3 ? `${words} words, ${sentences} sentences: ${text}` : null;
};
const short = (where, text) => assert.equal(tooLong(text), null, where);

for (const level of Object.keys(levels))
  test(`${level}: from the first step to the last`, async () => {
    const finished = await walk(level, {}, async ({ step, i, start, shown, more }) => {
      const id = `${level} ${step.id}`;
      const broken = (await runner.load(start)).error;
      if (!step.broken) assert.equal(broken, undefined, `${id}: the starting code runs`);
      const before = await checkStep(step, runner, start, { ...more, want: undefined });
      if (!step.open) assert.ok(!before.ok && before.say, `${id}: the starting code is not the answer`);
      for (const line of `${start}\n${shown}`.split('\n'))
        if (line.trim() && (!step.take || !isCloser(line))) assert.ok(explain(step, line), `${id} explains: ${line}`);
      if (step.isNew && !step.reference) assert.ok(newLines(step, start).some(Boolean), `${id}: something is new`);
      const said = JSON.stringify({ ...step, known: null, about: told(step.about, levels[level].words), why: told(step.why, levels[level].words) });
      for (const [, , word] of said.matchAll(/\[\[(?!\")(?:([^\]|]*)\|)?([^\]]+)\]\]/g)) assert.ok(words[word], `word: ${word}`);
      assert.doesNotMatch(step.title + step.what + step.learned, /`|\[\[|\]\(/, 'shown as it is');
      assert.doesNotMatch(said, /\b(simply|just|obviously|easy|beginner)\b|—/i);
      assert.deepEqual(stepAt(`#${level}-${step.id}`), { level, i });
    });
    assert.doesNotMatch(finished, /goes here/, 'no empty place is left');
  });

test('every step works with other names and texts, to the end', { timeout: 300000 }, async () => {
  const own = [
    { name: 'Ä "b" 🙂', description: "it's \\ `quoted` $& 🙂", author: 'Li\\n "x"' },
    { name: 'x'.repeat(120), description: 'y'.repeat(120), author: 'ß'.repeat(120) },
  ];
  const wished = [
    { from: 'brb "now"', to: 'back in $& 5 🙂' },
    { from: '.*+?^${}()|[]\\', to: '$$' },
    { from: 'ü🙂', to: "it's" },
  ];
  for (const level of Object.keys(levels))
    for (const [n, words] of wished.entries()) {
      const mine = own[n % own.length];
      const code = await walk(level, { own: mine, words });
      for (const name of ['name', 'description', 'author']) assert.equal(getText(code, name), mine[name], `${level} ${name}`);
      assert.equal(code.split(JSON.stringify(mine.description)).length, 2, `${level}: only the plugin has this sentence`);
    }
});

const plugin = (rest, first = 'import definePlugin from "@utils/types";') =>
  `${first}\n\nexport default definePlugin({\n    name: "Test",\n${rest}\n});`;
const credit = levels.first.steps.find((step) => step.id === 'credit');
const at = (level, id) => levels[level].steps.findIndex((step) => step.id === id);

test('what the credit step says about an ID', async () => {
  for (const [author, wanted] of [
    ['{ name: "Lin" }', true],
    ['{ name: "Ada" }', /made-up/],
    ['{ name: "Grace" }, { name: "Lin", id: 100000000000000001n }', true],
    ['{ name: "Lin", id: 100000000000000001 }', /needs an n/],
    ['{ name: "Lin", id: "100000000000000001" }', /quotation marks/],
    ['{ name: "Lin", id: 12n }', /this one has 2/],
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
  const saved = (project, start) => JSON.stringify({ level: 'first', first: { at: 'send', project, code: { start } } });
  const event = { key: 'cinder-course', oldValue: saved('a', 'x'), newValue: saved('b', 'x') };
  const [send, start] = [{ id: 'send' }, { id: 'start', aside: true }];
  assert.equal(fromOtherTab(event, 'first', send), 'b');
  assert.equal(fromOtherTab(event, 'first', start), null);
  assert.equal(fromOtherTab({ ...event, newValue: saved('a', 'y') }, 'first', start), 'y');
  assert.equal(fromOtherTab(event, 'some', send), null);
  assert.equal(fromOtherTab({ ...event, newValue: saved('a') }, 'first', send), null);
  assert.equal(fromOtherTab({ ...event, newValue: null }, 'first', send), null);
  assert.equal(fromOtherTab({ ...event, key: 'theme' }, 'first', send), null);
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
  const code = 'definePlugin({\n  name: "a \\"b\\"",\n  description: "",';
  assert.equal(getText(code, 'name'), 'a "b"');
  assert.equal(getText(setText(code, 'name', 'c$& "d"\\'), 'name'), 'c$& "d"\\');
  assert.equal(setText('name: x', 'name', 'y'), null);
  assert.equal(addAtEnd('f({\n    a: 1\n    // b,\n});', '    c'), 'f({\n    a: 1,\n    // b,\n\n    c\n});');
  assert.equal(addWithin('f(a) {\n}', 'f(', '  b'), 'f(a) {\n  b\n}');
  assert.equal(addWithin('f(a) { return 1 }', 'f(', '  b'), null);
  assert.equal(fill('a\n    // x\nb', '// x', 'c {\n    $&\n}'), 'a\n    c {\n        $&\n    }\nb');
  assert.equal(fill('a', '// x', 'c'), 'a');
});

test('there is one project for all steps', () => {
  const words = levels.first.words;
  const mine = startCode('first', at('first', 'setting')).replace('Ada', 'Lin');
  const progress = { project: mine, reached: reachedBy('first', at('first', 'setting'), []) };
  // Steps that were left out are filled with our lines, and what the reader has changed is in all of them.
  const later = startCode('first', at('first', 'take'), progress, words);
  assert.match(later, /greeting: \{[\s\S]*Lin[\s\S]*MESSAGE_CREATE[\s\S]*stop\(\)/);
  // An aside has a plugin of its own.
  assert.match(startCode('first', at('first', 'break'), progress), /LoudVoice/);
  assert.equal(startCode('first', at('first', 'break'), { ...progress, code: { break: 'x' } }), 'x');
  // Back in an earlier step the whole plugin is there, and a change in it reaches the later ones.
  const changed = startCode('first', at('first', 'name'), { project: later, reached: ['name'] }).replace('"👋"', '"🌊"');
  assert.match(startCode('first', at('first', 'take'), { project: changed, reached: reachedBy('first', 12, []) }), /🌊/);
  // Opening a step twice adds nothing twice.
  for (const [level, { steps }] of Object.entries(levels))
    for (const [i, step] of steps.entries()) if (!step.aside) assert.equal(step.code(startCode(level, i), levels[level].words), startCode(level, i), `${level} ${step.id}`);
});

test('code that the first version of the course has saved goes on', () => {
  const old = progressOf({ first: { at: 'setting', done: ['name'], code: { name: 'a', send: 'b', break: 'c' } } }, 'first');
  assert.deepEqual(projectOf('first', old), { project: 'b', reached: ['name', 'credit', 'send'] });
  assert.equal(old.code.break, 'c');
  assert.deepEqual(progressOf({ first: { project: 5, reached: 'x', code: [1], done: [2, 'a'] } }, 'first'), { at: null, done: ['a'], code: {}, before: {}, kept: {}, placed: {} });
});

test('if a step finds no place, the code of the reader stays as it is', () => {
  for (const [level, { steps, words }] of Object.entries(levels))
    for (const [i, step] of steps.entries()) {
      if (step.aside || !step.isNew || step.plan) continue;
      const theirs = 'something of their own\nin two lines';
      const { code, lost } = startOf(level, i, { project: theirs, reached: [] }, words);
      assert.equal(code, theirs, `${level} ${step.id}`);
      if (!lost) continue;
      assert.equal(fits(step, theirs, words), false);
      assert.ok(newPart(level, i, words).trim(), `${level} ${step.id}: says what to add`);
    }
  assert.ok(startOf('first', at('first', 'send'), { project: 'x', reached: [] }).lost);
});

test('what the plugin should do gives it a name, but never takes theirs', () => {
  for (const [want, { name, description, step }] of Object.entries(wants)) {
    assert.equal(nameProblem(name, taken), null, name);
    for (const level of Object.keys(levels)) assert.ok(at(level, step[level]) > 0, `${level} ${want}`);
    assert.deepEqual(wish({}, want), { want, name, description });
  }
  assert.deepEqual(wish({ name: 'Mine', description: wants.button.description }, 'tool'), { want: 'tool', name: 'Mine', description: wants.tool.description });
});

test('odd names get one sentence, and only an empty one keeps the plugin from loading', async () => {
  assert.ok(taken.length > 50);
  for (const [name, bad, wanted] of [
    ['', true, /needs a name/],
    ['   ', true, /needs a name/],
    [taken[3], true, /already has/],
    [taken[3].toLowerCase().split('').join(' '), true, /already has/],
    ['My "best" one', undefined, /quotation marks/],
    ['wave hello', undefined, /waveHello/],
    ['x'.repeat(60), undefined, /shorter/],
  ]) {
    const problem = nameProblem(name, taken);
    assert.deepEqual([problem.bad, wanted.test(problem.say)], [bad, true], name);
    assert.equal(problem.say.split(/[.!?](?=\s|$)/).filter(Boolean).length, 1);
    const code = setText(startCode('some', 0), 'name', name);
    const { error } = await runner.load(code);
    if (name) assert.equal(error, undefined, name);
    else assert.match(error.text, /the name is empty/);
    const { ok } = await checkStep(levels.some.steps[0], runner, setText(code, 'author', 'Lin'), { want: 'own', taken });
    assert.equal(!!ok, !bad, name);
  }
});

test('a new wish changes our lines about it, and no others', () => {
  const [old, next] = [{ from: 'o/', to: '👋' }, { from: 'brb "x"', to: '$& 5' }];
  const i = at('first', 'take');
  const mine = `${startCode('first', i)}\n// "o/" and "👋"`;
  const now = reword(mine, old, next);
  assert.ok(now.includes(startCode('first', i, {}, next).match(/description: "What .*/)[0]) && now.includes('default: "$& 5"') && now.includes('includes("brb \\"x\\"")'), now);
  assert.ok(now.endsWith('// "o/" and "👋"') && now.includes('.replaceAll("o/", settings.store.greeting)'));
  assert.equal(reword(now, next, old), mine, 'and back again');
  assert.deepEqual(wordsFor('first', { from: '', to: 'x' }), levels.first.words, 'half a wish is none');
});

// Steps in the new form: the reader writes, and the check looks at what the plugin does.
const written = Object.entries(levels).flatMap(([level, { steps }]) => steps.flatMap((step, i) => (step.blocks || step.ideas ? [{ level, i, step }] : [])));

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
    [`message.content = message.content.replace(${from}, () => ${to});`, /only changes the first/],
    [`message.content = ${to};`, /but it should be/],
    [`message.content = message.content.split(${from}).join(${to}) + "";  message.content = message.content.replace("good", "bad");`, /should stay as it is/],
    [step.gap, /haven’t added your line/],
  ]) {
    const { ok, say: said, number } = await say(line);
    assert.ok(!ok && wanted.test(said), `${line}: ${said}`);
    assert.equal(number, start.split('\n').findIndex((one) => one.includes(step.gap)) + 1, 'their line');
  }
  assert.match((await checkStep(step, runner, start, { words: { from: 'a', to: ' ' } })).say, /One of them is still empty/);
});

test('the building blocks make a right answer', async () => {
  assert.equal(written.length, 13);
  for (const { level, i, step } of written)
    for (const kit of step.ideas ?? [step]) {
      const id = `${level} ${step.id} ${kit.title}`;
      const one = { ...step, ...kit };
      const words = levels[level].words;
      const opened = startCode(level, i);
      const start = kit.into ? kit.into(opened) : opened;
      assert.ok(start, id);
      const blocks = one.blocks(words);
      let now = { code: start, at: null };
      for (const n of one.recipe ?? blocks.keys()) now = putBlock(one, now.code, now.at, blocks[n]);
      const { ok, say } = await checkStep(step, runner, now.code, { start: opened, words });
      assert.ok(ok, `${id}: ${say}\n${now.code}`);
      if (kit.into) assert.equal(shownCode(level, i, opened, words, kit), now.code, `${id}: the same as our solution`);
      if (one.begin) {
        // The beginning alone runs or not, but it isn't the answer.
        const begun = putBlock(one, start, null, one.begin);
        assert.ok(begun && !(await checkStep(step, runner, begun.code, { start, words })).ok, id);
      }
      assert.equal(putBlock(one, 'nothing', null, blocks[0]), null);
    }
});

test('a line of the reader is explained truly or not at all', () => {
  const step = levels.first.steps.find(({ id }) => id === 'send');
  const say = (line) => about('first', step, [line], 0);
  assert.match(say('        message.content = message.content.replaceAll("x", "y");').text, /puts the second one there/);
  const mine = say('        message.content = message.content.toUpperCase();');
  assert.ok(mine.own && /all letters uppercase/.test(mine.text) && !/looks for/.test(mine.text), mine.text);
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
  const example = startCode('some', 0);
  assert.deepEqual(ownIn(example, example, {}), {}, 'our own examples are not theirs');
  const theirs = setText(example, 'name', 'Mine');
  assert.deepEqual(ownIn(theirs, example, {}), { name: 'Mine' });
  assert.equal(ownIn(example, example, { name: 'Mine' }).name, getText(example, 'name'), 'and back again');
});

test('the texts are short, and things to do come one at a time', () => {
  const found = [];
  const short = (where, text) => tooLong(text) && found.push(`${where}: ${tooLong(text)}`);
  for (const [level, { steps, make, words: usual }] of Object.entries(levels)) {
    short(level, make);
    for (const step of steps) {
      const id = `${level} ${step.id}`;
      const kits = step.ideas ?? [step];
      const texts = [step.what, step.why, step.about, step.task, step.hint, step.fuller, step.show?.text, step.begin?.[1], step.learned, ...(step.lines ?? []).map(([, text]) => text)];
      texts.push(...kits.flatMap((kit) => [kit.text, ...(kit.blocks?.(usual) ?? []).map(([, text]) => text)]));
      for (const [title, text] of step.more ?? []) {
        // Its title says when somebody needs it.
        assert.match(title, /^(When|If|Before) /, `${id}: ${title}`);
        texts.push(title, text);
      }
      for (const one of texts.flatMap((text) => told(text, usual) ?? [])) short(id, one.say ?? one);
      for (const one of [told(step.task, usual), ...(step.more ?? []).map(([, text]) => text)].flat()) if (!one.copy) assert.doesNotMatch(one, /`(npm|node) /, `${id}: a command has a button that copies it`);
    }
  }
  for (const [word, meaning] of Object.entries(words)) short(word, meaning);
  for (const { text } of Object.values(wants)) short('choice', text);
  for (const kind of ['stopped', 'memory', 'slow', 'empty', 'kept', 'syntax', 'threw']) for (const text of ['', "'<'", 'unterminated', 'missing )', 'unexpected string']) short(kind, troubleText({ kind, text, line: 5 }));
  assert.deepEqual(found, []);
});

test('every new line of a step has an explanation of its own', () => {
  let counted = 0;
  for (const [level, { steps }] of Object.entries(levels))
    for (const [i, step] of steps.entries()) {
      if (step.quiet) continue;
      const start = startCode(level, i);
      const news = newLines(step, start);
      const seen = new Map();
      for (const [n, line] of start.split('\n').entries()) {
        if (!news[n] || isCloser(line)) continue;
        const text = explain(step, line);
        assert.ok(text, `${level} ${step.id}: ${line}`);
        counted++;
        const same = seen.get(text);
        // Only the same kind of line may have the same sentence.
        assert.ok(!same || same.trim().split(/[\s:("=]/)[0] === line.trim().split(/[\s:("=]/)[0], `${level} ${step.id}: “${line}” says the same as “${same}”`);
        seen.set(text, line);
      }
    }
  assert.ok(counted > 120, `${counted} lines`);
});

test('a name or a description inside of the plugin is not the one of the plugin', () => {
  const code = 'const s = f({\n    a: {\n        description: "setting",\n    },\n});\nexport default definePlugin({\n\n  name: "P",\n  commands: [{\n    name: "c",\n    description: "command",\n  }],\n});';
  assert.equal(getText(code, 'name'), 'P');
  assert.equal(getText(code, 'description'), null);
  assert.equal(withOwn(code, { description: 'mine' }), code);
  assert.equal(setText(code, 'name', 'Q'), code.replace('"P"', '"Q"'));
});

test('a made-up ID is called so where it stands', () => {
  const step = levels.first.steps.find(({ id }) => id === 'credit');
  assert.match(about('first', step, ['    authors: [{ name: "Ada", id: 100000000000000001n }],'], 0).text, /The ID is made up, so put your own there/);
  assert.doesNotMatch(about('first', step, ['    authors: [{ name: "Ada", id: 123456789012345678n }],'], 0).text, /made up/);
});

test('a backtick in a word of the reader’s doesn’t end the code around it', () => {
  const why = told(levels.first.steps[at('first', 'if')].why, { from: 'a`b``c', to: 'x' });
  assert.ok(why.startsWith('Try it: send `https://example.com/a\uE000b\uE000\uE000c/1`. Your plugin'), why);
});

test('the last five texts of the reader are kept, and ours never push them out', () => {
  let now = progressOf({}, 'first');
  const act = (change) => (now = { ...now, ...change(now) });
  const put = (code, ours, next, mark = true) => act(replaced('send', code, ours, next, mark));
  put('mine', false, 'ours 1');
  // Our own texts, as often as they like: put there, changed by us, or what the step opened with.
  for (let n = 1; n < 10; n++) put(`ours ${n}`, false, `ours ${n + 1}`);
  act(adapted('send', 'ours 10', false, 'ours 11'));
  put('ours 11', false, 'start');
  put('empty', true, 'ours');
  assert.deepEqual([now.kept, now.placed], [{ send: ['mine'] }, { send: 'ours' }]);
  // One letter in ours makes it theirs.
  act(byHand('send', 'ours'));
  assert.deepEqual(now.placed, {});
  put('ours!', false, 'ours');
  assert.deepEqual(now.kept.send, ['ours!', 'mine']);
  // The same text again moves to the front, and the sixth one pushes the oldest out.
  put('mine', false, 'ours');
  assert.deepEqual(now.kept.send, ['mine', 'ours!']);
  for (const text of ['c', 'd', 'e', 'f']) put(text, false, 'ours');
  assert.deepEqual(now.kept.send, ['f', 'e', 'd', 'c', 'mine']);
  // The button goes through all of them and ours, and begins again. The order stays.
  const seen = [];
  for (let n = 0, code = 'ours'; n < 7; n++) {
    const { change, text } = nextOf(now, 'send', code, false);
    assert.deepEqual(change, {});
    seen.push((code = text));
  }
  assert.deepEqual(seen, ['f', 'e', 'd', 'c', 'mine', 'ours', 'f']);
  // What isn't in the list yet goes in first.
  const { change, text } = nextOf(now, 'send', 'new', false);
  assert.deepEqual([change.kept.send, text], [['new', 'f', 'e', 'd', 'c'], 'f']);
  assert.deepEqual(roundOf(progressOf({}, 'first'), 'send'), []);
});

test('what was saved as one text is a list of one, and odd lists are cleaned', () => {
  const kept = { send: 'mine', if: ['a', 5, 'a', 'b', 'c', 'd', 'e', 'f'], button: [], event: 7, name: null };
  assert.deepEqual(progressOf({ first: { kept } }, 'first').kept, { send: ['mine'], if: ['a', 'b', 'c', 'd', 'e'] });
});

test('without room the list lasts as long as the page', () => {
  const real = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  let full = true;
  const store = {};
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key) => store[key] ?? null, setItem(key, value) { if (full) throw Error('full'); store[key] = value; } } });
  try {
    for (const code of ['one', 'two']) saveProgress('first', replaced('send', code, false, 'ours', true));
    assert.deepEqual(store, {});
    full = false;
    saveProgress('first', {});
    assert.deepEqual(progressOf(JSON.parse(store['cinder-course']), 'first').kept.send, ['two', 'one']);
  } finally {
    if (real) Object.defineProperty(globalThis, 'localStorage', real);
    else delete globalThis.localStorage;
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
  const i = at('first', 'start');
  const step = levels.first.steps[i];
  const robin = { from: 'Robin', text: 'hello' };
  const say = async (chat) => checkStep(step, runner, startCode('first', i), { chat });
  assert.match((await say([robin])).say, /Nothing was sent yet/);
  assert.match((await say([{ typed: 'hey', text: 'hey' }, robin])).say, /You sent “hey”/);
  assert.equal((await say([robin, { typed: 'o/', text: '👋' }])).ok, true);
});
