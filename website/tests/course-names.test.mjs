// The list in the editor: its names are Cinder's real ones, and it offers what fits.
import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { buildEngine } from '../course/build.mjs';
import { levels, shownCode, startCode } from '../course/course.mjs';
import { collectNames, said, source } from '../course/names.mjs';
import { createRunner } from '../course/node-runner.mjs';
import { meaning, offers, settingsIn } from '../course/offers.mjs';

const names = collectNames();
const from = source();
const list = (all) => all.map(({ name }) => name);
const runner = createRunner(await buildEngine());
after(() => runner.close());

test('every name with a sentence is still in Cinder’s source', () => {
  for (const kind of ['fields', 'types', 'option', 'item', 'events', 'menus']) assert.deepEqual(list(names[kind]), Object.keys(said[kind]), kind);
  for (const [module, all] of Object.entries(said.modules)) assert.equal(names.modules[module].length, Object.keys(all).length, module);
});
test('every field and every kind of setting in the source has a sentence', () => {
  assert.deepEqual(Object.keys(from.fields).filter((name) => !said.fields[name]), []);
  assert.deepEqual([...from.types].filter((name) => !said.types[name]), []);
});
test('behind a dot with nothing after it, the word before the dot is explained', () => {
  const code = 'definePlugin({ onBeforeMessageSend(channelId, message) {\n  message.';
  assert.equal(meaning(code, code.length, names).text, 'What onBeforeMessageSend hands you.');
  assert.equal(meaning('x..', 3, names), null);
});
test('what stands behind a dot is really there', async () => {
  const owners = Object.keys(said.members).filter((owner) => !owner.startsWith('message'));
  const code = `import definePlugin from "@utils/types";
import { ${[...new Set(owners.map((owner) => owner.split('.')[0]))].join(', ')} } from "@webpack/common";
let seen = {};
export default definePlugin({
    name: "Look",
    onBeforeMessageSend(channelId, message) {
        message.content = JSON.stringify([${owners.map((owner) => `${JSON.stringify(Object.keys(said.members[owner]))}.filter(name => ${owner}[name] === undefined)`).join(', ')},
            ${JSON.stringify(Object.keys(said.members.message))}.filter(name => seen[name] === undefined),
            ${JSON.stringify(Object.keys(said.members['message.author']))}.filter(name => seen.author[name] === undefined)].flat());
    },
    flux: { MESSAGE_CREATE({ message }) { seen = message; } },
});`;
  assert.equal((await runner.load(code)).error, undefined);
  await runner.receive('hello');
  assert.equal((await runner.send('x')).text, '[]');
});
test('everything that the course imports is in the list', () => {
  for (const [level, { steps }] of Object.entries(levels))
    for (const [i, step] of steps.entries()) {
      if (step.id === 'port') continue; // it begins with Vencord's own code
      const start = startCode(level, i);
      for (const code of [start, step.show?.code ? shownCode(level, i, start) : ''])
        for (const [, words, module] of code.matchAll(/^import (.+) from "([^"]+)"/gm))
          for (const word of words.match(/\w+/g)) assert.ok(list(names.modules[module] ?? []).includes(word), `${level} ${step.id}: ${word} from ${module}`);
    }
});
test('the texts are short and plain', () => {
  const all = [...names.fields, ...names.types, ...names.option, ...names.item, ...names.events, ...names.menus, ...Object.values(names.modules).flat(), ...Object.values(names.members).flat()];
  for (const { name, form, text, put } of all) {
    assert.ok(text.length < 130 && /[.!?]$/.test(text) && !/—|simply|just|obviously/.test(text), `${name}: ${text}`);
    assert.equal(put.split('|').length, 2, name);
    assert.ok(form.length <= 62, form);
  }
});

const CODE = `import definePlugin, { OptionType } from "@utils/types";
import { definePluginSettings } from "@api/Settings";
const settings = definePluginSettings({
    greeting: { type: OptionType.STRING, description: "What to say", default: "hey" },
});
let count = 0;
export default definePlugin({
    name: "Hi",
    settings,
    onBeforeMessageSend(channelId, message) {
        // here
    },
});`;
const at = (code, asked) => {
  const place = code.indexOf('¦');
  const found = offers(code.replace('¦', ''), place, names, asked);
  return found && list(found.items);
};
const put = (text) => CODE.replace('// here', text);
test('the list has what fits at the cursor', () => {
  assert.deepEqual(at(put('message.¦')), ['content', 'author', 'id', 'channel_id']);
  assert.deepEqual(at(put('message.author.us¦')), ['username']);
  assert.deepEqual(at(put('settings.store.¦')), ['greeting']);
  assert.ok(at(put('message.content.¦')).includes('replaceAll'));
  assert.deepEqual(at(put('OptionType.B¦')), ['BIGINT', 'BOOLEAN']);
  assert.deepEqual(at(put('cou¦')), ['count']);
  assert.deepEqual(at(put('chan¦'))?.[0], 'channelId');
  assert.ok(at(put('showT¦')).includes('showToast'));
  const fields = at(CODE.replace('    settings,\n', '    settings,\n    ¦\n'), true);
  assert.ok(fields.includes('description') && fields.includes('flux') && !fields.includes('name') && !fields.includes('settings') && !fields.includes('onBeforeMessageSend'), String(fields));
  assert.deepEqual(at(CODE.replace('default: "hey"', 'mark¦')), ['markers']);
  assert.deepEqual(at(CODE.replace('settings,\n', 'settings,\n    flux: { MESSAGE_C¦ },\n')), ['MESSAGE_CREATE']);
  assert.deepEqual(at(put('children.push(Menu.MenuItem({ id: "a", la¦ }))')), ['label']);
  assert.ok(at('import { ¦ } from "@utils/clipboard";', true).includes('copyWithToast'));
  assert.deepEqual(at('import { definePluginSettings } from "@api¦"'), ['@api/Settings']);
});
test('there is no list in a text, in a note or for a whole word', () => {
  for (const code of [put('// mess¦'), put('"mess¦"'), put('12¦'), put('¦'), put('/* mess¦ */')]) assert.equal(at(code), null, code);
  assert.equal(at(put('count¦')), null);
});
test('a known word has its meaning, and an unknown one has none', () => {
  const what = (code) => {
    const place = code.indexOf('¦');
    return meaning(code.replace('¦', ''), place, names)?.text;
  };
  assert.equal(what(CODE.replace('onBefore', 'on¦Before')), said.fields.onBeforeMessageSend[0]);
  assert.equal(what(put('message.con¦tent = 1')), said.members.message.content);
  assert.equal(what(put('settings.store.gree¦ting')), 'A setting of yours: What to say');
  assert.equal(what(put('nothing¦Here()')), undefined);
  assert.equal(what(put('"con¦tent"')), undefined);
  assert.deepEqual(list(settingsIn(CODE)), ['greeting']);
});
test('odd code gives no error and no endless search', () => {
  const start = performance.now();
  for (const code of ['', '{', '}}}', '"', '`${', '/*', '//', 'a.'.repeat(500), '{'.repeat(2000), 'definePlugin({'.repeat(200), CODE.slice(0, 300)])
    for (const place of [0, Math.floor(code.length / 2), code.length]) (offers(code, place, names, true), meaning(code, place, names));
  assert.ok(performance.now() - start < 3000, String(performance.now() - start));
});
