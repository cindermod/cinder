import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { find } from '../components/docsSearch.mjs';
import { build, guideOf, PAGES } from '../docs/build.mjs';
import { allExports, exportsOf, shapes } from '../docs/exports.mjs';
import { blocks, html, inline, sentences } from '../docs/markdown.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const core = `const FIELD_FEATURES = {
        flux: null, "chatBarButton": "slot",
    };
const MENU_FEATURES = {
        "message": "menu.message",
    };
const OptionType = Object.freeze({ STRING: 0 });`;
const guide = '# Guide\n\n## API\n\n| Module | What |\n|---|---|\n| `@api/Fake` | One. Two. Three. Four. |\n\n### definePlugin fields\n\n- `flux`: all about it.\n\n## Next\n\nText.\n';
const good = '# Start\n\nWhat this is.\n\n## Fields {group: fields}\n\n- `flux`: events.\n- `chatBarButton`: a button.\n\n' +
  '## Types {group: types}\n\n- `STRING`: a text.\n\n## Menus {group: menus}\n\n- `message`: a message.\n\n## `@api/Fake`\n\n### `run(fast)`\n\nRuns.\n';
const make = (start = good, more = {}) =>
  build({
    sources: { ...Object.fromEntries(PAGES.map((page) => [page || 'start', '# Page\n\nText.\n'])), start },
    exports: { '@api/Fake': ['run'] }, core, guide, version: '1.0.0', ...more,
  });

test('a description for everything, and nothing else', () => {
  const { pages, search } = make();
  assert.match(pages[''].html, /id="api-fake-run"/);
  assert.match(pages[''].html, /<summary>All details/);
  assert.ok(search.some(([name, from, address]) => name === 'run' && from === '@api/Fake' && address === '/docs#api-fake-run'));
  assert.throws(() => make(good, { exports: { '@api/Fake': ['run', 'stop'] } }), /exports stop, and no page describes it/);
  assert.throws(() => make(good, { exports: { '@api/Fake': [] } }), /run is described, but not in the code/);
  assert.throws(() => make(good, { exports: { '@api/Fake': ['run'], '@api/New': ['x'] } }), /@api\/New exports x/);
  assert.throws(() => make(good, { exports: { '@api/Fake': ['run'], 'cinder/new': [] } }), /cinder\/new exports nothing/);
  assert.throws(() => make(good.replace('- `chatBarButton`: a button.\n', '')), /knows chatBarButton/);
  assert.throws(() => make(`${good}\n## \`@api/Gone\`\n\nText.\n`), /no module @api\/Gone/);
  assert.throws(() => make(`${good}\n- \`run\`: again.\n`), /described twice/);
});

test('what the next version brings', () => {
  const later = good.replace('- `flux`: events.', '- `flux`: events.\n- `soon` {since: 1.1.0}: later.');
  assert.match(make(later).pages[''].html, /soon<\/code><span class="tag next">from the next version/);
  assert.throws(() => make(later, { version: '1.1.0' }), /soon is described, but not in the code/);
  const there = make(later, { version: '1.10.0', core: `${core}\nsoon` });
  assert.doesNotMatch(there.pages[''].html, /next version/);
});

test('what is put in from the code', () => {
  const sources = (fields) => ({ ...Object.fromEntries(PAGES.map((page) => [page || 'start', '# Page\n\nText.\n'])), start: good, fields });
  const list = `${core}\nconst FEATURES = Object.fromEntries([\n        ["clipboard", "copy", "Copy text"],\n    ]);`;
  const { pages } = make(good, { core: list, sources: sources('# Fields\n\nText.\n\n[features]\n') });
  assert.match(pages.fields.html, /All 1 words<.*<code>clipboard<\/code>: Copy text/);
  assert.throws(() => make(good, { sources: sources('# Fields\n\nText.\n\n[others]\n') }), /nothing was put in for \[others\]/);
  const { field } = guideOf('## definePlugin fields\n\n- `a() { b; }` / `c`: for one with `d`.\n\n## Next\n');
  assert.deepEqual(['a', 'c', 'd'].map((name) => !!field(name)), [true, true, false]);
});

test('paragraphs stay short', () => {
  assert.throws(() => make(good.replace('Runs.', 'One. Two. Three. Four.')), /3 sentences/);
  assert.throws(() => make(good.replace('events.', 'One. Two. Three. Four.')), /3 sentences/);
  assert.deepEqual(sentences('Use `a.b. C` or 1.5 (e.g. This. One). Then go.'), ['Use `a.b. C` or 1.5 (e.g. This. One).', 'Then go.']);
});

test('text can’t become a tag', () => {
  assert.equal(inline('`<b>` & **x** <i>'), '<code>&lt;b&gt;</code> &amp; <strong>x</strong> &lt;i&gt;');
  assert.equal(inline("it's `it's`"), "it’s <code>it's</code>");
  assert.match(html(blocks('1. a\n\ntext\n\n2. b')), /<ol><li>a.*<ol start="2"><li>b/s);
  assert.doesNotMatch(html(blocks('```tsx\n<img src="x">\n```')), /<img/);
});

test('exports and members come from the code', () => {
  assert.deepEqual(exportsOf('export const a = 1; export function b() {} export { c as d } from "x"; export default 1;').sort(), ['a', 'b', 'd', 'default']);
  assert.deepEqual(exportsOf('export * from "@a/b"; export * as c from "x";', 'index.js', (module) => (module === '@a/b' ? ['one', 'default'] : [])), ['c', 'one']);
  assert.throws(() => exportsOf('export * from "x";'), /can’t be listed/);
  const { found } = shapes('export const Store = { get: id => id, _own() {}, name: 1 }; export function go(a, b = 2) {}');
  assert.deepEqual(found, { Store: { has: ['get(id)', 'name'] }, go: { params: 'a, b = 2' } });
});

test('the examples import only what exists', () => {
  const root = path.join(here, '../../runtime/js');
  const exports = { ...allExports(root), fflate: exportsOf(readFileSync(path.join(root, '../tools/libraries/fflate.js'), 'utf8')) };
  const wrong = [];
  for (const page of PAGES) {
    const source = readFileSync(path.join(here, '../docs/pages', `${page || 'start'}.md`), 'utf8');
    for (const [, names, module] of source.matchAll(/^import (?:\w+, )?\{([^}]+)\} from "([^"]+)";/gm))
      for (const name of names.split(',').map((one) => one.trim())) if (!exports[module]?.includes(name)) wrong.push(`${page}: ${name} from ${module}`);
  }
  assert.deepEqual(wrong, []);
});

test('the pages fit the code', () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'docs-'));
  try {
    const { status, stderr } = spawnSync(process.execPath, [path.join(here, '../docs/build.mjs'), folder], { encoding: 'utf8' });
    assert.equal(status, 0, stderr);
    const api = JSON.parse(readFileSync(path.join(folder, 'docs-api.json'), 'utf8'));
    assert.match(api.find(([names, module]) => module === '@webpack/common' && names.includes('ChannelRouter'))[3], /transitionToChannel/);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('the search puts the name before the text', () => {
  const index = [['a', '@api/X', '/docs#1', 'shows a toast'], ['showToast', '@webpack/common', '/docs#2', ''], ['b', '@api/Y', '/docs#3', 'x']];
  assert.deepEqual(find(index, 'toast').map(([name]) => name), ['showToast', 'a']);
  assert.deepEqual(find(index, 'Toast common').map(([name]) => name), ['showToast']);
  assert.deepEqual(find(index, 'nothing'), []);
});
