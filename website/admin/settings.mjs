export const pages = {
  home: 'Home',
  library: 'Plugins',
  builds: 'Builds',
  guide: 'Guide',
  developers: 'Developers',
  'dev-first-plugin': 'First plugin',
  'dev-events': 'Events',
  'dev-menus': 'Menus',
  'dev-native': 'Native code',
  'dev-platforms': 'Platforms',
  'dev-testing': 'Testing',
  security: 'Security',
  project: 'About',
  install: 'Install',
};
export const defaults = {
  announcement: '',
  accent: 'peach',
  homeTitle: 'Plugins for Discord Phoenix',
  homeButton: 'Install Cinder',
  hiddenMaps: [],
  hiddenDevices: [],
  hiddenChannels: [],
  hiddenPlugins: [],
  hiddenPages: [],
  hiddenNav: [],
  pageNotes: {},
  titles: {},
  mapNotes: {},
  pluginNotes: {},
  showScenery: true,
  showPlayground: true,
  showMapHistory: true,
};
export function settings(input) {
  function ensure(ok) {
    if (!ok) throw new Error('Invalid settings');
  }
  ensure(input && typeof input === 'object' && !Array.isArray(input));
  const result = {};
  for (const [key, base] of Object.entries(defaults)) {
    const value = input[key];
    const validID = (v) =>
      typeof v === 'string' && /^[a-zA-Z0-9._/-]{1,120}$/.test(v) && !Object.hasOwn(Object.prototype, v);
    if (Array.isArray(base)) {
      ensure(Array.isArray(value) && value.length <= 2000 && value.every(validID));
      result[key] = [...new Set(value)];
    } else if (typeof base === 'object') {
      ensure(
        value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length <= 2000,
      );
      result[key] = Object.fromEntries(
        Object.entries(value)
          .map(([id, text]) => {
            ensure(
              validID(id) &&
                typeof text === 'string' &&
                text.length <= (key === 'pageNotes' ? 10000 : 180),
            );
            return [id, text.trim()];
          })
          .filter(([, v]) => v),
      );
    } else {
      ensure(typeof value === typeof base);
      if (typeof value === 'string') ensure(value.length <= (key === 'announcement' ? 500 : 100));
      result[key] = value;
    }
  }
  ensure(['peach', 'mint', 'lavender'].includes(result.accent));
  ensure(!result.hiddenPages.includes('home'));
  return result;
}
