// The last step of ../build.py. Makes what the MCP server answers with, and llms-full.txt, out of the finished pages and lists:
//   node mcp/build.mjs GENERATED PUBLIC  ->  PUBLIC/static/mcp.txt (JSON) and PUBLIC/llms-full.txt
// Both are public, like the pages they come from. No author names: those follow the owner's settings, which a file can't.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { markdown } from './text.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SITE = 'https://cinder.inimi.dev';
const RAW = 'https://raw.githubusercontent.com/cindermod/cinder/main/';
const REPO = 'https://github.com/cindermod/cinder';
export const SYSTEMS = ['Windows', 'macOS', 'Linux'];
// It names plugins that aren't out yet, and list_plugins says the same about the others.
const LEFT_OUT = new Set(['docs/plugin-status.md']);

export function start(read) {
  return read('website/mcp/start.md').replaceAll('\r', '').replace(/@@file:([\w./]+)@@/g, (_, file) => read(`website/examples/${file}`).replaceAll('\r', '').trim());
}

// The short name of a file in the repository: docs/themes.md is "themes", docs/portable-plugin/README.md is "portable-plugin".
const nameOf = (file) => file.replace(/\/README\.md$/, '').replace(/^.*\//, '').replace(/\.md$/, '').toLowerCase();

const fullLinks = (text, file) =>
  text.replace(/\]\((?!https?:|mailto:)([^)\s#]*)(#[^)\s]*)?\)/g, (_, to, part = '') =>
    `](${RAW}${to ? path.posix.normalize(path.posix.join(path.posix.dirname(file), to)) : file}${part})`);

const marks = {
  text: ({ text }) => text,
  bold: ({ text }) => `**${text}**`,
  code: ({ text }) => '`' + text + '`',
  link: ({ text, to }) => `[${text}](${to.startsWith('/') ? SITE : ''}${to})`,
};
const written = (pieces) => pieces.map((piece) => marks[piece.kind](piece)).join('');
// Every version that is out, newest first. The plans aren't in it: they follow the owner's settings.
const history = (released) =>
  ['# Cinder changelog', ...released.flatMap(({ version, day, parts }) => [
    `## Cinder ${version}`, ...(day ? [day] : []),
    ...parts.flatMap(({ title, texts, items }) => [
      ...(title ? [`### ${title}`] : []), ...texts.map(written), ...(items.length ? [items.map((item) => `- ${written(item)}`).join('\n')] : []),
    ]),
  ])].join('\n\n');

export function make({ read, pages, chapters, api, plugins, notes, missing, release, folders, agents, guides, changelog }) {
  const docs = [];
  const add = (name, address, text, page) => {
    if (docs.some((one) => one.name === name)) throw new Error(`Two docs are called ${name}`);
    const title = /^# (.+)$/m.exec(text)?.[1].replace(/[`*]/g, '');
    if (!title) throw new Error(`${name} has no title`);
    docs.push({ name, title, address, page, text });
  };
  for (const { address, html } of Object.values(pages)) add(address.slice(1), SITE + address, markdown(html, address), 'docs');
  for (const [name, { html }] of Object.entries(chapters)) add(name, `${SITE}/${name}`, markdown(html, `/${name}`), name);
  add('agents', `${SITE}/agents.txt`, agents.trim());
  add('changelog', `${SITE}/changelog`, history(changelog.released), 'changelog');
  for (const file of guides)
    if (!LEFT_OUT.has(file)) add(nameOf(file), RAW + file, fullLinks(read(file).replaceAll('\r', ''), file).trim());
  return {
    format: 1,
    cinder: release.version,
    systems: release.released ? release.systems : [],
    planned: changelog.planned && { version: changelog.planned.version, items: changelog.planned.items.map(written) },
    start: start(read),
    docs,
    api: api.map(([names, from, address, html]) => ({ names, from, address: SITE + address, text: markdown(html, address) })),
    plugins: plugins.map(([name, description, states]) => ({
      name, description, states, privacy: [], security: [], ...notes[name],
      source: `${REPO}/tree/${release.released ? `v${release.version}` : 'main'}/runtime/plugins/${folders[name]}`,
    })),
    missing: missing.map(([name, reason]) => ({ name, reason })),
  };
}

export const full = ({ cinder, docs }) =>
  [`# All of Cinder's docs in one file`, `For Cinder ${cinder}. The pages one by one: ${SITE}/llms.txt`,
    ...docs.map(({ name, address, text }) =>
      `---\n\nFrom ${address}\n\n${text}${name === 'changelog' ? `\n\nWhat is planned next is on ${address}` : ''}`)].join('\n\n') + '\n';

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [generated, output] = process.argv.slice(2);
  const read = (file) => readFileSync(path.join(here, '../..', file), 'utf8');
  const made = (name) => JSON.parse(readFileSync(path.join(generated, `${name}.json`), 'utf8'));
  const listed = readFileSync(path.join(output, 'llms.txt'), 'utf8').split('\n## Documentation\n')[1];
  const guides = [...listed.matchAll(/\]\(([^)]+)\)/g)].map(([, to]) => to.slice(RAW.length));
  const data = make({
    read, guides, pages: made('docs'), chapters: made('chapters'), api: made('docs-api'), plugins: made('plugins'), notes: made('notes'),
    missing: made('missing'), folders: made('folders'), release: JSON.parse(read('website/components/release.json')),
    agents: readFileSync(path.join(output, 'agents.txt'), 'utf8'), changelog: made('changelog'),
  });
  const text = JSON.stringify(data) + '\n';
  writeFileSync(path.join(output, 'static/mcp.txt'), text);
  writeFileSync(path.join(output, 'llms-full.txt'), full(data));
  console.log(`${data.docs.length} docs, ${data.api.length} parts of the API and ${data.plugins.length} plugins for AI tools, ${Math.round(text.length / 1000)} kB`);
}
