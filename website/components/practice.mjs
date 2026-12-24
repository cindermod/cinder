// What the practice Discord knows without a page: how a message is read, what is new, and what Robin says.

export const LONGEST = 2000; // as in Discord

// The course keeps the last three things that the plugin has shown or copied. Which ones are new?
export function newNotes(before, now) {
  if (before === now) return [];
  for (let kept = Math.min(before.length, now.length - 1); kept > 0; kept--)
    if (before.slice(-kept).every((note, i) => note === now[i])) return now.slice(kept);
  return now;
}

// A copied text comes with "Copied: " before it. It is no toast: Discord shows none for it.
export function noteOf(note) {
  const text = String(note);
  return text.startsWith('Copied: ') ? { kind: 'copy', text: text.slice(8) } : { kind: 'toast', text };
}

// "showTimestamps" is "Show Timestamps", as on Cinder's own page.
export const titleOf = (key) => key.replace(/(?<=[^A-Z])[A-Z]/g, ' $&').replace(/^./, (first) => first.toUpperCase());

export const emoji = [
  ['smile', '😄'], ['joy', '😂'], ['wink', '😉'], ['heart_eyes', '😍'], ['thinking', '🤔'], ['sunglasses', '😎'],
  ['sob', '😭'], ['scream', '😱'], ['wave', '👋'], ['thumbsup', '👍'], ['thumbsdown', '👎'], ['clap', '👏'],
  ['pray', '🙏'], ['eyes', '👀'], ['heart', '❤️'], ['fire', '🔥'], ['tada', '🎉'], ['sparkles', '✨'],
  ['coffee', '☕'], ['pizza', '🍕'], ['cat', '🐱'], ['rocket', '🚀'], ['white_check_mark', '✅'], ['x', '❌'],
];
const named = new Map(emoji);

const PIECES = [
  ['block', /```(?:[a-z0-9+-]{1,15}\n)?\n?([^]+?)\n?```/],
  ['code', /`([^`\n]+)`/],
  ['link', /(https?:\/\/[^\s<>]*[^\s<>.,:;!?'")\]])/],
  ['bold', /\*\*([^]+?)\*\*(?!\*)/],
  ['under', /__([^]+?)__(?!_)/],
  ['gone', /~~([^]+?)~~/],
  ['italic', /\*([^\s*](?:[^*\n]*[^\s*])?)\*/],
  ['italic', /(?<!\w)_([^\s_](?:[^_\n]*[^\s_])?)_(?!\w)/],
  ['emoji', /:([a-z_]+):/],
  ['mention', /(?<!\w)@(robin|ada|sam|you|everyone|here)\b/i],
  ['channel', /(?<!\w)#(general|rules)\b/],
];
const PLAIN = new Set(['block', 'code', 'link', 'emoji', 'mention', 'channel']);

// A message as a list of texts and pieces, { kind, text } or { kind, inside }. Never HTML.
export function readMessage(text, deep = 0) {
  const out = [];
  let rest = text;
  const add = (more) => more && (typeof out.at(-1) === 'string' ? out.push(out.pop() + more) : out.push(more));
  while (rest) {
    let first = null;
    if (deep < 4)
      for (const [kind, form] of PIECES) {
        const found = form.exec(rest);
        if (found && (!first || found.index < first.found.index)) first = { kind, found };
      }
    if (!first) {
      add(rest);
      break;
    }
    const { kind, found } = first;
    add(rest.slice(0, found.index));
    rest = rest.slice(found.index + found[0].length);
    if (kind === 'emoji' && !named.has(found[1])) add(found[0]);
    else if (kind === 'emoji') add(named.get(found[1]));
    else out.push(PLAIN.has(kind) ? { kind, text: found[1] } : { kind, inside: readMessage(found[1], deep + 1) });
  }
  return out;
}

// Only emoji, and not many: Discord shows them big.
export const isBig = (text) => /^(?:\s*(?:\p{Extended_Pictographic}\uFE0F?|:[a-z_]+:)\s*){1,27}$/u.test(text) && readMessage(text).every((piece) => typeof piece === 'string' && !/[a-z]/.test(piece));

// Robin answers the first message and then every other one.
export const answers = (sent) => sent % 2 === 1;
const LINES = [
  'o/ nice, it works!',
  'I like cinder a lot',
  'good morning! what does your plugin do?',
  'Can you send me the file when it is done?',
  '**wow**, try `a longer message` too',
  'brb, coffee ☕',
];
export const robinSays = (n) => LINES[n % LINES.length];

// Messages by the same person stand together for seven minutes.
export const together = (before, message) =>
  !!before && before.who === message.who && !message.reply && message.at - before.at < 7 * 60000;
