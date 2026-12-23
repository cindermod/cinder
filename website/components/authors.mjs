// Who a plugin's authors are on the website: the names from the source with the owner's changes from /admin.
export const anonymous = 'Anonymous';

// `ids` come with the plugin, `names` maps them to the names in the source.
export function creditsFor(plugin, ids, names, site) {
  const own = Object.hasOwn(site.pluginCredits, plugin) && site.pluginCredits[plugin];
  const credits = own
    ? own
    : ids.flatMap((id) => {
        const { name = '', link = '', show = 'shown' } = site.pluginAuthors[id] || {};
        if (show === 'hidden' || !names[id]) return [];
        if (show === 'anonymous') return [{ name: anonymous, link: '' }];
        return [{ name: name || names[id], link }];
      });
  // Two authors can have the same name now, and two anonymous ones look the same.
  const seen = new Set();
  return credits.filter(({ name, link }) => {
    const key = name + '\n' + link;
    return !seen.has(key) && seen.add(key);
  });
}

// The plugin's authors for a text about where it comes from. An own list can name other people as well, so it only
// takes names away here.
export function sourceCredits(plugin, ids, names, site) {
  const shown = new Set(creditsFor(plugin, ids, names, site).map((c) => c.name));
  return creditsFor(plugin, ids, names, { ...site, pluginCredits: {} }).filter(
    ({ name }) => name !== anonymous && shown.has(name),
  );
}

// Everybody who is shown, with their plugins. `plugins` is a list of [name, ids]. A plugin that isn't in the library
// has no place to link to, so it doesn't count.
export function authorList(plugins, names, site) {
  const people = new Map();
  const hidden = new Set(site.hiddenPlugins);
  for (const [plugin, ids] of plugins.filter(([name]) => !hidden.has(name)))
    for (const { name, link } of creditsFor(plugin, ids, names, site)) {
      const key = name + '\n' + link;
      if (!people.has(key)) people.set(key, { key, name, link, plugins: [] });
      people.get(key).plugins.push(plugin);
    }
  const order = (a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' });
  for (const person of people.values()) person.plugins.sort(order);
  return [...people.values()].sort(
    (a, b) => (a.name === anonymous) - (b.name === anonymous) || order(a.name, b.name),
  );
}
