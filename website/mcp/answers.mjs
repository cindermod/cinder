// What the tools of the MCP server answer. Every answer comes out of the data that ./build.mjs made: a name that isn't in it gives
// the list of names, never a file or an address.
import { readFileSync } from 'node:fs';
import { sections } from './text.mjs';

const { tools: list } = JSON.parse(readFileSync(new URL('tools.json', import.meta.url), 'utf8'));
export const LIMIT = 40000; // characters in one answer
const PAGE = 24000; // a longer page gives its beginning and its sections
const SYSTEMS = ['Windows', 'macOS', 'Linux'];

// Only plain strings: every AI tool can do that.
export const tools = list.map(({ name, title, description, input }) => ({
  name,
  title,
  description,
  inputSchema: {
    type: 'object',
    properties: Object.fromEntries(Object.entries(input).map(([key, one]) => [key, { type: 'string', description: one.description }])),
    required: Object.keys(input).filter((key) => input[key].required),
    additionalProperties: false,
  },
  annotations: { title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
}));

export const instructions =
  'Cinder is a client mod with plugins and themes for Phoenix, Discord’s native desktop app. This server gives read-only access to Cinder’s own docs. ' +
  'Writing a plugin or a theme? Call start_here first. Then use search_docs and read_doc to find out how something is done, and get_api for every ' +
  'name you want to use: Cinder’s API is like Vencord’s but smaller, so don’t guess. list_plugins and get_plugin show what already exists. ' +
  'For what is new in each version and what is planned next, use read_doc with the name "changelog".';

export class Problem extends Error {} // its text is for the reader

const lower = (text) => text.toLowerCase();
const words = (text) => lower(text).split(/[^\p{L}\p{N}@/$_.-]+/u).map((one) => one.replace(/^[.-]+|[.-]+$/g, '')).filter(Boolean).slice(0, 8);
const plain = (text) => text.replace(/```\n?/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[`*#]/g, '').replace(/\s+/g, ' ').trim();

// Looks a name up without regard to capitals.
const named = (all, name, of = (one) => one.name) => all.find((one) => of(one) === name) ?? all.find((one) => lower(of(one)) === lower(name));

const bare = (title) => title.replace(/ - .*$/, ''); // without "from the next version"

// Names that somebody may have meant: those that have the text, or a good part of its beginning.
function near(names, text, most = 8) {
  const wanted = lower(text).replace(/[^\p{L}\p{N}]/gu, '');
  if (!wanted) return [];
  const all = names.map((name) => [name, lower(name).replace(/[^\p{L}\p{N}]/gu, '')]);
  const start = wanted.slice(0, Math.max(4, Math.ceil(wanted.length / 2)));
  const found = [...all.filter(([, one]) => one.includes(wanted)), ...all.filter(([, one]) => one.length > 2 && wanted.includes(one)), ...all.filter(([, one]) => one.startsWith(start))];
  return [...new Set(found.map(([name]) => name))].slice(0, most);
}
const meant = (names) => (names.length ? ` Did you mean ${names.join(', ')}?` : '');

function cut(text, more) {
  if (text.length <= LIMIT) return text;
  return `${text.slice(0, text.lastIndexOf('\n', LIMIT - 400))}\n\n[Cut here: too long for one answer. ${more}]`;
}

const isOut = (version, now) => {
  const [one, other] = [version, now].map((text) => text.split('.').map(Number));
  const at = one.findIndex((part, i) => part !== other[i]);
  return at < 0 || one[at] < other[at];
};

// Takes the data and gives the tools. `site` has the owner's settings: what they hid isn't here, and their own texts are.
export function answers(data) {
  const whole = (doc) => ({ ...doc, parts: sections(doc.text) });
  const docs = data.docs.map(whole);
  const placesOf = (doc) => doc.parts.map((part) => ({ doc, title: part.title, name: lower(part.title), body: lower(part.own), own: part.own }));
  const places = docs.flatMap(placesOf);
  const apiNames = [...new Set(data.api.flatMap(({ names }) => names))];
  const modules = [...new Set(data.api.map(({ from }) => from).filter((from) => /^(?:@|cinder\/)/.test(from)))];

  // The changelog begins with the plans: the owner's own list, none, or the one that was built. Not once their version is out.
  function withPlans(doc, site) {
    const plans = site.planned === undefined ? data.planned : site.planned;
    if (doc.name !== 'changelog' || !plans || (data.systems.length && isOut(plans.version, data.cinder))) return doc;
    const [title, ...rest] = doc.text.split('\n\n');
    const text = `## Planned for Cinder ${plans.version}\n\nThis isn’t out yet. These are plans: they can change or move to a later version.\n\n${plans.items.map((item) => `- ${item}`).join('\n')}`;
    return whole({ ...doc, text: [title, text, ...rest].join('\n\n') });
  }
  const shownDocs = (site) => docs.filter(({ page }) => !page || !site.pages.has(page)).map((doc) => withPlans(doc, site));
  const allDocs = (site) => shownDocs(site).map(({ name, title }) => `- ${name}: ${title}`).join('\n');
  const shownPlugins = (site) =>
    site.pages.has('library') ? [] : data.plugins.filter(({ name }) => !site.plugins.has(name)).map((one) => ({ ...one, description: site.notes[one.name] || one.description }));
  const states = (plugin) => SYSTEMS.map((system, i) => `${system}: ${plugin.states[i]}`).join(', ');
  const out = `Cinder ${data.cinder} is out for ${SYSTEMS.filter((_, i) => data.systems.includes(['windows', 'mac', 'linux'][i])).join(', ') || 'no system yet'}.`;

  return {
    start_here: () => data.start,

    search_docs({ query }, site) {
      const wanted = words(query);
      if (!wanted.length) throw new Problem('The query doesn’t contain any words.');
      const found = [];
      const fixed = places.filter(({ doc: { name, page } }) => name !== 'changelog' && !(page && site.pages.has(page)));
      for (const place of [...fixed, ...shownDocs(site).filter(({ name }) => name === 'changelog').flatMap(placesOf)]) {
        let points = 0;
        let hits = 0;
        for (const word of wanted) {
          const point = place.name === word ? 60 : place.name.includes(word) ? 30 : place.body.includes(word) ? 10 : 0;
          points += point;
          if (point) hits++;
        }
        // All of the words together are worth more than one of them in a title.
        if (hits) found.push([hits * 100 + points - Math.min(9, place.body.length / 1000), place]);
      }
      if (!found.length) throw new Problem(`Nothing matches these words. Try fewer or different ones. The pages are:\n${allDocs(site)}`);
      found.sort(([a], [b]) => b - a);
      const most = found[0][0] >= 200 ? found.filter(([points]) => points >= 200) : found;
      const lines = most.slice(0, 10).map(([, { doc, title, own }]) => {
        const text = plain(own.slice(own.indexOf('\n') + 1));
        const at = Math.max(0, Math.min(...wanted.map((word) => lower(text).indexOf(word)).filter((i) => i >= 0), text.length) - 60);
        const bit = at < text.length ? text.slice(at, at + 220) : text.slice(0, 220);
        return `- name "${doc.name}", section "${title}" (${doc.title})\n  ${bit}`;
      });
      return `${lines.length} of ${found.length} matches. Use read_doc to read one.\n\n${lines.join('\n')}`;
    },

    read_doc({ name, section }, site) {
      const doc = named(shownDocs(site), name.trim().replace(/^\/|\.(?:md|txt)$/g, ''));
      if (!doc) throw new Problem(`There is no page with this name. The pages are:\n${allDocs(site)}`);
      const titles = () => doc.parts.slice(1).filter(({ level }) => level <= 3).map(({ level, title }) => `${'  '.repeat(Math.max(0, level - 2))}- ${title}`).join('\n');
      const from = `From ${doc.address}`;
      if (section?.trim()) {
        const title = section.trim().replace(/^#+\s*|[`*]/g, '');
        const part = named(doc.parts, title, (one) => one.title) ?? named(doc.parts, title, (one) => bare(one.title));
        if (!part) throw new Problem(`"${doc.name}" has no section with this title.${meant(near(doc.parts.map((one) => one.title), title))} Its sections are:\n${titles()}`);
        return cut(`${from}\n\n${part.text}`, 'Ask for one of the sections inside of this one.');
      }
      if (doc.text.length <= PAGE) return `${from}\n\n${doc.text}`;
      const head = doc.text.slice(0, 6000);
      return `${from}\n\nThis page is long, so here is its beginning. Ask for one of these sections:\n${titles()}\n\n${head.slice(0, head.lastIndexOf('\n\n'))}\n\n[The page continues. Ask for a section.]`;
    },

    get_api({ name }, site) {
      if (site.pages.has('docs')) throw new Problem('The plugin reference isn’t available at the moment. Use read_doc with the name "writing-plugins" to read the guide.');
      const asked = name.trim().replace(/^["'`]+|["'`]+$/g, '').replace(/\(.*$/s, '');
      const module = modules.find((one) => lower(one) === lower(asked));
      if (module) {
        const text = docs.flatMap(({ page, parts }) => (page === 'docs' ? parts : [])).find(({ title }) => bare(title) === module)?.text ?? '';
        const names = data.api.filter(({ from }) => from === module).flatMap((one) => one.names);
        return cut(`Module ${module}: ${names.join(', ')}\n\n${text}`, 'Ask for one of the names above.');
      }
      const has = (one, wanted) => one.names.some((own) => lower(own) === lower(wanted) || lower(`${one.from} ${own}`) === lower(wanted));
      let found = data.api.filter((one) => has(one, asked));
      // RestAPI.get is described at RestAPI.
      if (!found.length && asked.includes('.')) found = data.api.filter((one) => has(one, asked.split('.')[0]));
      if (!found.length) throw new Problem(`Cinder doesn’t have anything with this name that a plugin can use.${meant(near([...apiNames, ...modules], asked))} Use search_docs to find out how something is done.`);
      return cut(found.map(({ from, address, text }) => `${/^(?:@|cinder\/)/.test(from) ? `From "${from}"` : `Kind: ${from}`} (${address})\n\n${text}`).join('\n\n---\n\n'), 'Ask for one name together with its module.');
    },

    list_plugins({ query = '' }, site) {
      const wanted = words(query);
      const found = shownPlugins(site).filter((one) => wanted.every((word) => lower(`${one.name} ${one.description}`).includes(word)));
      if (!found.length) throw new Problem('None of Cinder’s plugins match these words. Try fewer or different ones, or use get_plugin with the name of a Vencord plugin.');
      return cut(`${out} ${found.length} plugins:\n\n${found.map((one) => `- ${one.name}: ${one.description} (${states(one)})`).join('\n')}`, 'Use a query.');
    },

    get_plugin({ name }, site) {
      const plugins = shownPlugins(site);
      const plugin = named(plugins, name.trim());
      if (plugin) {
        const notes = (what, all) => `${what}: ${all.length ? all.join(' ') : 'the plugin declares nothing.'}`;
        return [`# ${plugin.name}`, plugin.description, `${out} State of this plugin. ${states(plugin)}.`, notes('Privacy', plugin.privacy), notes('Security', plugin.security), `Source: ${plugin.source}`].join('\n\n');
      }
      const gone = site.pages.has('vencord') || site.plugins.has(name.trim()) ? undefined : named(data.missing, name.trim());
      if (gone) return `Cinder doesn't have ${gone.name}. ${gone.reason}`;
      throw new Problem(`There is no plugin with this name in Cinder.${meant(near(plugins.map((one) => one.name), name))} Use list_plugins to see all of them.`);
    },
  };
}

// Looks at the arguments and calls the tool. Throws a Problem with a text for the reader.
export function call(tool, given, able, site) {
  const { properties, required } = tool.inputSchema;
  const args = given ?? {};
  if (typeof args !== 'object' || Array.isArray(args)) throw new Problem('The arguments must be an object.');
  for (const key of Object.keys(args)) {
    if (!Object.hasOwn(properties, key)) throw new Problem(`${tool.name} takes ${Object.keys(properties).join(' and ') || 'nothing'}.`);
    if (args[key] !== null && typeof args[key] !== 'string') throw new Problem(`${key} must be text.`);
    if (args[key]?.length > 200) throw new Problem(`${key} may have at most 200 characters.`);
  }
  for (const key of required) if (!args[key]?.trim()) throw new Problem(`${tool.name} needs ${key}.`);
  return able[tool.name](Object.fromEntries(Object.entries(args).filter(([, value]) => value !== null)), site);
}
