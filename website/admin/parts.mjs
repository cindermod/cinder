// The parts of a page that the owner decides. nginx puts them into the page before it sends it (README.md, "What
// people see first"), and the page draws them with the same functions afterwards. Every text is the owner's, so it gets escaped.
import { notices } from './settings.mjs';
import { pinFor, releaseNow } from './pin.mjs';
import { plansFor } from './planned.mjs';

const escape = (text) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The inside of the pin's place. `pin` comes from pinFor(). */
export function pinHTML(pin) {
  // An empty line keeps the buttons below where they are when the owner switched the pin off.
  if (!pin) return '<span class="status-pin none" aria-hidden="true"></span>';
  const word = pin.word && `<strong>${escape(pin.word)}</strong> `;
  return `<span class="status-pin" data-notice="${escape(pin.tone)}">${word}${escape(pin.text)}</span>`;
}

const marks = {
  info: 'M12 11v6 M12 7v.25',
  success: 'M7 12l3.5 3.5L17 9',
  warning: 'M12 7v6 M12 17v.25',
  critical: 'M8.5 8.5l7 7 M15.5 8.5l-7 7',
};

/** The announcement on top of every page, or '' for none. */
export function announcementHTML(site, preview = false) {
  const { announcement, announcementTitle = '', announcementType: type } = site;
  if (!announcement.trim() || !(preview || site.announcementEnabled)) return '';
  const role = preview ? 'group' : type === 'critical' ? 'alert' : 'status';
  const title = announcementTitle.trim() && `<b>${escape(announcementTitle.trim())}</b>`;
  return (
    `<div class="announcement" data-notice="${escape(type)}" role="${role}"><div><strong>` +
    '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
    `stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><path d="${marks[type]}"></path></svg>` +
    `${notices[type]}</strong><div>${title}${escape(announcement.trim())}</div></div></div>`
  );
}

const pieces = {
  text: ({ text }) => escape(text),
  bold: ({ text }) => `<strong>${escape(text)}</strong>`,
  code: ({ text }) => `<code>${escape(text)}</code>`,
  link: ({ text, to }) => `<a href="${escape(to)}">${escape(text)}</a>`,
};
/** The plans on top of /changelog, or '' for none. `plans` comes from plansFor(). */
export function plannedHTML(plans) {
  if (!plans) return '';
  const points = plans.items.map((item) => `<li>${item.map((piece) => pieces[piece.kind](piece)).join('')}</li>`);
  return (
    `<section class="planned" id="next" aria-labelledby="planned"><h2 id="planned">Planned for ${escape(plans.version)}</h2>` +
    `<p>These are plans. They can change or move to a later version.</p><ul>${points.join('')}</ul></section>`
  );
}

/** Data for a script element. Nothing in a text can end the element or start a comment in it. */
export const dataJSON = (data) =>
  JSON.stringify(data).replace(/[<>&\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

/** What the admin service answers at /page/<name>, or undefined. `data` is the same as at /api/site. The page says for
 * which release it was built, because the service doesn't know. */
export function part(name, data, version) {
  if (name === 'settings') return dataJSON(data);
  if (name === 'announcement') return announcementHTML(data.settings) || ' ';
  if (!/^(\d[\w.+-]{0,39})?$/.test(version ?? '-')) return;
  const release = { released: !!version, version };
  if (name === 'pin') return pinHTML(pinFor(data.settings, release));
  // nginx keeps what was built when the answer is empty. A space replaces it with nothing.
  if (name === 'planned') return data.settings.planned.show === 'built' ? '' : plannedHTML(plansFor(data.settings.planned, release, null)) || ' ';
}

/** The place for a part in the built page. nginx replaces all of it, with `otherwise` if the service doesn't answer.
 * Without nginx these are comments, and `otherwise` is what people see. */
export const include = (name, otherwise, query = '') =>
  `<!--# block name="${name}" -->${otherwise}<!--# endblock --><!--# include virtual="/page/${name}${query}" stub="${name}" -->`;

const forRelease = (release) => '?release=' + (release.released ? encodeURIComponent(release.version) : '');

/** The pin as it is built, with the text for that release until nginx knows better. */
export const pinInclude = (html, release) => include('pin', html, forRelease({ ...release, version: releaseNow(release) }));

/** The plans as they are built, from next.txt. */
export const plannedInclude = (html, release) => include('planned', html || ' ', forRelease(release));
