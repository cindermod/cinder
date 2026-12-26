// What /docs-themes and /theme-builder take from Cinder's code, from names.json and from our example themes.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import * as md from './markdown.mjs';

// The older names that Cinder knows, and the brand colour with its shades, out of runtime/ui/themes.cpp.
export function fromCode(cpp) {
  const table = /& aliases\(\) \{.*?= \{\n(.*?)\n    \};/s.exec(cpp.replaceAll('\r', ''))?.[1] ?? '';
  const aliases = Object.fromEntries(
    [...table.matchAll(/^\s*\{"([^"]+)", \{([^}]+)\}\},$/gm)].map(([, old, now]) => [old, [...now.matchAll(/"([^"]+)"/g)].map((one) => one[1])]),
  );
  if (!table || Object.keys(aliases).length !== table.split('\n').filter((line) => line.trim() && !/^\s*\/\//.test(line)).length)
    throw new Error('themes.cpp: not clear what the older names stand for');
  const shades = /kBrandShades\[\] = \{([^}]+)\}/.exec(cpp)?.[1].match(/0x[0-9a-f]{6}/g)?.map((one) => `#${one.slice(2)}`);
  const blurple = /kBlurple = 0x([0-9a-f]{6});/.exec(cpp)?.[1];
  if (!blurple || shades?.[0] !== `#${blurple}`) throw new Error('themes.cpp: no brand colour with its shades');
  return { aliases, shades };
}

export function themeData(cpp, folder) {
  const { groups } = JSON.parse(readFileSync(path.join(folder, 'names.json'), 'utf8'));
  const examples = readdirSync(folder)
    .filter((file) => file !== 'names.json')
    .sort()
    .map((file) => ({ file, text: readFileSync(path.join(folder, file), 'utf8').replaceAll('\r', '') }))
    .map((one) => ({ ...one, name: /(?:"name": "|@name )([^"\n]+)/.exec(one.text)[1], what: /(?:"description": "|@description )([^"\n]+)/.exec(one.text)[1] }));
  const code = fromCode(cpp);
  // Every name that the page knows, with its colour in the dark theme if names.json has one. Discord has many more.
  const tokens = Object.fromEntries(Object.values(code.aliases).flat().map((name) => [name, '']));
  const all = groups.flatMap(({ names }) => names);
  for (const { name, label, what, dark, light } of all) {
    if (!label || !what || all.some((one) => one.name !== name && one.label === label)) throw new Error(`names.json: ${name} needs a label of its own and an explanation`);
    if (name === 'brand') continue; // Cinder's own word. It stands for many names.
    if (![dark, light].every((colour) => /^#[0-9a-f]{6}([0-9a-f]{2})?$/.test(colour))) throw new Error(`names.json: ${name} needs a dark and a light colour`);
    tokens[name] = dark.padEnd(9, 'f');
  }
  return { ...code, tokens, groups, examples };
}

const table = (head, rows) => md.html([{ type: 'table', rows: [head, ...rows] }]);

export function fillThemes(page, search, { aliases, groups, examples }) {
  const parts = {
    // ThemeLab.jsx draws the preview in here.
    lab: '<div id="theme-lab"><p class="theme-wait">The preview needs JavaScript. You can still copy <a href="#the-examples">the examples</a> without it.</p></div>',
    aliases: table(['Older name', 'What it changes in Cinder'], Object.entries(aliases).map(([old, now]) => [`\`${old}\``, now.map((one) => `\`${one}\``).join(', ')])),
    names: groups
      .map(({ title, names }) => `<h3>${title}</h3>` + table(['Name', 'What it colours'], names.map(({ name, what, checked }) => [`\`${name}\``, `${what}${checked ? ' **Checked.**' : ''}`])))
      .join(''),
    examples: examples
      .map(({ file, name, what, text }) => `<details><summary>${md.inline(name)}: ${md.inline(what)}</summary>${md.listing(text.trimEnd(), 'text', file)}</details>`)
      .join(''),
  };
  for (const [name, html] of Object.entries(parts)) {
    if (!page.html.includes(`<p>[${name}]</p>`)) throw new Error(`docs/pages/themes.md has no [${name}]`);
    page.html = page.html.replace(`<p>[${name}]</p>`, () => html);
  }
  for (const { names } of groups)
    for (const { name, what } of names) search.push([name, page.title, `${page.address}#what-each-name-colours`, md.plain(what)]);
}
