// Makes generated/docs.json (the pages of /docs) and generated/docs-search.json from the texts in docs/pages and the code.
//   node docs/build.mjs FOLDER
// Everything the modules export needs a description, and everything described has to exist. Otherwise this stops.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { allExports, shapeOf } from './exports.mjs';
import * as md from './markdown.mjs';
import { fillThemes, themeData } from './themes.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO = 'https://github.com/cindermod/cinder/blob/main/';
const GUIDE = 'docs/writing-plugins.md';

// The order in the menu. pages.json has the titles and descriptions for search engines.
export const PAGES = ['', 'files', 'fields', 'settings', 'messages', 'interface', 'data', 'imports', 'native', 'testing', 'vencord', 'themes'];
export const addressOf = (page) => (page ? `/docs-${page}` : '/docs');

const versionOf = (text) => text.split('.').map(Number);
const before = (a, b) => {
  const [x, y] = [versionOf(a), versionOf(b)];
  const i = x.findIndex((part, at) => part !== y[at]);
  return i >= 0 && x[i] < y[i];
};

function marks(text) {
  const match = /^(.*?)\s*\{([a-z][^{}]*)\}$/s.exec(text);
  if (!match) return [text, {}];
  return [match[1], Object.fromEntries(match[2].split(';').map((one) => {
    const [key, ...value] = one.split(':');
    return [key.trim(), value.join(':').trim() || true];
  }))];
}

const spans = (text) => [...text.matchAll(/`([^`]+)`/g)].map((one) => one[1]);
export const nameOf = (call) => /^["\w$.@/-]+/.exec(call)?.[0].replaceAll('"', '') ?? '';

// The names that cinder.js knows itself, by the group that describes them.
export function known(core) {
  const keys = (name) => {
    const body = new RegExp(`const ${name} = \\{(.*?)\\n    \\};`, 's').exec(core)?.[1].replace(/\/\/.*/g, '');
    if (!body) throw new Error(`cinder.js has no ${name}`);
    return [...body.matchAll(/(?:^|[,{]\s*|\n\s*)"?([\w-]+)"?:/g)].map((one) => one[1]);
  };
  const types = /const OptionType = Object\.freeze\(\{([^}]+)\}/.exec(core)?.[1];
  if (!types) throw new Error('cinder.js has no OptionType');
  return { fields: keys('FIELD_FEATURES'), menus: keys('MENU_FEATURES'), types: [...types.matchAll(/(\w+):/g)].map((one) => one[1]) };
}

// The things a system can or can't do, each with what it is.
export function featuresOf(core) {
  const body = /const FEATURES = Object\.fromEntries\(\[(.*?)\n    \]/s.exec(core)?.[1] ?? '';
  const all = [...body.matchAll(/^\s*\["([^"]+)", "[^"]*", "([^"]*)"/gm)].map((one) => [one[1], one[2]]);
  if (!all.length) throw new Error('cinder.js has no FEATURES');
  return all;
}

// The details that docs/writing-plugins.md already has: a row of its table of modules, a bullet about a field or a section.
export function guideOf(source) {
  const list = md.blocks(source);
  const rows = new Map(list.filter((one) => one.type === 'table').flatMap((one) => one.rows).map(([name, text]) => [name.replaceAll('`', ''), text]));
  const at = list.findIndex((one) => one.type === 'heading' && one.text === 'definePlugin fields');
  const to = list.findIndex((one, i) => i > at && one.type === 'heading');
  const bullets = list.slice(at + 1, to).filter((one) => one.type === 'list').flatMap((one) => one.items);
  // Only the names a bullet starts with: later ones are just mentioned.
  const field = (name) => bullets.find((one) => spans(/^(?:`[^`]+`(?:,? (?:or|and) |, | ?\/ ?)?)*/.exec(one)[0]).some((span) => nameOf(span) === name));
  const section = (title) => {
    const start = list.findIndex((one) => one.type === 'heading' && one.text === title);
    if (start < 0) return undefined;
    const end = list.findIndex((one, i) => i > start && one.type === 'heading' && one.level <= list[start].level);
    return list.slice(start + 1, end < 0 ? undefined : end);
  };
  return { rows, field, section };
}

const guideLink = (address) => {
  if (/^https?:/.test(address)) return address;
  if (address.startsWith('#')) return REPO + GUIDE + address;
  return REPO + path.posix.normalize(`docs/${address}`);
};

export function build({ sources, exports, core, guide, version, themes, shape = () => ({}) }) {
  const names = known(core);
  const details = guideOf(guide);
  const wrong = [];
  const seen = new Map(); // "module name" -> page
  const search = [];
  const api = []; // [names, from, address, html] of everything described, for the MCP server (../mcp/build.mjs)
  const pages = {};

  function note(flags) {
    const badges = [];
    if (flags.since && before(version, flags.since)) badges.push('<span class="tag next">from the next version</span>');
    if (flags.on) badges.push(`<span class="tag">${md.inline(flags.on)}</span>`);
    if (flags.stub) badges.push('<span class="tag stub">does nothing here</span>');
    return badges.join('');
  }

  function fold(title, blocks, link) {
    return `<details><summary>${title}</summary>${md.html(blocks, link, { cut: true })}</details>`;
  }

  for (const page of PAGES) {
    const file = page || 'start';
    const list = md.blocks(sources[file] ?? '');
    if (list[0]?.type !== 'heading' || list[1]?.type !== 'paragraph') throw new Error(`${file}.md: needs a title and a first paragraph`);
    const [title, lead] = list;
    const sections = [];
    const ids = new Set();
    const id = (text) => {
      const one = md.slug(text);
      if (ids.has(one)) wrong.push(`${file}.md: two parts are called ${text}`);
      ids.add(one);
      return one;
    };
    const intro = []; // what stands before the first part
    let section, module, group, entry;
    const add = (what) => (entry ?? section)?.parts.push(what) ?? intro.push(what);
    const wrap = (what) => {
      try {
        return what();
      } catch (e) {
        wrong.push(`${file}.md: ${e.message}`);
        return '';
      }
    };

    const refOf = (name) => (module ? `${module} ${name}` : group === 'fields' ? name : `${group} ${name}`);
    function describe(calls, flags, text) {
      const found = calls.map(nameOf);
      for (const name of found) {
        const key = module ? `${module} ${name}` : group ? `${group} ${name}` : undefined;
        if (!key) continue;
        if (seen.has(key)) wrong.push(`${file}.md: ${key} is described twice`);
        seen.set(key, page);
        const later = flags.since && before(version, flags.since);
        const there = module ? exports[module]?.includes(name) : group === 'inner' ? Object.hasOwn(exports, name) : names[group]?.includes(name) || new RegExp(`\\b${name.replace(/[^\w-]/g, '.')}\\b`).test(core);
        if (!there && !later) wrong.push(`${file}.md: ${key} is described, but not in the code`);
      }
      return found;
    }

    for (const block of list.slice(2)) {
      if (block.type === 'heading' && block.level === 2) {
        const [text, flags] = marks(block.text);
        const own = text.replaceAll('`', '');
        module = Object.hasOwn(exports, own) ? own : undefined;
        if (!module && /^(@|cinder\/)/.test(own)) wrong.push(`${file}.md: there is no module ${own}`);
        group = flags.group;
        entry = undefined;
        section = { id: id(own), title: own, parts: [], module, flags };
        sections.push(section);
        search.push([md.curly(own), module ? 'module' : title.text, `${addressOf(page)}#${section.id}`, '']);
        if (module && details.rows.has(module) && !flags.noguide)
          section.after = wrap(() => fold('All details', [{ type: 'paragraph', text: details.rows.get(module) }], guideLink));
      } else if (block.type === 'heading') {
        const [text, flags] = marks(block.text);
        const calls = spans(text);
        const isEntry = (module || group) && text.startsWith('`');
        const own = isEntry ? describe(calls, flags) : [text];
        entry = { id: id(isEntry ? refOf(own[0]) : module && !text.includes('`') ? `${module} ${text}` : text), own, from: module ?? group, calls: isEntry ? calls : undefined, text, flags, parts: [] };
        section.parts.push(entry);
        if (isEntry && calls.length === own.length && module) {
          entry.shape = own.map((name) => shape(module, name));
          entry.calls = calls.map((call, i) => (call === own[i] && entry.shape[i]?.params !== undefined ? `${call}(${entry.shape[i].params})` : call));
        }
        for (const name of own) search.push([md.plain(name), module ?? group ?? title.text, `${addressOf(page)}#${entry.id}`, entry]);
        const more = flags.guide ? details.section(flags.guide) : group === 'fields' && details.field(own[0]);
        if (flags.guide && !more && !(flags.since && before(version, flags.since))) wrong.push(`${file}.md: ${GUIDE} has no part "${flags.guide}"`);
        if (more) entry.after = wrap(() => fold('All details', typeof more === 'string' ? [{ type: 'paragraph', text: more }] : more, guideLink));
      } else if (block.type === 'list' && (module || group) && block.items.every((item) => item.startsWith('`'))) {
        entry = undefined;
        const items = block.items.map((item) => {
          const match = /^((?:`[^`]+`(?:, )?)+)(?:\s*\{([^}]*)\})?: (.+)$/s.exec(item);
          if (!match) {
            wrong.push(`${file}.md: not clear what this describes: ${item.slice(0, 80)}`);
            return '';
          }
          const flags = match[2] ? marks(`x {${match[2]}}`)[1] : {};
          const calls = spans(match[1]);
          const own = describe(calls, flags);
          const ref = id(refOf(own[0]));
          for (const name of own) search.push([name, module ?? group, `${addressOf(page)}#${ref}`, flags.inner ? 'For Cinder itself.' : md.plain(md.sentences(match[3])[0])]);
          if (md.sentences(match[3]).length > 3) wrong.push(`${file}.md: more than 3 sentences: ${item.slice(0, 80)}`);
          const has = calls.length === 1 && module && !flags.short && shape(module, own[0]).has;
          const html = `${calls.map((call) => `<code>${md.inline(call.replaceAll('`', ''))}</code>`).join(', ')}${note(flags)}: ${md.inline(match[3])}${has?.length ? members(has) : ''}`;
          api.push([own, module ?? group, `${addressOf(page)}#${ref}`, `<p>${html}</p>`]);
          return `<li id="${ref}">${html}</li>`;
        });
        section.parts.push(`<ul class="names">${items.join('')}</ul>`);
      } else {
        if (entry && block.type === 'paragraph') entry.first ??= block.text;
        add(wrap(() => md.html([block])));
      }
    }

    const showEntry = (one) => {
      if (typeof one === 'string') return one;
      const anchor = `<a class="anchor" href="#${one.id}" aria-label="Link to this part">#</a>`;
      const tags = note(one.flags);
      if (!one.calls) return `<section class="part" id="${one.id}"><h3>${md.inline(one.text)}${tags}${anchor}</h3>${one.parts.join('')}${one.after ?? ''}</section>`;
      const call = one.calls.some((text, i) => text !== one.own[i]) ? `<pre class="call" tabindex="0"><code>${md.code(one.calls.join('\n'))}</code></pre>` : '';
      const has = one.shape?.length === 1 && one.shape[0]?.has?.length ? members(one.shape[0].has) : '';
      const html = `<section class="part" id="${one.id}"><h3>${one.own.map((name) => `<code>${md.inline(name)}</code>`).join(', ')}${tags}${anchor}</h3>${call}${one.parts.join('')}${has}${one.after ?? ''}</section>`;
      api.push([one.own, one.from, `${addressOf(page)}#${one.id}`, html]);
      return html;
    };
    pages[page] = {
      title: title.text,
      address: addressOf(page),
      sections: sections.map(({ id: to, title: text }) => [to, md.curly(text)]),
      html:
        `<h1>${md.inline(title.text)}</h1><p class="lead">${md.inline(lead.text)}</p>${intro.join('')}` +
        sections
          .map((one) => `<section id="${one.id}"${one.module ? ' class="module"' : ''}><h2>${one.module ? `<code>${one.title}</code>` : md.inline(one.title)}${note(one.flags)}</h2>` +
            `${one.parts.map(showEntry).join('')}${one.after ?? ''}</section>`)
          .join('\n'),
    };
  }

  // Every export has to be described, or be on the list of Cinder's inner parts ("## Inner parts {group: inner}").
  for (const [module, all] of Object.entries(exports)) {
    if (seen.has(`inner ${module}`)) continue;
    if (!all.length) wrong.push(`${module} exports nothing, and isn't on the list of inner parts`);
    for (const name of all) if (!seen.has(`${module} ${name}`)) wrong.push(`${module} exports ${name}, and no page describes it`);
  }
  for (const [group, all] of Object.entries(names))
    for (const name of all) if (!seen.has(`${group} ${name}`)) wrong.push(`cinder.js knows ${name} (${group}), and no page describes it`);
  // Where each module is described, for the page about imports.
  const module = (name, short) => `<li><a href="${short}"><code>${name}</code></a></li>`;
  const table = Object.keys(exports)
    .filter((name) => !seen.has(`inner ${name}`))
    .map((name) => module(name, search.find(([title, kind]) => title === name && kind === 'module')?.[2]))
    .join('');
  pages.imports.html = pages.imports.html.replace('<p>[modules]</p>', `<ul class="modules">${table}</ul>`);
  // What a plugin can write into `requires`, from cinder.js.
  if (pages.fields.html.includes('<p>[features]</p>')) {
    const all = featuresOf(core);
    pages.fields.html = pages.fields.html.replace('<p>[features]</p>', () =>
      `<details><summary>All ${all.length} words</summary><ul>${all.map(([name, what]) => `<li><code>${md.inline(name)}</code>: ${md.inline(what)}</li>`).join('')}</ul></details>`);
  }
  if (themes) fillThemes(pages.themes, search, themes);
  for (const { address, html } of Object.values(pages))
    for (const [, left] of html.matchAll(/<p>\[(\w+)\]<\/p>/g)) wrong.push(`${address}: nothing was put in for [${left}]`);
  if (wrong.length) throw new Error(`/docs doesn't fit the code:\n  ${wrong.join('\n  ')}`);

  return {
    pages,
    api,
    search: search.map(([name, from, address, text]) => [name, from, address, typeof text === 'string' ? text : md.plain(text.first ? md.sentences(text.first)[0] : '')]),
  };
}

const ENUMS = '@vencord/discord-types/enums';
// An enum has its values by name and its names by value.
const valuesOf = (one) => Object.keys(one ?? {}).filter((key) => Number.isNaN(Number(key))).map((key) => `${key} = ${JSON.stringify(typeof one[key] === 'bigint' ? String(one[key]) : one[key])}`);

const members = (has) => `<details class="has"><summary>What it has (${has.length})</summary><ul>${has.map((one) => `<li><code>${md.inline(one)}</code></li>`).join('')}</ul></details>`;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = process.env.CINDER_SOURCE ?? path.join(here, '../..');
  const read = (file) => readFileSync(path.join(root, file), 'utf8');
  const sources = Object.fromEntries(PAGES.map((page) => [page || 'start', readFileSync(path.join(here, 'pages', `${page || 'start'}.md`), 'utf8')]));
  const modules = path.join(root, 'runtime/js');
  // The build makes this one out of the version (runtime/tools/embed_js.py).
  const exports = { ...allExports(modules), 'cinder/version': ['gitHash', 'version'] };
  const { version } = JSON.parse(readFileSync(path.join(here, '../components/release.json'), 'utf8'));
  const enums = await import(pathToFileURL(path.join(modules, `${ENUMS}.js`)).href);
  const themes = themeData(read('runtime/ui/themes.cpp'), path.join(here, 'themes'));
  const { pages, search, api } = build({
    sources, exports, version, core: read('runtime/js/cinder.js'), guide: read(GUIDE),
    themes, shape: (module, name) => (module === ENUMS ? { has: valuesOf(enums[name]) } : shapeOf(module, name, modules)),
  });
  const count = Object.values(exports).flat().length;
  writeFileSync(path.join(process.argv[2], 'docs.json'), JSON.stringify(pages) + '\n');
  writeFileSync(path.join(process.argv[2], 'docs-search.json'), JSON.stringify(search) + '\n');
  writeFileSync(path.join(process.argv[2], 'docs-api.json'), JSON.stringify(api) + '\n');
  writeFileSync(path.join(process.argv[2], 'themes.json'), JSON.stringify(themes) + '\n'); // for components/ThemeLab.jsx
  console.log(`${Object.keys(exports).length} modules with ${count} exports on ${PAGES.length} pages of /docs`);
}
