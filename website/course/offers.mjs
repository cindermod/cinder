// What fits where the cursor stands, and what a word in the code means. It works on the text alone, so a half-written line is
// no problem. `names` is what names.mjs has read from Cinder's source.
import { getWords } from './explain.mjs';

const OPEN = { '{': '}', '(': ')', '[': ']' };
const WORD = /[\w$]/;

// Reads the code up to `at`: which brackets are open there, and if it ends in a text or a note.
export function inside(code, at) {
  const open = [];
  let start = 0; // where the piece begins that stands before the next bracket
  for (let i = 0; i < at; i++) {
    const letter = code[i];
    if (letter === '"' || letter === "'" || letter === '`') {
      let end = i + 1;
      while (end < code.length && code[end] !== letter && (letter === '`' || code[end] !== '\n')) end += code[end] === '\\' ? 2 : 1;
      if (end >= at) return { open, kind: 'text', from: i + 1 };
      i = end;
    } else if (letter === '/' && code[i + 1] === '/') {
      const end = code.indexOf('\n', i);
      if (end < 0 || end >= at) return { open, kind: 'note' };
      i = end;
    } else if (letter === '/' && code[i + 1] === '*') {
      const end = code.indexOf('*/', i + 2);
      if (end < 0 || end + 2 > at) return { open, kind: 'note' };
      i = end + 1;
    } else if (OPEN[letter]) {
      open.push({ letter, at: i, head: code.slice(start, i).trim() });
      start = i + 1;
    } else if (letter === '}' || letter === ')' || letter === ']') {
      open.pop();
      start = i + 1;
    } else if (letter === ',' || letter === ';') start = i + 1;
  }
  return { open, kind: 'code' };
}

// Names for facts that stand directly in the brackets which `open` ends with, or null if they are none that we know.
function factsOf(names, open) {
  const last = open.at(-1);
  if (last?.letter !== '{') return null;
  const [before, two] = [open.at(-2), open.at(-3)];
  const called = (bracket, name) => bracket?.letter === '(' && new RegExp(`(^|[^\\w$.])${name}$`).test(bracket.head);
  const key = last.head.match(/^(\w+)\s*:$/)?.[1];
  if (!last.head && called(before, 'definePlugin')) return names.fields;
  if (!last.head && called(before, 'Menu\\.MenuItem')) return names.item;
  if (key && called(two, 'definePluginSettings')) return names.option;
  if (key && called(two, 'definePlugin')) return { flux: names.events, contextMenus: names.menus }[key] ?? null;
  return null;
}
// The facts that are there already. Only those directly in these brackets count.
function taken(code, from) {
  const found = new Set();
  for (const { index, 1: name } of code.slice(from).matchAll(/(?:^|[{,\n])\s*(?:async\s+)?["']?([\w-]+)["']?\s*(?=[:(,}\n])/g)) {
    const at = from + index + 1;
    const { open, kind } = inside(code, at);
    if (open.at(-1)?.at === from && kind === 'code') found.add(name);
    if (!open.some((one) => one.at === from)) break;
  }
  return found;
}

// The settings that the reader has made: { name, form, text }.
export function settingsIn(code) {
  const start = code.search(/\bdefinePluginSettings\s*\(\s*\{/);
  if (start < 0) return [];
  const from = code.indexOf('{', start);
  return [...taken(code, from)].map((name) => {
    const text = code.slice(from).match(new RegExp(`\\b${name}\\s*:\\s*\\{[^}]*?description:\\s*"((?:[^"\\\\\\n]|\\\\.)*)"`))?.[1];
    return { name, form: `settings.store.${name}`, text: text ? `A setting of yours: ${text}` : 'A setting of yours.', put: `${name}|`, own: true };
  });
}

// The names that the reader has given: with const, let, function, and what a function is handed.
export function ownNames(code, at = code.length) {
  const found = new Map();
  const add = (name, text) => /^[A-Za-z_$][\w$]*$/.test(name) && !found.has(name) && found.set(name, { name, form: name, text, put: `${name}|`, own: true });
  for (const { index, 0: all, 1: kind, 2: name } of code.matchAll(/\b(const|let|function)\s+([A-Za-z_$][\w$]*)/g))
    if (inside(code, index).kind === 'code' && index + all.length !== at)
      add(name, kind === 'function' ? 'A function of yours.' : 'A name that you gave to something.');
  // What the functions around the cursor are handed: name(a, { b }) { and (a, b) => {
  for (const { at: brace, letter } of inside(code, at).open) {
    if (letter !== '{') continue;
    const before = code.slice(0, brace).match(/(\w*)\s*\(([^()]*)\)\s*(?:=>\s*)?$/);
    if (!before || /^(if|for|while|switch)$/.test(before[1])) continue;
    for (const part of before[2].split(/[{},\s]+/)) add(part, before[1] ? `What ${before[1]} hands you.` : 'What this function gets.');
  }
  return [...found.values()];
}

const imports = (names) => Object.entries(names.modules).flatMap(([module, list]) => list.map((one) => ({ ...one, module })));
const behindDot = (names, code, owner) => {
  if (owner === 'settings.store') return settingsIn(code);
  if (owner === 'settings') return [{ name: 'store', form: 'settings.store', text: 'What is chosen in your settings now.', put: 'store.|' }];
  if (owner === 'OptionType') return names.types;
  return names.members[owner] ?? null;
};
// Words of JavaScript: those that stand alone, and those behind a dot.
const words = getWords();
const plain = (list, form) => list.map(([name, text]) => ({ name, form: form(name), text, put: /[(]$/.test(form(name)) ? `${name}(|)` : `${name}|` }));
const METHODS = plain(words.methods, (name) => (name === 'length' ? name : `${name}(`)).map((one) => ({ ...one, form: one.form.replace(/\($/, '(…)') }));
const LANGUAGE = plain(words.language, (name) => name);

const fits = (typed) => {
  const small = typed.toLowerCase();
  return ({ name }) => name.toLowerCase().startsWith(small) || (small.length > 1 && name.toLowerCase().includes(small));
};
// { from, items } for the list, or null. `asked`: with Ctrl Space, so also where nothing is typed yet.
export function offers(code, at, names, asked = false) {
  let from = at;
  while (from > 0 && WORD.test(code[from - 1])) from--;
  const typed = code.slice(from, at);
  if (/^\d/.test(typed)) return null;
  const { open, kind, from: quote } = inside(code, at);
  const answer = (start, items, word = typed) => {
    if (!asked && items.some(({ name }) => name === word)) return null; // it is there already, and Enter means a new line
    const small = word.toLowerCase();
    const rest = items.filter(fits(word));
    rest.sort((a, b) => b.name.toLowerCase().startsWith(small) - a.name.toLowerCase().startsWith(small));
    return rest.length ? { from: start, items: rest } : null;
  };
  if (kind === 'note') return null;
  const line = code.slice(code.lastIndexOf('\n', at - 1) + 1, at);
  if (kind === 'text') {
    if (!/^\s*import\b.*\bfrom\s*["'][^"']*$/.test(line)) return null;
    const list = Object.entries(names.modules).map(([name, inIt]) => ({ name, form: `"${name}"`, text: `Has ${inIt.map((one) => one.name).join(', ')}.`, put: `${name}|` }));
    return answer(quote, list, code.slice(quote, at));
  }
  const dot = code.slice(0, from).match(/([\w$]+(?:\.[\w$]+)*)\.$/);
  if (dot) return answer(from, behindDot(names, code, dot[1]) ?? METHODS);
  if (code[from - 1] === '.') return answer(from, METHODS); // behind a ) or a ]
  if (!typed && !asked) return null;
  if (/\b(const|let|function)\s+[\w$]*$/.test(line)) return null; // the reader makes up a name
  if (/^\s*import\b/.test(line)) {
    const module = code.slice(at).match(/^[^\n]*from\s*["']([^"'\n]*)["']/)?.[1];
    const has = new Set(line.match(/[\w$]+/g).slice(1, typed ? -1 : undefined));
    return answer(from, (names.modules[module] ?? imports(names)).filter(({ name, main }) => !has.has(name) && !(main && line.includes('{'))).map((one) => ({ ...one, put: `${one.name}|` })));
  }
  // A fact stands at the beginning, behind the bracket or behind a comma.
  const facts = factsOf(names, open);
  if (facts && /[{,]\s*$/.test(code.slice(0, from).replace(/\/\/[^\n]*/g, ''))) {
    const has = taken(code, open.at(-1).at);
    has.delete(typed);
    return answer(from, facts.filter(({ name }) => !has.has(name)));
  }
  const own = ownNames(code, at);
  const mine = new Set(own.map(({ name }) => name));
  return answer(from, [...own, ...imports(names).filter(({ name }) => !mine.has(name)), ...LANGUAGE]);
}

// What the word at this place is: { from, to, name, form, text }, or null if we don't know it for certain.
export function meaning(code, at, names) {
  let [from, to] = [at, at];
  while (from > 0 && WORD.test(code[from - 1])) from--;
  while (to < code.length && WORD.test(code[to])) to++;
  const name = code.slice(from, to);
  const { open, kind } = inside(code, from);
  if (!name && code[from - 1] === '.') return meaning(code, from - 1, names); // half written: the word before the dot
  if (!name || /^\d/.test(name) || kind !== 'code') return null;
  const found = (list) => {
    const one = list?.find((item) => item.name === name);
    return one ? { from, to, name, form: one.form, text: one.text } : null;
  };
  const dot = code.slice(0, from).match(/([\w$]+(?:\.[\w$]+)*)\.$/);
  if (dot) return found(behindDot(names, code, dot[1])) ?? found(METHODS);
  if (code[from - 1] === '.') return found(METHODS);
  if (/^\s*[:(,}]/.test(code.slice(to)) && /[{,]\s*(async\s+)?$/.test(code.slice(0, from).replace(/\/\/[^\n]*/g, ''))) {
    const fact = found(factsOf(names, open));
    if (fact) return fact;
  }
  return found(imports(names)) ?? found(ownNames(code, to)) ?? found(LANGUAGE);
}
