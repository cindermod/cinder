// What a line says, for every line that can stand in the editor. Ours have a sentence of their own in the steps. For a
// line that the reader wrote we only say what we know for certain: the words in it. We never guess what it is for.
import { explain, given, isCloser } from './course.mjs';

const WORDS = [
  ['onBeforeMessageSend', 'onBeforeMessageSend is called by Cinder before each message that you send.'],
  ['message.content', 'message.content is the text of the message.'],
  ['message.author', 'message.author is the person who wrote the message.'],
  ['settings.store', 'settings.store has what is chosen in the plugin’s settings.'],
  ['showToast', 'showToast shows a short message on the screen.'],
  ['copyWithToast', 'copyWithToast copies a text and says so on the screen.'],
  ['definePluginSettings', 'definePluginSettings makes the settings of a plugin.'],
  ['definePlugin', 'definePlugin hands the plugin over to Cinder.'],
  ['MESSAGE_CREATE', 'MESSAGE_CREATE is what Discord calls a new message.'],
  ['channelId', 'channelId is the number of the channel.'],
  ['authors', 'authors is the list of the people who made the plugin.'],
  ['description', 'description is a sentence that tells people what it does.'],
  ['replaceAll', 'replaceAll looks for a text and puts another one there, every time it finds it.'],
  ['replace', 'replace looks for a text and puts another one there, only the first time.'],
  ['includes', 'includes asks if something is in there. The answer is yes or no.'],
  ['startsWith', 'startsWith asks if the text begins like this.'],
  ['endsWith', 'endsWith asks if the text ends like this.'],
  ['toUpperCase', 'toUpperCase makes all letters big.'],
  ['toLowerCase', 'toLowerCase makes all letters small.'],
  ['trim', 'trim takes away the spaces at both ends.'],
  ['split', 'split cuts a text into a list of pieces.'],
  ['join', 'join makes one text out of a list.'],
  ['push', 'push adds something at the end of a list.'],
  ['length', 'length is how long a text or a list is.'],
  ['Math.random', 'Math.random gives a random number from 0 up to 1.'],
  ['Math.floor', 'Math.floor cuts off what comes after the decimal point.'],
  ['console.log', 'console.log writes a note for you. Other people don’t see it.'],
  ['import', 'import fetches a ready-made piece.'],
  ['if', 'if asks a question. What follows only happens if the answer is yes.'],
  ['else', 'else says what happens when the answer was no.'],
  ['return', 'return ends the function here. If something stands after it, that is the answer.'],
  ['const', 'const gives something a name. The name keeps standing for the same thing.'],
  ['let', 'let gives something a name, and you can put something else there later.'],
  ['function', 'function starts a set of instructions.'],
  ['for', 'for does something several times.'],
  ['while', 'while does something again and again, as long as the answer is yes.'],
  ['await', 'await waits until something is ready.'],
  ['=>', 'The arrow => makes a small function: what goes in stands before it, what happens stands after it.'],
  ['===', '=== asks if both sides are the same.'],
  ['!==', '!== asks if the two sides are different.'],
  ['&&', '&& means “and”.'],
  ['||', '|| means “or”.'],
  ['+=', '+= adds the right side to what is on the left.'],
  ['=', 'The = puts what is on the right into what is on the left.'],
];
// The same sentences for the list in the editor: words that stand alone, and what comes behind a dot.
const LANGUAGE = ['import', 'if', 'else', 'return', 'const', 'let', 'function', 'for', 'while', 'await'];
const METHODS = ['replaceAll', 'replace', 'includes', 'startsWith', 'endsWith', 'toUpperCase', 'toLowerCase', 'trim', 'split', 'join', 'push', 'length'];
export const getWords = () => Object.fromEntries([['language', LANGUAGE], ['methods', METHODS]].map(([kind, list]) => [kind, WORDS.filter(([word]) => list.includes(word))]));
const PART = /[A-Za-z_$][\w$]*|=>|[!=]==|&&|\|\||\+=|(?<![=!<>+*/-])=(?![=>])/g;
const inText = /"(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|`[^`]*`?/g;

// The sentences for the known words of a line, in the order of the line and at most three.
export function wordsOf(line) {
  const code = line.replace(inText, '""').replace(/\/\/.*/, '');
  const parts = [...code.matchAll(PART)];
  const found = [];
  for (const [i, { 0: part, index }] of parts.entries()) {
    const next = parts[i + 1];
    const pair = next && code.slice(index, next.index + next[0].length);
    const hit = WORDS.find(([word]) => word === pair) ?? WORDS.find(([word]) => word === part);
    if (hit && !found.includes(hit[1])) found.push(hit[1]);
  }
  return found.slice(0, 3);
}

// The line that a closing bracket belongs to, or -1: the nearest one above that starts in the same column.
export function openerOf(lines, i) {
  if (!isCloser(lines[i])) return -1;
  const deep = (line) => line.length - line.trimStart().length;
  for (let n = i - 1; n >= 0; n--) if (lines[n].trim() && deep(lines[n]) <= deep(lines[i]) && !isCloser(lines[n])) return n;
  return -1;
}

// { text, own, opens }: what to say about line i, if the reader wrote it, and which line it closes.
// Our examples have made-up IDs: a 1 and zeros.
const MADE_UP = /\b10{14,}\d+n?\b/;
export function about(level, step, lines, i) {
  const { text, ...rest } = meant(level, step, lines, i);
  return { ...rest, text: MADE_UP.test(lines[i]) ? `${text} The ID is made up: put your own there, or leave it out.` : text };
}
function meant(level, step, lines, i) {
  const line = lines[i];
  if (!line?.trim()) return { text: 'An empty line. It only makes the code nicer to read.', opens: -1 };
  const opens = openerOf(lines, i);
  if (opens >= 0) return { text: `${explain(step, line) ?? 'This closes what was opened above.'} It belongs to line ${opens + 1}.`, opens };
  const ours = given(level, line) && explain(step, line);
  if (ours) return { text: ours, opens };
  if (/^\s*\/\//.test(line)) return { text: 'A note for people. The computer skips everything after the two slashes.', own: true, opens };
  const known = wordsOf(line);
  const text = /[\w$.(,=+&|!<>]\s*$/.test(line) ? 'This line isn’t finished yet.' : 'There is no word in it that we know, and we don’t want to guess. Press Check to see what your plugin does.';
  return { text: known.length ? known.join(' ') : text, own: true, opens };
}

// The lines that “Next line” goes through: what is new, without the closing brackets inside of it.
export function walkOf(lines, news) {
  const all = lines.map((_, i) => i).filter((i) => lines[i].trim());
  const fresh = all.filter((i) => news[i] && (!isCloser(lines[i]) || lines[i] === '});'));
  return fresh.length ? fresh : all.filter((i) => !isCloser(lines[i]));
}
