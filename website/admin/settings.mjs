import { marked } from './planned.mjs';

export const pages = {
  home: 'Home',
  library: 'Plugins',
  builds: 'Builds',
  developers: 'Developers',
  'dev-first-plugin': 'First plugin',
  'dev-events': 'Events',
  'dev-menus': 'Menus',
  'dev-native': 'Native code',
  'dev-platforms': 'Platforms',
  'dev-testing': 'Testing',
  docs: 'Docs',
  security: 'Security',
  project: 'About',
  contributing: 'Contribute',
  install: 'Install',
};
export const reviews = {
  unverified: 'Not verified',
  testing: 'Testing',
  verified: 'Verified by owner',
  outdated: 'Needs update',
};
export const authorStates = { shown: 'Shown', anonymous: 'Anonymous', hidden: 'Hidden' };
export const notices = { info: 'Info', success: 'Success', warning: 'Warning', critical: 'Critical' };
// Colours of the pin on the home page: the accent, or the one of an announcement.
export const pinTones = { accent: 'Accent colour', info: 'Blue', success: 'Green', warning: 'Yellow', critical: 'Red' };
export const pinLimits = { pinWord: 30, pinText: 80 };
// The plans on /changelog. A point has at most `text` characters, the bold start and the rest together.
export const plannedChoices = { built: 'The list that comes with the site', own: 'My own list', none: 'Show no plans' };
export const plannedLimits = { points: 12, text: 200 };
export const defaults = {
  announcement: '',
  announcementType: 'info',
  announcementTitle: '',
  announcementEnabled: true,
  accent: 'peach',
  homeTitle: 'Plugins for Discord Phoenix',
  homeButton: '', // empty: the site's own label, which follows components/release.json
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
  pluginAuthors: {},
  pluginCredits: {},
  showScenery: true,
  showPlayground: true,
  showMapHistory: true,
  pinEnabled: true,
  pinOwn: false, // false: pin.mjs writes the text
  pinWord: '',
  pinText: '',
  pinTone: 'accent',
  pinRelease: '', // the release that was out when the owner wrote the text
  planned: { show: 'built', version: '', points: [] }, // each point is {start, text}
};
// Older published revisions include the default button labels of their time.
// Keep custom labels and stored revision history intact.
export function publishedSettings(saved) {
  const view = { ...defaults, ...saved };
  if (['Install Cinder', 'Preview installation'].includes(view.homeButton)) view.homeButton = defaults.homeButton;
  return view;
}
// A service from before the pin or the plans refuses settings with their fields, so it doesn't get them back.
export const knowsPin = (saved) => Object.hasOwn(saved, 'pinEnabled');
export const knowsPlanned = (saved) => Object.hasOwn(saved, 'planned');
export function settingsFor(saved, draft) {
  const known = (key) => (key === 'planned' ? knowsPlanned(saved) : knowsPin(saved) || !key.startsWith('pin'));
  return Object.fromEntries(Object.entries(draft).filter(([key]) => known(key)));
}

// Each returns what is wrong, or nothing. The editor shows it, the server refuses the settings.
export function nameProblem(name, limit = 60) {
  if (typeof name !== 'string' || name.length > limit) return `Use at most ${limit} characters.`;
  // Emoji and some scripts need the two joiners. Everything else in these groups is invisible or turns the text around.
  if (/[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}]/u.test(name.replace(/[\u200c\u200d]/g, '')))
    return 'Remove the invisible characters.';
  if (name.trim() && !/[\p{L}\p{N}\p{P}\p{S}]/u.test(name)) return 'Use visible characters.';
}
export function pinProblem(text, limit) {
  const problem = nameProblem(text, limit);
  if (problem) return problem;
  if (/[<>]/.test(text)) return 'Use plain text without < and >.';
  // Some invisible characters count as letters or symbols. Emoji need the joiners and U+FE0F.
  if (/[\p{Default_Ignorable_Code_Point}\u2800]/u.test(text.replace(/\u200c|\u200d|\ufe0f/g, '')))
    return 'Remove the invisible characters.';
}
export function linkProblem(link) {
  if (typeof link !== 'string' || link.length > 300) return 'Use at most 300 characters.';
  if (!link.trim()) return;
  const wrong = 'Use a full address that starts with https://';
  if (!/^https:\/\/[^\s\\\p{C}]+$/iu.test(link.trim())) return wrong;
  let url;
  try {
    url = new URL(link.trim());
  } catch {
    return wrong;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.href.length > 300) return wrong;
}
export function pointProblem({ start, text }) {
  const { text: limit } = plannedLimits;
  const problem = pinProblem(start, limit) || pinProblem(text, limit);
  if (problem) return problem;
  if (!start.trim()) return 'Write the bold start.';
  if (start.length + text.length > limit) return `Use at most ${limit} characters for both together.`;
  for (const { kind, text: words, to } of marked(text))
    if (kind === 'link' ? linkProblem(to) : kind === 'text' && /\[[^\][]+\]\(/.test(words))
      return 'A link needs a full address: [text](https://example.org)';
}
export const plannedVersionProblem = (version) =>
  /^\d{1,4}(\.\d{1,4}){2}$/.test(version) ? undefined : 'Use a version like 1.0.2.';
/** Whether the plans can't be saved. A list that isn't shown may still be empty. */
export const plannedIsWrong = ({ show, version, points }) =>
  points.length > plannedLimits.points ||
  points.some((point) => !!pointProblem(point)) ||
  ((show === 'own' || version !== '') && !!plannedVersionProblem(version)) ||
  (show === 'own' && !points.length);
const cleanLink = (link) => link.trim() && new URL(link.trim()).href;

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
    const isMap = (v, limit) =>
      !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length <= limit;
    const only = (v, keys) =>
      isMap(v, keys.length) && keys.every((k) => Object.hasOwn(v, k) && typeof v[k] === 'string');
    const validID = (v) =>
      typeof v === 'string' && /^[a-zA-Z0-9._/-]{1,120}$/.test(v) && !Object.hasOwn(Object.prototype, v);
    // Unknown ids are kept: the site ignores them, and new plugins don't have to wait for an update of this service.
    if (key === 'pluginAuthors') {
      ensure(isMap(value, 2000));
      result[key] = {};
      for (const [id, author] of Object.entries(value)) {
        ensure(/^[a-f0-9]{12}$/.test(id) && only(author, ['name', 'link', 'show']));
        ensure(Object.hasOwn(authorStates, author.show));
        ensure(!nameProblem(author.name) && !linkProblem(author.link));
        const entry = { name: author.name.trim(), link: cleanLink(author.link), show: author.show };
        if (entry.name || entry.link || entry.show !== 'shown') result[key][id] = entry;
      }
      continue;
    }
    if (key === 'pluginCredits') {
      ensure(isMap(value, 2000));
      result[key] = {};
      for (const [id, credits] of Object.entries(value)) {
        ensure(validID(id) && Array.isArray(credits) && credits.length <= 20);
        result[key][id] = credits.map((credit) => {
          ensure(only(credit, ['name', 'link']) && credit.name.trim());
          ensure(!nameProblem(credit.name) && !linkProblem(credit.link));
          return { name: credit.name.trim(), link: cleanLink(credit.link) };
        });
      }
      continue;
    }
    if (key === 'planned') {
      const fields = ['show', 'version', 'points'];
      ensure(isMap(value, fields.length) && fields.every((field) => Object.hasOwn(value, field)));
      const { show, version, points } = value;
      ensure(typeof show === 'string' && Object.hasOwn(plannedChoices, show) && typeof version === 'string');
      ensure(Array.isArray(points) && points.every((point) => only(point, ['start', 'text'])) && !plannedIsWrong(value));
      result[key] = { show, version, points: points.map(({ start, text }) => ({ start: start.trim(), text: text.trim() })) };
      continue;
    }
    if (Object.hasOwn(pinLimits, key)) {
      ensure(!pinProblem(value, pinLimits[key]));
      result[key] = value.trim();
      continue;
    }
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
  ensure(Object.hasOwn(pinTones, result.pinTone));
  ensure(/^(\d[\w.+-]{0,39})?$/.test(result.pinRelease));
  ensure(!result.hiddenPages.includes('home'));
  return result;
}
