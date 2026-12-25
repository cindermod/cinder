// The preview on /docs-themes reads themes with a parser of its own (components/themeFile.mjs). It has to give the same as Cinder's,
// runtime/ui/themes.cpp. Both are tested with runtime/test/theme_cases.json; the results in it come from themes.cpp.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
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

test('mistakes in JSON are named with their line', () => {
  for (const [text, words] of [
    ['{\n  "name": "A"\n  "colors": {}\n}', /^Line 2: A comma or a } is missing/],
    ['{\n  "colors": {\n    "brand": "#fff",\n  }\n}', /^Line 3: .*Take this comma away/],
    ['{\n  name: "A"\n}', /^Line 2: A name is missing here. It has to stand in double quotes/],
    ["{\n  'name': 'A'\n}", /^Line 2: Use straight double quotes/],
    ['{\n  “name”: "A"\n}', /^Line 2: Use straight double quotes/],
    ['{\n  "name": "A\n}', /^Line 2: A text starts here/],
    ['{\n  "name" "A"\n}', /^Line 2: A colon is missing/],
    ['{\n  "name": "A"', /^Line 1: The { of this line has no }/],
    ['{} x', /^Line 1: The theme has ended already/],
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
