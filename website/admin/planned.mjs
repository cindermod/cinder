// The plans on top of /changelog: the list from docs/releases/next.txt, the owner's own one, or none. The service, the
// page and the editor all use this.
const MARK = /\*\*(?=\S)([^*]+)(?<=\S)\*\*|`([^`\s](?:[^`]*[^`\s])?)`|\[([^\][]+)\]\((https:\/\/[^\s()]+)\)/g;

/** The pieces of a text, {kind, text, to}: `**bold**`, `` `code` `` and `[text](https://...)`. The rest stays text, as in changelog.py. */
export function marked(text) {
  const found = [];
  let end = 0;
  const add = (kind, words, to = '') => words && found.push({ kind, text: words, to });
  for (const mark of text.matchAll(MARK)) {
    const [all, bold, code, link, to] = mark;
    add('text', text.slice(end, mark.index));
    add(bold ? 'bold' : code ? 'code' : 'link', bold || code || link, to);
    end = mark.index + all.length;
  }
  add('text', text.slice(end));
  return found;
}

/** The owner's points as pieces. The start is bold. */
export const itemsOf = (points) =>
  points.map(({ start, text }) => [
    { kind: 'bold', text: start, to: '' },
    ...marked(text && (/^[,.:;!?]/.test(text) ? '' : ' ') + text),
  ]);

const written = {
  text: ({ text }) => text,
  bold: ({ text }) => `**${text}**`,
  code: ({ text }) => '`' + text + '`',
  link: ({ text, to }) => `[${text}](${to.startsWith('/') ? 'https://cinder.inimi.dev' : ''}${to})`,
};
/** The other way round: what the owner starts with is the list from next.txt. */
export const pointsOf = (items) =>
  items.map(([first, ...rest]) => ({ start: first.text, text: rest.map((piece) => written[piece.kind](piece)).join('').trim() }));

/** Whether a version like 1.0.2 is out. */
export function isOut(version, release) {
  if (!release.released) return false;
  const [one, other] = [version, release.version].map((text) => text.split('.').map((part) => parseInt(part, 10)));
  const at = [0, 1, 2].find((i) => one[i] !== other[i]);
  return at === undefined || one[at] < other[at];
}

/** {version, items} to show, or null for none. `built` is the list from next.txt, or null. */
export function plansFor({ show, version, points }, release, built) {
  if (show === 'built') return built;
  return show === 'own' && !isOut(version, release) ? { version, items: itemsOf(points) } : null;
}
