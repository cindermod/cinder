// The preview on /docs-themes reads themes with a parser of its own (components/themeFile.mjs). It has to give the same as Cinder's,
// runtime/ui/themes.cpp. Both are tested with runtime/test/theme_cases.json; the results in it come from themes.cpp.
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { nameIn, withColour, withName } from '../components/themeEdit.mjs';
import { BASES, convert, jsonTrouble, parseColour, readTheme, toHex } from '../components/themeFile.mjs';
import { blocks } from '../docs/markdown.mjs';
import { fromCode, themeData } from '../docs/themes.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (file) => readFileSync(path.join(root, file), 'utf8').replaceAll('\r', '');
const cpp = read('runtime/ui/themes.cpp');
const list = JSON.parse(read('runtime/test/theme_cases.json'));
const data = themeData(cpp, path.join(root, 'website/docs/themes'));
const names = { ...fromCode(cpp), tokens: list.tokens };

function give({ kind, text, file }, all = names) {
  const { name, author, description, colours, notes, over } = readTheme(file ? read(file) : text, kind, all);
  const out = { ...(name && { name }), ...(author && { author }), ...(description && { description }), colours, ...(notes.length && { notes }) };
  const maps = Object.fromEntries(over.map((map, i) => [BASES[i], Object.fromEntries([...map].map(([token, rgba]) => [token, toHex(rgba)]))]));
  for (const base of BASES) if (Object.keys(maps[base]).length) out[base] = maps[base];
  if (out.dark && out.midnight && out.darker && ['midnight', 'darker'].every((base) => JSON.stringify(sorted(out[base])) === JSON.stringify(sorted(out.dark)))) {
    out['all dark'] = out.dark;
    for (const base of ['dark', 'midnight', 'darker']) delete out[base];
  }
  return out;
}
const sorted = (one) => Object.entries(one).sort();

test('the page reads every theme as Cinder does', () => {
  assert.ok(list.cases.length > 100);
  for (const one of list.cases) assert.deepEqual(give(one), one.gives, one.what);
});

test('our examples work, can be read and are easy to read', () => {
  const files = readdirSync(path.join(root, 'website/docs/themes')).filter((file) => file !== 'names.json');
  const all = data.groups.flatMap((group) => group.names);
  assert.equal(data.examples.length, files.length);
  const parts = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255);
  const light = (hex) => parts(hex).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
  const contrast = (a, b) => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05);
  for (const { file, text, name, what } of data.examples) {
    assert.ok(list.cases.some((one) => one.file === `website/docs/themes/${file}`), `${file} is no case of theme_cases.json`);
    const theme = readTheme(text, file.split('.').at(-1), data);
    assert.deepEqual([theme.name, theme.description, theme.unknown, theme.wrong], [name, what, [], []], file);
    theme.over.slice(0, 2).forEach((over, base) => {
      const colour = (token) => (over.has(token) ? toHex(over.get(token)) : all.find((one) => one.name === token)[base ? 'light' : 'dark']);
      if (!over.size) return;
      for (const back of ['chat-background', 'background-base-lowest', 'background-surface-high'])
        for (const front of ['text-default', 'text-muted', 'text-strong', 'text-link'])
          assert.ok(contrast(colour(front), colour(back)) >= 4.5, `${file}, ${BASES[base]}: ${front} on ${back} is ${contrast(colour(front), colour(back)).toFixed(2)}`);
      assert.ok(contrast('#ffffff', colour('background-brand')) >= 4.5, `${file}: white on background-brand`);
    });
  }
});

test('the themes in the text of the page work', () => {
  const shown = blocks(read('website/docs/pages/themes.md')).filter((one) => one.type === 'code');
  assert.ok(shown.length >= 3);
  for (const { language, text } of shown) {
    const theme = readTheme(text, language, data);
    assert.ok(theme.colours, text);
    assert.deepEqual([theme.unknown, theme.wrong], [[], []], text);
  }
  const forms = /### Ways to write a colour\n(.*?)\n## /s.exec(read('website/docs/pages/themes.md'))[1];
  const written = [...forms.matchAll(/`([^`]+)`/g)].map((one) => one[1]);
  assert.deepEqual(written.filter((one) => parseColour(one) === null), ['red']);
});

test('one kind of file can become the other', () => {
  for (const { file, kind, text, what } of list.cases) {
    const theme = readTheme(file ? read(file) : text, kind, names);
    if (theme.notes.includes('not valid JSON')) continue;
    for (const to of ['json', 'css']) {
      const other = convert(theme, to, names);
      const again = readTheme(other.text, to, names);
      if (to === 'json') assert.equal(jsonTrouble(other.text), null, what);
      if (other.whole) assert.deepEqual(again.over.map((map) => [...map].sort()), theme.over.map((map) => [...map].sort()), what);
    }
  }
  for (const { file, text } of data.examples) assert.ok(convert(readTheme(text, file.split('.').at(-1), names), 'css', names).whole, file);
  const odd = readTheme('{"name": "a */ :root { --text-default: red } \\n@author B", "colors": {"text-default": "#111"}}', 'json', names);
  assert.equal(readTheme(convert(odd, 'css', names).text, 'css', names).colours, 1);
});

test('a colour field changes one value and leaves the rest', () => {
  const white = 0xfefdfcff;
  const put = (text, kind, name, base = 0) => withColour(text, kind, base, name, white, names);
  const json = '{\n  // mine\n  "colors": {\n    "brand": "#111", /* a */\n    "text-normal": "#222"\n  }\n}\n';
  assert.equal(put(json, 'json', 'brand'), json.replace('#111', '#fefdfc'));
  assert.equal(put(json, 'json', 'text-default'), json.replace('#222', '#fefdfc')); // by its older name
  assert.equal(put(json, 'json', 'text-link'), json.replace('{\n    "brand"', '{\n    "text-link": "#fefdfc",\n    "brand"'));
  assert.match(put(json, 'json', 'text-link', 1), /"base": "dark"[^]*"base": "light"[^]*"text-link": "#fefdfc"/);
  assert.equal(put('{"colors":{}}', 'json', 'brand'), '{"colors":{"brand": "#fefdfc"}}');
  assert.equal(put('{"themes": []}', 'json', 'brand'), '{"themes": [\n    {\n      "base": "dark",\n      "colors": {\n        "brand": "#fefdfc"\n      }\n    }\n  ]}');
  const css = '/* --text-link: #000; */\n:root { --mine: #111; --brand-500: var(--mine) }\n.theme-dark {\n  --text-link: #222 /* b */;\n}\n';
  assert.equal(put(css, 'css', 'text-link'), css.replace('#222', '#fefdfc'));
  assert.equal(put(css, 'css', 'brand'), css.replace('var(--mine)', '#fefdfc'));
  assert.equal(put(css, 'css', 'text-muted'), css.replace('b */;\n', 'b */;\n  --text-muted: #fefdfc;\n'));
  assert.equal(put(css, 'css', 'text-link', 1), `${css}\n.theme-light {\n  --text-link: #fefdfc;\n}\n`);
  assert.equal(put('', 'css', 'brand'), '.theme-dark {\n  --brand-experiment: #fefdfc;\n}\n');
  // Whatever somebody wrote: either the colour is in, with nothing else lost, or the field says no.
  let done = 0;
  for (const { file, kind, text: own, what } of list.cases) {
    const text = file ? read(file) : own;
    const before = readTheme(text, kind, names);
    if (before.notes.includes('not valid JSON')) continue;
    for (const base of [0, 1, 2])
      for (const name of ['brand', 'chat-background', 'text-default', 'text-link', 'mention-foreground']) {
        const next = put(text, kind, name, base);
        if (next === null) continue;
        done++;
        const after = readTheme(next, kind, names);
        // A name in CSS goes on to the end of its line, so there may be colours in it.
        const fields = (theme) => [theme.name, theme.author].map((one) => one.replace(/#\w+/g, '#'));
        assert.deepEqual(fields(after), fields(before), what);
        if (name !== 'brand') assert.equal(after.over[base].get(name), white, `${what}: ${name} in ${BASES[base]}\n${next}`);
        for (const token of before.over[base].keys()) assert.ok(after.over[base].has(token), `${what}: ${token} is lost\n${next}`);
      }
  }
  assert.ok(done > 1000, `only ${done}`);
});

test('any name can be added, also one that this page does not know', () => {
  const white = 0xfefdfcff;
  const json = '{\n  "colors": {\n    "brand": "#111"\n  }\n}\n';
  assert.equal(withName(json, 'json', 0, 'some-new-name', white, names), json.replace('{\n    "brand"', '{\n    "some-new-name": "#fefdfc",\n    "brand"'));
  assert.equal(withName('.theme-dark {\n  --brand-500: #111;\n}\n', 'css', 0, 'some-new-name', white, names), '.theme-dark {\n  --brand-500: #111;\n  --some-new-name: #fefdfc;\n}\n');
  assert.equal(readTheme(withName(json, 'json', 0, 'text-normal', white, names), 'json', names).over[0].get('text-default'), white); // an older name
  assert.equal(withName(json.replace('brand', 'constructor'), 'json', 0, 'text-link', white, names)?.includes('constructor'), true);
  for (const [words, name] of [['text-default', 'text-default'], [' --Text-Default: ', 'text-default'], ['var(--a-b)', 'a-b'], ['"brand",', null], ['a b', null], ['', null], ['-', null], ['a--b', null], ['x: red', null], ['a"b', null], ['<b>', null], ['__proto__', null], ['a'.repeat(81), null]])
    assert.equal(nameIn(words), name, words);
});

test('every name has what its field needs', () => {
  const all = data.groups.flatMap((group) => group.names);
  assert.equal(all.filter(({ main }) => main).length, 10);
  assert.equal(new Set(all.map(({ name }) => name)).size, all.length);
  for (const { name, label } of all) assert.ok(label.length <= 24, name);
  assert.ok(!Object.hasOwn(data.tokens, 'brand'));
  const folder = mkdtempSync(path.join(tmpdir(), 'cinder-names-'));
  try {
    const colours = { dark: '#111111', light: '#eeeeee' };
    const only = (...names) => (writeFileSync(path.join(folder, 'names.json'), JSON.stringify({ groups: [{ title: 'A', names }] })), themeData(cpp, folder));
    assert.equal(only({ name: 'a-b', label: 'A', what: 'It.', ...colours }).tokens['a-b'], '#111111ff');
    assert.throws(() => only({ name: 'a-b', what: 'It.', ...colours }), /a-b needs a label/);
    assert.throws(() => only({ name: 'a-b', label: 'A', what: 'It.', ...colours }, { name: 'a-c', label: 'A', what: 'It.', ...colours }), /needs a label of its own/);
    assert.throws(() => only({ name: 'a-b', label: 'A', what: 'It.', dark: 'red', light: '#fff' }), /needs a dark and a light colour/);
  } finally {
    rmSync(folder, { recursive: true });
  }
});

test('mistakes in JSON are named with their line', () => {
  for (const [text, words] of [
    ['{\n  "name": "A"\n  "colors": {}\n}', /^Line 2: There’s a comma or a } missing/],
    ['{\n  "colors": {\n    "brand": "#fff",\n  }\n}', /^Line 3: .*Remove this comma/],
    ['{\n  name: "A"\n}', /^Line 2: A name is missing here. Put it in double quotes/],
    ["{\n  'name': 'A'\n}", /^Line 2: Use straight double quotes/],
    ['{\n  “name”: "A"\n}', /^Line 2: Use straight double quotes/],
    ['{\n  "name": "A\n}', /^Line 2: The text that starts here/],
    ['{\n  "name" "A"\n}', /^Line 2: There’s a colon missing/],
    ['{\n  "name": "A"', /^Line 1: The { on this line has no matching }/],
    ['{} x', /^Line 1: The theme ends before this/],
    ['', /^Line 1: The file has to start with a {/],
    ['[]', /^Line 1: The file has to start with a {/],
    ['/* x', /^A comment starts/],
    [`{"x": ${'['.repeat(600)}${']'.repeat(600)}}`, /can’t read|too many brackets/],
  ])
    assert.match(jsonTrouble(text) ?? 'nothing', words, text.slice(0, 60));
  for (const { kind, text, what } of list.cases)
    if (kind === 'json' && text !== undefined) assert.equal(!!jsonTrouble(text), readTheme(text, kind, names).notes.includes('not valid JSON'), what);
});

test('a change in themes.cpp that nobody can read stops the build', () => {
  assert.throws(() => fromCode(cpp.replace('{"text-normal", {"text-default"}},', '{"text-normal", more()},')), /older names/);
  assert.throws(() => fromCode(cpp.replace('kBlurple = 0x5865f2', 'kBlurple = 0x5865f3')), /brand/);
});
