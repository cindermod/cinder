// What Tab, Enter and a closing bracket do in the editor. Each answer is one change to the text: { from, to, put, start, end },
// so that one "undo" takes it back. `start` and `end` are what is marked afterwards. null: nothing special happens.
export const STEP = '    ';
const PAIRS = { '{': '}', '(': ')', '[': ']' };

const lineStart = (text, at) => text.lastIndexOf('\n', at - 1) + 1;
const spaceAt = (text, at) => text.slice(at).match(/^[ \t]*/)[0];

// One step in for the line, or for all marked ones. With `back` one step out.
export function indent(text, start, end, back) {
  const from = lineStart(text, start);
  // A line in which nothing is marked, because the mark ends before its first letter, stays.
  const last = end > start && text[end - 1] === '\n' ? end - 1 : end;
  const stop = text.indexOf('\n', last);
  const to = stop < 0 ? text.length : stop;
  const lines = text.slice(from, to).split('\n');
  const next = lines.map((line) => (back ? line.replace(/^(?:\t| {1,4})/, '') : line || lines.length === 1 ? STEP + line : line));
  const put = next.join('\n');
  if (put === text.slice(from, to)) return null;
  // Both ends of the mark move with their letters, but never into the line above.
  const moved = (at) => {
    let left = from;
    let now = from;
    for (const [i, line] of lines.entries()) {
      if (at <= left + line.length || i === lines.length - 1) return now + Math.max(0, Math.min(next[i].length, at - left + next[i].length - line.length));
      left += line.length + 1;
      now += next[i].length + 1;
    }
  };
  return { from, to, put, start: moved(start), end: end > last ? moved(last) + 1 : moved(end) };
}

// A new line begins where the last one did, one step further in after an opening bracket.
export function enter(text, start, end) {
  const from = lineStart(text, start);
  const before = text.slice(from, start);
  const space = spaceAt(before, 0);
  const opener = before.trimEnd().at(-1);
  const deeper = PAIRS[opener] ? space + STEP : space;
  const rest = text.slice(end);
  const closes = PAIRS[opener] && rest.trimStart().startsWith(PAIRS[opener]) && !rest.slice(0, rest.search(/\S/)).includes('\n');
  // What stands behind the cursor comes along without the spaces before it.
  const to = end + spaceAt(text, end).length;
  const at = start + 1 + deeper.length;
  return { from: start, to, put: `\n${deeper}${closes ? `\n${space}` : ''}`, start: at, end: at };
}

// A closing bracket as the first thing in a line stands below the line that opened it.
export function close(text, start, end, letter) {
  const from = lineStart(text, start);
  const space = text.slice(from, start);
  if (start !== end || !Object.values(PAIRS).includes(letter) || space.trim() || space.length < STEP.length) return null;
  const at = start - STEP.length + 1;
  return { from, to: start, put: space.slice(STEP.length) + letter, start: at, end: at };
}
