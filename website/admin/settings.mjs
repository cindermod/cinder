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
export const reviews = {
  unverified: 'Not verified',
  testing: 'Testing',
  verified: 'Verified by owner',
  outdated: 'Needs update',
};
export const notices = { info: 'Info', success: 'Success', warning: 'Warning', critical: 'Critical' };
export const defaults = {
  announcement: '',
  announcementType: 'info',
  announcementTitle: '',
  announcementEnabled: true,
  accent: 'peach',
  homeTitle: 'Plugins for Discord Phoenix',
  homeButton: 'Preview installation',
  hiddenMaps: [],
  hiddenDevices: [],
  hiddenChannels: [],
  hiddenPlugins: [],
  hiddenPages: [],
  hiddenNav: [],
  pageNotes: {},
  titles: {},
  mapNotes: {},
  mapReviews: {},
  pluginNotes: {},
  showScenery: true,
  showPlayground: true,
  showMapHistory: true,
};
// Older published revisions include the original default button label.
// Keep custom labels and stored revision history intact.
export function publishedSettings(saved) {
  const view = { ...defaults, ...saved };
  if (view.homeButton === 'Install Cinder') view.homeButton = defaults.homeButton;
  return view;
}

export function settings(input) {
  function ensure(ok) {
    if (!ok) throw new Error('Invalid settings');
  }
  ensure(input && typeof input === 'object' && !Array.isArray(input));
  ensure(Object.keys(input).every((key) => Object.hasOwn(defaults, key)));
  const result = {};
  for (const [key, base] of Object.entries(defaults)) {
    const value = input[key];
    if (key === 'mapReviews') {
      ensure(
        value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length <= 2000,
      );
      for (const [hash, review] of Object.entries(value)) {
        ensure(
          /^[a-f0-9]{64}$/.test(hash) && typeof review === 'string' && Object.hasOwn(reviews, review),
        );
      }
      result[key] = { ...value };
      continue;
    }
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
  ensure(Object.hasOwn(notices, result.announcementType));
  ensure(['peach', 'mint', 'lavender'].includes(result.accent));
  ensure(!result.hiddenPages.includes('home'));
  return result;
}
