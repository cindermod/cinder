// The code grows from step to step, and it is the reader's own. So a step adds its lines to what is there instead of
// replacing it. Each of these returns null if the code looks so different that the place can't be found.

const withComma = (line) => (/[,{([]\s*$/.test(line) ? line : line.replace(/\s*$/, ','));

// Adds lines after the line that starts with `name`, such as "description:". `fact`: it is a fact in a list, so it needs a comma.
export function addAfter(code, name, text, fact = true) {
  const lines = code.split('\n');
  const i = lines.findIndex((line) => line.trim().startsWith(name));
  if (i < 0 || /[[(]\s*$/.test(lines[i])) return null; // not there, or it goes on in the next line
  if (fact) lines[i] = withComma(lines[i]);
  lines.splice(i + 1, 0, text);
  return lines.join('\n');
}

// Adds lines as the first ones of a function whose head stands in one line.
export function addWithin(code, name, text) {
  const line = code.split('\n').find((one) => one.trim().startsWith(name));
  return line && /\{\s*$/.test(line) ? addAfter(code, name, text) : null;
}

// Adds lines at the end of the plugin, before the closing "});".
export function addAtEnd(code, text) {
  const end = code.lastIndexOf('\n});');
  if (end < 0) return null;
  const lines = code.slice(0, end).trimEnd().split('\n');
  const last = lines.findLastIndex((line) => line.trim() && !line.trim().startsWith('//')); // a note takes no comma
  if (last < 0) return null;
  lines[last] = withComma(lines[last]);
  lines.push('', text);
  return lines.join('\n') + code.slice(end);
}

// Adds lines before the line that starts with `name`, with an empty one between them.
export function addBefore(code, name, text) {
  const lines = code.split('\n');
  const i = lines.findIndex((line) => line.startsWith(name));
  if (i < 0) return null;
  lines.splice(i, 0, text, '');
  return lines.join('\n');
}

// Imports a name: in the line of that module if there is one, else in a new one, in the order of the alphabet.
export function addImport(code, module, name) {
  const lines = code.split('\n');
  const found = lines.map((line) => line.match(/^import (.+) from "([^"]+)";?$/));
  const here = found.findIndex((match) => match?.[2] === module);
  if (here >= 0) {
    const names = found[here][1];
    if (new RegExp(`\\b${name}\\b`).test(names)) return code;
    lines[here] = `import ${names.includes('{') ? names.replace(/\s*}/, `, ${name} }`) : `${names}, { ${name} }`} from "${module}";`;
    return lines.join('\n');
  }
  const after = found.findIndex((match) => match?.[2] > module);
  const last = found.findLastIndex((match) => match);
  if (last < 0) return null;
  lines.splice(after < 0 ? last + 1 : after, 0, `import { ${name} } from "${module}";`);
  return lines.join('\n');
}

// Does one change after the other. A change that finds no place gives null, and then all of it does.
export const change = (code, ...steps) => steps.reduce((now, [how, ...rest]) => now && how(now, ...rest), code ?? null);

const TEXT = String.raw`("(?:[^"\\\n]|\\.)*")`;
// Where a value of the plugin stands: a line right inside of definePlugin({ ... }). A setting or a menu entry can have a
// name and a description too, and those are not the plugin's. The author is the first name in the list of authors.
function valueAt(code, name) {
  const from = code.search(/\bdefinePlugin\s*\(/);
  if (from < 0) return null;
  const inside = code.slice(from);
  const by = inside.match(/^[^\n]*\{[^\S\n]*\r?\n(?:[^\S\n]*\r?\n)*([ \t]*)\S/)?.[1] ?? String.raw`[ \t]*`;
  const key = name === 'author' ? String.raw`authors:\s*\[\s*\{\s*name:\s*` : String.raw`${name}:\s*`;
  const found = inside.match(new RegExp(`^(${by}${key})${TEXT}`, 'm'));
  return found && { at: from + found.index + found[1].length, text: found[2] };
}

export function getText(code, name) {
  try {
    return JSON.parse(valueAt(code, name).text);
  } catch {
    return null;
  }
}

export function setText(code, name, value) {
  if (getText(code, name) === null) return null;
  const { at, text } = valueAt(code, name);
  return code.slice(0, at) + JSON.stringify(value) + code.slice(at + text.length);
}

// What belongs to the plugin and not to one step. A step whose code has no place for a value stays as it is.
export const OWN = ['name', 'description', 'author'];
export const withOwn = (code, own) =>
  OWN.reduce((now, name) => (typeof own[name] === 'string' ? (setText(now, name, own[name]) ?? now) : now), code);

// The values in the reader's code, once they have changed something in it. `first` is the code from us.
export function ownIn(code, first, own) {
  const next = { ...own };
  for (const name of OWN) {
    const value = getText(code, name);
    if (value !== null && (name in own || value !== getText(first, name))) next[name] = value;
  }
  return next;
}

const indentOf = (line) => line.slice(0, line.length - line.trimStart().length);
const inset = (text, by) => text.split('\n').map((line) => (line ? by + line : line));

// Puts lines in the place of a note such as "// your line goes here". Without that note nothing changes.
export function fill(code, gap, text) {
  const lines = code.split('\n');
  const at = lines.findIndex((line) => line.trim() === gap);
  if (at < 0) return code;
  lines.splice(at, 1, ...inset(text, indentOf(lines[at])));
  return lines.join('\n');
}

// Puts a building block where it belongs: { code, at }, or null if there is no such place any more. `at` says which
// line is being built, as { line, by }. A step has either a `slot`, which is a place inside of a line, or a `gap`, which is a line of its own.
// With `rows` each block is a line, else they are pieces of one.
export function putBlock({ slot, single, gap, rows, once, isNew }, code, at, [block, , own]) {
  if (slot) {
    const found = code.match(slot);
    if (!found) return null;
    const text = single || found[2].trim() === gap ? block.trim() : found[2] + block;
    return { code: code.replace(slot, (_, before, old, after) => before + text + after), at: null };
  }
  const lines = code.split('\n');
  const empty = lines.findIndex((line) => line.trim() === (own ?? gap));
  if (own && empty < 0) return null;
  const put = (from, gone, by) => {
    const text = inset(rows ? block : block.trimStart(), by);
    lines.splice(from, gone, ...text);
    return { code: lines.join('\n'), at: { line: from + text.length - 1, by } };
  };
  if (empty >= 0) return put(empty, 1, indentOf(lines[empty]));
  if (at && lines[at.line] !== undefined) {
    if (rows) return put(at.line + 1, 0, at.by);
    lines[at.line] += lines[at.line].trim() ? block : block.trimStart();
    return { code: lines.join('\n'), at };
  }
  // No empty place left: a new line at the top of the function that is new here.
  const head = once ? -1 : lines.findLastIndex((line) => isNew?.(line.trim()) && /\) \{\s*$/.test(line));
  return head < 0 ? null : put(head + 1, 0, `${indentOf(lines[head])}    `);
}
