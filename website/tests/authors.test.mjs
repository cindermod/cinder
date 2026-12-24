import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaults } from '../admin/settings.mjs';
import { authorList, creditsFor, sourceCredits } from '../components/authors.mjs';

const names = { a1: 'Alice', b2: 'Bob', c3: 'Carol' };
const plugins = [
  ['One', ['a1', 'b2']],
  ['Two', ['b2', 'c3']],
];
const site = (pluginAuthors = {}, pluginCredits = {}) => ({ ...defaults, pluginAuthors, pluginCredits });
const shown = (s) => plugins.map(([name, ids]) => creditsFor(name, ids, names, s).map((c) => c.name));

test('authors keep their original names until the owner changes them', () => {
  assert.deepEqual(shown(site()), [['Alice', 'Bob'], ['Bob', 'Carol']]);
  assert.deepEqual(authorList(plugins, names, site()).map((p) => [p.name, p.plugins]), [
    ['Alice', ['One']],
    ['Bob', ['One', 'Two']],
    ['Carol', ['Two']],
  ]);
});
test('a renamed, anonymous or hidden author never gives the original name away', () => {
  const link = 'https://example.org/';
  const s = site({
    a1: { name: 'Al', link, show: 'shown' },
    b2: { name: 'Bobby', link, show: 'anonymous' },
    c3: { name: '', link, show: 'hidden' },
  });
  assert.deepEqual(shown(s), [['Al', 'Anonymous'], ['Anonymous']]);
  const list = authorList(plugins, names, s);
  assert.deepEqual(list.map((p) => [p.name, p.link, p.plugins]), [
    ['Al', link, ['One']],
    ['Anonymous', '', ['One', 'Two']],
  ]);
  assert.doesNotMatch(JSON.stringify(list), /Alice|Bob|Carol/);
});
test('a plugin can have its own list, also an empty one', () => {
  const s = site({}, { One: [{ name: 'Dana', link: '' }], Two: [] });
  assert.deepEqual(shown(s), [['Dana'], []]);
  assert.deepEqual(authorList(plugins, names, s).map((p) => p.name), ['Dana']);
});
test('authors with the same name and link become one, and unknown ids are left out', () => {
  const same = { name: 'Team', link: '', show: 'shown' };
  assert.deepEqual(shown(site({ a1: same, b2: same })), [['Team'], ['Team', 'Carol']]);
  assert.deepEqual(creditsFor('New', ['zz', 'a1'], names, site()), [{ name: 'Alice', link: '' }]);
});

test('a plugin that is hidden from the library is not in the author list', () => {
  const s = { ...site(), hiddenPlugins: ['Two'] };
  assert.deepEqual(authorList(plugins, names, s).map((p) => [p.name, p.plugins]), [
    ['Alice', ['One']],
    ['Bob', ['One']],
  ]);
  assert.deepEqual(authorList(plugins, names, { ...site(), hiddenPlugins: ['One', 'Two'] }), []);
});
test('the text about a source names its authors only while they are shown', () => {
  const link = 'https://example.org/';
  const named = (...s) => sourceCredits('One', ['a1', 'b2'], names, site(...s)).map((c) => c.name);
  assert.deepEqual(named(), ['Alice', 'Bob']);
  assert.deepEqual(
    named({ a1: { name: 'Al', link, show: 'shown' }, b2: { name: '', link: '', show: 'anonymous' } }),
    ['Al'],
  );
  assert.deepEqual(named({ a1: { name: '', link: '', show: 'hidden' } }), ['Bob']);
  // An own list may take somebody out. Somebody new in it didn't make the source.
  assert.deepEqual(named({}, { One: [{ name: 'Bob', link: '' }, { name: 'Dana', link: '' }] }), ['Bob']);
  assert.deepEqual(named({}, { One: [] }), []);
});
