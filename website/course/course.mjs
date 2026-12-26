import { words } from './words.mjs';
import plan from './steps/plan.mjs';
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

const all = [plan, start, name, credit, send, setting, api, condition, button, event, tidy, trouble, port, test, feature, take];

// Each level has its own way through the steps. A step belongs to a level if it has a text for it.
export const levels = {
  first: {
    answer: 'I’ve barely written code',
    make: 'You’ll make a plugin that changes your messages, has a button and a setting, and counts other people’s messages. We explain every new word.',
    words: { from: 'o/', to: '👋' },
  },
  some: {
    answer: 'I know some programming',
    make: 'You’ll make a message helper that has settings and a menu button and watches for new messages. We skip the basics, such as functions, and look at how Cinder works.',
    words: { from: '->', to: '→' },
  },
  often: {
    answer: 'I write code often',
    make: 'You’ll get goals and the reference: hold back unfinished messages, port a plugin from Vencord and test one. The focus is on what’s different in Discord Phoenix.',
    words: { from: 'o/', to: '👋' },
  },
};
for (const [level, info] of Object.entries(levels))
  info.steps = all.filter((step) => step.levels[level]).map((step) => ({ id: step.id, known: known[level], usual: info.words, ...step.levels[level] }));

export { words };

// What the reader wants to change: { from, to }. As long as it isn't complete, our example stands in for it.
export function wordsFor(level, { from, to } = {}) {
  const ours = levels[level].words;
  const theirs = { from: from ?? ours.from, to: to ?? ours.to };
  return theirs.from.trim() && theirs.to.trim() && theirs.from !== theirs.to ? theirs : ours;
}
// A text of a step can depend on that.
export const told = (text, words) => (typeof text === 'function' ? text(words) : text);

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
      const code = ours(level, i);
      const kits = step.ideas ?? [undefined];
      return [code, ...(step.show?.code ? kits.map((kit) => step.show.code(code, levels[level].words, kit)) : [])].join('\n').split('\n').map(shape);
    }),
  );
  return shapes[level].has(shape(line));
}

// Our own answer to a step. It is written for the code we expect, so it may not fit the reader's. For the reader's own idea
// there is none.
const answered = (step, code, words) => (step.free ? code : (step.show?.code?.(code, words) ?? code));
// Our own code at the start of a step.
export function ours(level, i, words = levels[level].words) {
  const { steps } = levels[level];
  if (steps[i].aside) return steps[i].code();
  let code;
  for (const step of steps.slice(0, i)) if (!step.aside) code = answered(step, step.code(code, words), words);
  return steps[i].code(code, words);
}

// The reader has one project for all steps. `reached` names the steps whose lines are in it. In what the first version of
// the course has saved, each step had a code of its own: then the last one counts.
export function projectOf(level, { project, reached = [], code = {} } = {}) {
  if (typeof project === 'string') return { project, reached };
  const steps = levels[level].steps.filter(({ aside }) => !aside);
  const k = steps.findLastIndex(({ id }) => typeof code[id] === 'string');
  return k < 0 ? { reached: [] } : { project: code[steps[k].id], reached: steps.slice(0, k + 1).map(({ id }) => id) };
}
// What stands in the project once somebody has written in step i.
export const reachedBy = (level, i, reached) => [
  ...new Set([...reached, ...levels[level].steps.slice(0, i + 1).filter(({ aside }) => !aside).map(({ id }) => id)]),
];

// The code that a step opens with: the reader's project, with our lines for the steps in between that they have left out,
// and with the new lines of this one. `lost`: there is no place for the new lines, so the project is as it was.
// An aside has a code of its own and leaves the project alone.
export function startOf(level, i, progress = {}, words = levels[level].words) {
  const { steps } = levels[level];
  const step = steps[i];
  if (step.aside) return { code: progress.code?.[step.id] ?? step.code() };
  const { project, reached } = projectOf(level, progress);
  if (project === undefined) return { code: ours(level, i, words) };
  let code = project;
  for (const between of steps.slice(0, i)) {
    if (between.aside || reached.includes(between.id)) continue;
    const next = between.code(code, words);
    if (next) code = answered(between, next, words);
  }
  const next = step.code(code, words);
  return next ? { code: next } : { code, lost: true };
}
export const startCode = (level, i, progress, words) => startOf(level, i, progress, words).code;

// If the lines of a step are in the code, or have a place there.
export const fits = (step, code, words) => step.aside || step.code(code, words) !== null;
// What somebody has to add themselves if they aren't.
export function newPart(level, i, words) {
  const code = ours(level, i, words);
  const news = newLines(levels[level].steps[i], code);
  return code.split('\n').filter((_, n) => news[n]).join('\n');
}

// If an explanation of 330 pixels has its place beside the code on a screen of 1280.
export const leavesRoom = (code) => code.split('\n').every((line) => line.length <= 84);

// Our answer, in the reader's code if it finds its place there. `idea` is the one that the reader has picked, if there are some.
export function shownCode(level, i, start, words = levels[level].words, idea = undefined) {
  const { show, ideas } = levels[level].steps[i];
  const answer = (code) => show.code(code, words, idea ?? ideas?.[0]);
  for (const one of [start].flat()) {
    const code = one && answer(one);
    if (code && code !== one) return code;
  }
  return answer(ours(level, i, words));
}

const SYNTAX = [
  [/['"]<['"]/, 'Your own plugin file can’t use JSX, so write Menu.MenuItem({ }) instead of code in < >.'],
  [/unterminated|invalid or unexpected token|string literal contains/i, 'A quotation mark may be missing, because text needs one before it and one after it.'],
  [/missing \) after argument|unexpected end|missing \}|end of (input|script)/i, 'A closing bracket may be missing. Each { needs a }, and each ( needs a ).'],
  [/unexpected string/i, 'Something is missing before the text in quotation marks, maybe a colon, or a comma at the end of the line above.'],
  [/(?:)/, 'The line above may be missing a comma at the end, or there may be one bracket too many or too few.'],
];
// What went wrong, in words. `line` is the line to look at, if it is known.
export function troubleText({ kind, text = '', line }) {
  const where = line ? `Look at line ${line}. ` : '';
  if (kind === 'stopped') return 'Your code didn’t finish, so we stopped it after 2 seconds. Check your loop.';
  if (kind === 'memory') return 'The browser ran out of memory. Reload the page. Your code is saved.';
  if (kind === 'slow') return 'The practice Discord didn’t start in time. Reload the page. Your code is saved.';
  if (kind === 'empty') return 'There’s no plugin in the code yet. It has to start with export default definePlugin({ and end with }).';
  if (kind === 'kept') return 'Cinder can’t see your plugin yet. Write export default in front of definePlugin({.';
  if (kind === 'syntax') return `We can’t read the code yet. ${where}${SYNTAX.find(([pattern]) => pattern.test(text))[1]}`;
  if (/name required/.test(text)) return 'The plugin has no name. Cinder needs a line that starts with name:.';
  const unknown = text.match(/^(\S+) is not defined$/)?.[1] ?? text.match(/Can't find variable: (\S+)/)?.[1];
  if (unknown) return `${where}Nothing here is called ${unknown}. Is it spelled correctly? If it’s meant to be text, it needs quotation marks.`;
  return `${where}The computer says: ${text || 'something went wrong'}`;
}

// Runs the check of a step. `runner` runs code, `more` is what the reader did so far: the chat, and if the file was saved.
export async function checkStep(step, runner, code, { chat = [], saved = false, start = '', words, want, taken } = {}) {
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
  const result = await step.check({ ...asks, plugin: loaded.plugin, code, start, chat, saved, words: words ?? step.usual, want, taken });
  if (trouble) return { say: troubleText(trouble), number: trouble.line };
  const at = result.line ? code.split('\n').findIndex((line) => line.trim().startsWith(result.line)) : -1;
  return { ...result, number: at < 0 ? (result.number ?? null) : at + 1 };
}
