import { words } from './words.mjs';
import start from './steps/start.mjs';
import name from './steps/name.mjs';
import credit from './steps/credit.mjs';
import send from './steps/send.mjs';

const all = [start, name, credit, send];

// Each level has its own way through the steps. A step belongs to a level if it has a text for it.
export const levels = {
  first: {
    answer: 'I’ve barely written code',
    make: 'You make a greeter: it turns o/ into a greeting that you pick. Every new word is explained.',
  },
  some: {
    answer: 'I know some programming',
    make: 'You make a message helper. We skip what a function is and look at how Cinder works.',
  },
  often: {
    answer: 'I write code often',
    make: 'You make a small real plugin. It is about what is different in Discord Phoenix.',
  },
};
for (const [level, info] of Object.entries(levels))
  info.steps = all.filter((step) => step.levels[level]).map((step) => ({ id: step.id, ...step.levels[level] }));

export { words };

// The address of a step, such as #first-credit. Anything else is no step.
export const address = (level, id) => `${level}-${id}`;
export function stepAt(hash) {
  for (const [level, { steps }] of Object.entries(levels))
    for (const [i, { id }] of steps.entries()) if (hash === `#${address(level, id)}`) return { level, i };
  return null;
}

export const explain = (step, line) => step.lines.find(([start]) => line.trim().startsWith(start))?.[1];

// The code a step starts with: the reader's own from the step before, with the new lines in it.
export function startCode(level, i, own = {}) {
  const { steps } = levels[level];
  return steps[i].code(own[steps[i - 1]?.id]);
}

const SYNTAX = [
  [/unterminated|invalid or unexpected token|string literal contains/i, 'A quotation mark may be missing: each text needs one before it and one after it.'],
  [/missing \) after argument|unexpected end|missing \}|end of (input|script)/i, 'A closing bracket may be missing: each { needs a } and each ( needs a ).'],
  [/unexpected string/i, 'Something is missing before the text in quotation marks: a colon, or a comma at the end of the line above.'],
  [/./, 'Often a comma is missing at the end of the line above, or there is a bracket too many or too few.'],
];
// What went wrong, in words. `line` is the line to look at, if it is known.
export function troubleText({ kind, text = '', line }) {
  const where = line ? `Look at line ${line}. ` : '';
  if (kind === 'stopped') return 'It never stops, so we ended it after 2 seconds. Look at your loop.';
  if (kind === 'empty') return 'There is no plugin in the code yet. It has to start with export default definePlugin({ and end with }).';
  if (kind === 'kept') return 'The plugin isn’t handed over. Write export default in front of definePlugin({.';
  if (kind === 'syntax') return `The code can’t be read yet. ${where}${SYNTAX.find(([pattern]) => pattern.test(text))[1]}`;
  if (/name required/.test(text)) return 'The plugin has no name. Cinder needs a line that starts with name:.';
  const unknown = text.match(/^(\S+) is not defined$/)?.[1] ?? text.match(/Can't find variable: (\S+)/)?.[1];
  if (unknown) return `${where}Nothing here is called ${unknown}. Is it spelled right? If it is meant as text, it needs quotation marks.`;
  return `${where}The computer says: ${text}`;
}

// Runs the check of a step. `runner` runs code, `chat` is what the reader sent so far.
export async function checkStep(step, runner, code, chat) {
  const loaded = await runner.load(code);
  if (loaded.error) return { say: troubleText(loaded.error), number: loaded.error.line };
  let trouble = null;
  const send = async (text) => {
    const result = await runner.send(text);
    if (result.error) trouble ??= result.error;
    return { ...result, text: result.text ?? '' };
  };
  const result = await step.check({ plugin: loaded.plugin, send, chat });
  if (trouble) return { say: troubleText(trouble), number: trouble.line };
  const at = result.line ? code.split('\n').findIndex((line) => line.trim().startsWith(result.line)) : -1;
  return { ...result, number: at < 0 ? null : at + 1 };
}
