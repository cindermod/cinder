import { words } from './words.mjs';
import start from './steps/start.mjs';
import name from './steps/name.mjs';
import credit from './steps/credit.mjs';
import send from './steps/send.mjs';
import setting from './steps/setting.mjs';
import api from './steps/api.mjs';
import condition from './steps/condition.mjs';
import button from './steps/button.mjs';
import event from './steps/event.mjs';
import tidy from './steps/tidy.mjs';
import trouble from './steps/trouble.mjs';
import port from './steps/port.mjs';
import test from './steps/test.mjs';
import feature from './steps/feature.mjs';
import take from './steps/take.mjs';
import { known } from './steps/lines.mjs';

const all = [start, name, credit, send, setting, api, condition, button, event, tidy, trouble, port, test, feature, take];

// Each level has its own way through the steps. A step belongs to a level if it has a text for it.
export const levels = {
  first: {
    answer: 'I’ve barely written code',
    make: 'You make a greeter: it turns o/ into a greeting that you pick, and it counts who waves. Every new word is explained.',
  },
  some: {
    answer: 'I know some programming',
    make: 'You make a message helper with settings, a menu button and an eye on new messages. We skip what a function is and look at how Cinder works.',
  },
  often: {
    answer: 'I write code often',
    make: 'You make a plugin that holds back unfinished messages, port one from Vencord and test it. It is about what is different in Discord Phoenix.',
  },
};
for (const [level, info] of Object.entries(levels))
  info.steps = all.filter((step) => step.levels[level]).map((step) => ({ id: step.id, known: known[level], ...step.levels[level] }));

export { words };

// The address of a step, such as #first-credit. Anything else is no step.
export const address = (level, id) => `${level}-${id}`;
export function stepAt(hash) {
  for (const [level, { steps }] of Object.entries(levels))
    for (const [i, { id }] of steps.entries()) if (hash === `#${address(level, id)}`) return { level, i };
  return null;
}

export const explain = (step, line) =>
  [...(step.lines ?? []), ...step.known].find(([start]) => line.trim().startsWith(start))?.[1];

// Which lines a step has added. A line with only closing brackets belongs to the one that opened them.
export const isCloser = (line) => /^[)\]}]+[,;]*$/.test(line.trim());
export function newLines(step, code) {
  const opened = {};
  return code.split('\n').map((line) => {
    const deep = line.length - line.trimStart().length;
    if (!line.trim()) return false;
    if (isCloser(line)) return !!opened[deep];
    return (opened[deep] = !!step.isNew?.(line.trim()));
  });
}

// If a line is one of ours, whatever stands in its quotation marks. Only then our sentence about it is true.
const shape = (line) => line.trim().replace(/"(?:[^"\\]|\\.)*"/g, '""').replace(/\b\d+n\b/g, '0n').replace(/,$/, '');
const shapes = {};
export function given(level, line) {
  shapes[level] ??= new Set(
    levels[level].steps.flatMap((step, i) => {
      const code = step.aside ? step.code() : step.code(ours(level, i));
      return `${code}\n${step.show?.code ? shownCode(level, i, code) : ''}`.split('\n').map(shape);
    }),
  );
  return shapes[level].has(shape(line));
}

// Our own answer to a step. It is written for the code we expect, so it may not fit the reader's.
const answered = (step, code) => step.show.code?.(code, step.words?.start) ?? code;
function ours(level, i) {
  let code;
  for (const step of levels[level].steps.slice(0, i)) if (!step.aside) code = answered(step, step.code(code));
  return code;
}

// The code a step starts with: the reader's own from the last step they wrote in, with what came since then and the new
// lines in it. An aside has code of its own and leaves the reader's alone.
export function startCode(level, i, own = {}) {
  const { steps } = levels[level];
  const step = steps[i];
  if (step.aside) return step.code();
  let k = steps.slice(0, i).findLastIndex(({ id, aside }) => !aside && own[id] !== undefined);
  if (k >= 0) {
    let code = own[steps[k].id];
    while (code && ++k < i) if (!steps[k].aside) code = answered(steps[k], steps[k].code(code) ?? '');
    const mine = code && step.code(code);
    if (mine) return mine;
  }
  return step.code(ours(level, i));
}

// If an explanation of 330 pixels has its place beside the code on a screen of 1280.
export const leavesRoom = (code) => code.split('\n').every((line) => line.length <= 84);

// What "Show me" puts into the editor.
export function shownCode(level, i, start, words) {
  const step = levels[level].steps[i];
  const wanted = words ?? step.words?.start;
  const code = step.show.code(start, wanted);
  return code && code !== start ? code : step.show.code(step.code(ours(level, i)), wanted);
}

const SYNTAX = [
  [/['"]<['"]/, 'Code in < > is JSX. A plugin file of your own is plain JavaScript, so write Menu.MenuItem({ ... }) here.'],
  [/unterminated|invalid or unexpected token|string literal contains/i, 'A quotation mark may be missing: each text needs one before it and one after it.'],
  [/missing \) after argument|unexpected end|missing \}|end of (input|script)/i, 'A closing bracket may be missing: each { needs a } and each ( needs a ).'],
  [/unexpected string/i, 'Something is missing before the text in quotation marks: a colon, or a comma at the end of the line above.'],
  [/(?:)/, 'Often a comma is missing at the end of the line above, or there is a bracket too many or too few.'],
];
// What went wrong, in words. `line` is the line to look at, if it is known.
export function troubleText({ kind, text = '', line }) {
  const where = line ? `Look at line ${line}. ` : '';
  if (kind === 'stopped') return 'It never stops, so we ended it after 2 seconds. Look at your loop.';
  if (kind === 'memory') return 'The browser ran out of memory. Reload the page, your code is saved.';
  if (kind === 'slow') return 'The practice Discord didn’t start in time. Reload the page, your code is saved.';
  if (kind === 'empty') return 'There is no plugin in the code yet. It has to start with export default definePlugin({ and end with }).';
  if (kind === 'kept') return 'The plugin isn’t handed over. Write export default in front of definePlugin({.';
  if (kind === 'syntax') return `The code can’t be read yet. ${where}${SYNTAX.find(([pattern]) => pattern.test(text))[1]}`;
  if (/name required/.test(text)) return 'The plugin has no name. Cinder needs a line that starts with name:.';
  const unknown = text.match(/^(\S+) is not defined$/)?.[1] ?? text.match(/Can't find variable: (\S+)/)?.[1];
  if (unknown) return `${where}Nothing here is called ${unknown}. Is it spelled right? If it is meant as text, it needs quotation marks.`;
  return `${where}The computer says: ${text || 'something went wrong'}`;
}

// Runs the check of a step. `runner` runs code, `more` is what the reader did so far: the chat, and if the file was saved.
export async function checkStep(step, runner, code, { chat = [], saved = false, start = '', words } = {}) {
  const loaded = await runner.load(code);
  if (loaded.error) return { say: troubleText(loaded.error), number: loaded.error.line };
  let trouble = null;
  // Each question to the plugin, with a look at whether something broke.
  const asks = Object.fromEntries(
    ['send', 'set', 'receive', 'menu', 'click', 'power', 'wait'].map((way) => [
      way,
      async (...args) => {
        const result = await runner[way](...args);
        if (result.error) trouble ??= result.error;
        return { ...result, text: result.text ?? '', items: result.items ?? [], toasts: result.toasts ?? [], copies: result.copies ?? [] };
      },
    ]),
  );
  const result = await step.check({ ...asks, plugin: loaded.plugin, code, start, chat, saved, words: words ?? step.words?.start });
  if (trouble) return { say: troubleText(trouble), number: trouble.line };
  const at = result.line ? code.split('\n').findIndex((line) => line.trim().startsWith(result.line)) : -1;
  return { ...result, number: at < 0 ? (result.number ?? null) : at + 1 };
}
