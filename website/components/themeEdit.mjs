// Puts one colour into the text of a theme, for the colour fields of /docs-themes and /theme-builder. Everything else in the text stays as it is.
import { BASES, basesOf, blankCss, convert, isBrand, readTheme, toHex, withoutComments } from './themeFile.mjs';

const DARK = [0, 2, 3];
const put = (text, from, to, what) => text.slice(0, from) + what + text.slice(to);
export const short = (rgba) => toHex(rgba).replace(/ff$/, '');

// Every value in a JSON text that is valid, with where it stands: { path: ['themes', 0, 'colors', 'brand'], from, to }.
function values(clean) {
  const found = [];
  let at = 0;
  const skip = () => (at += /^\s*/.exec(clean.slice(at))[0].length);
  const string = () => {
    const from = at;
    for (at++; clean[at] !== '"'; at++) if (clean[at] === '\\') at++;
    return JSON.parse(clean.slice(from, ++at));
  };
  const value = (path) => {
    skip();
    const from = at;
    if (clean[at] === '"') string();
    else if (clean[at] === '{' || clean[at] === '[') {
      const list = clean[at++] === '[';
      for (let i = 0; skip(), !']}'.includes(clean[at]); i++) {
        const key = list ? i : string();
        if (!list) skip(), at++;
        value([...path, key]);
        skip();
        if (clean[at] === ',') at++;
      }
      at++;
    } else while (at < clean.length && !',]} \t\r\n'.includes(clean[at])) at++;
    found.push({ path, from, to: at });
  };
  value([]);
  return found;
}

// Which of these names gives a token its colour? They are in the order in which Cinder uses them.
const winner = (all, name, names) =>
  all.findLast((one) => (name === 'brand' ? isBrand(one) : one === name || (!Object.hasOwn(names.tokens, one) && Object.hasOwn(names.aliases, one) && names.aliases[one].includes(name)) || (isBrand(one) && names.shades.includes(names.tokens[name]?.slice(0, 7)))));

function inJson(text, base, name, hex, names) {
  const all = values(withoutComments(text));
  const file = JSON.parse(withoutComments(text));
  const parts = (Array.isArray(file.themes) ? file.themes.map((theme, i) => [theme, ['themes', i]]) : [[file, []]])
    .map(([theme, path]) => {
      const own = BASES.indexOf(String([theme?.base, theme?.id].find((one) => typeof one === 'string') ?? '').toLowerCase());
      return { path: [...path, 'colors'], colors: theme?.colors, bases: own > 0 ? [own] : DARK };
    })
    .filter(({ colors, bases }) => colors && typeof colors === 'object' && !Array.isArray(colors) && bases.includes(base))
    .reverse();
  const find = (path) => all.findLast((one) => one.path.length === path.length && one.path.every((part, i) => part === path[i]));
  for (const { path, colors } of parts) {
    const key = winner(Object.keys(colors).sort(), name, names);
    if (key === undefined) continue;
    const { from, to } = find([...path, key]);
    return put(text, from, to, JSON.stringify(hex));
  }
  if (parts.length) {
    const { path, colors } = parts[0];
    const { from } = find(path);
    // As far in as the lines that are there already.
    const space = /^\{(\s*\n[ \t]*)"/.exec(text.slice(from))?.[1];
    const many = Object.keys(colors).length > 0;
    return put(text, from + 1, from + 1, `${space ?? (many ? ' ' : '')}"${name}": "${hex}"${many ? ',' : ''}`);
  }
  if (!Array.isArray(file.themes)) return null;
  const { to } = find(['themes']);
  const end = text.slice(0, to - 1).trimEnd().length;
  const part = `\n    {\n      "base": "${BASES[base]}",\n      "colors": {\n        "${name}": "${hex}"\n      }\n    }`;
  return put(text, end, to - 1, `${file.themes.length ? ',' : ''}${part}\n  `);
}

function inCss(text, base, name, hex, names) {
  const clean = blankCss(text);
  const all = [];
  const blocks = [];
  for (let at = 0, open; (open = clean.indexOf('{', at)) >= 0; ) {
    const selector = clean.slice(at, open).trim().toLowerCase().split(';').at(-1).trim();
    if (selector.startsWith('@')) {
      at = open + 1;
      continue;
    }
    const close = clean.indexOf('}', open);
    if (close < 0) break;
    at = close + 1;
    const bases = basesOf(selector);
    if (!bases.includes(base)) continue;
    blocks.push({ close, only: bases.length < 4 });
    for (const one of clean.slice(open + 1, close).matchAll(/([^;]*)(?:;|$)/g)) {
      const found = /^(\s*--([^:]*):\s*)([^]*?)\s*$/.exec(one[1]);
      if (found) all.push({ key: found[2].trim(), from: open + 1 + one.index + found[1].length, to: open + 1 + one.index + found[1].length + found[3].length });
    }
  }
  const key = winner(all.map((one) => one.key), name, names);
  if (key !== undefined) {
    const { from, to } = all.findLast((one) => one.key === key);
    return put(text, from, to, hex);
  }
  const line = `  --${name === 'brand' ? 'brand-experiment' : name}: ${hex};\n`;
  // A block for this base if there is one. A new colour for the dark theme shouldn't change the light one.
  const block = blocks.findLast(({ only }) => only);
  if (!block) return `${text.trimEnd()}\n\n.theme-${BASES[base]} {\n${line}}\n`.trimStart();
  const end = clean.slice(0, block.close).trimEnd().length;
  return put(text, end, block.close, `${'{;'.includes(clean[end - 1]) ? '' : ';'}\n${line}`);
}

// The text with this colour in it, or null when it has to be changed by hand. base is a number.
export function withColour(text, kind, base, name, rgba, names) {
  const hex = short(rgba);
  const wanted = (one) => (one === null ? null : readTheme(one, kind, names).used.some(([bases, key, value]) => value === rgba && bases.includes(base) && winner([key], name, names)) ? one : null);
  const made = wanted((kind === 'json' ? inJson : inCss)(text, base, name, hex, names));
  if (made !== null) return made;
  // A .json file with one part only has no place for another base, so it is written anew.
  const theme = readTheme(text, kind, names);
  const again = convert({ ...theme, used: [...theme.used, [[base], name, rgba]] }, kind, names);
  return theme.unknown.length || theme.wrong.length ? null : wanted(again.text);
}

// The same for any name that Discord may have, also one that this page doesn't know.
export function withName(text, kind, base, name, rgba, names) {
  const known = name === 'brand' || Object.hasOwn(names.tokens, name) || Object.hasOwn(names.aliases, name);
  return withColour(text, kind, base, name, rgba, known ? names : { ...names, tokens: { ...names.tokens, [name]: '' } });
}

// A name as somebody may write or paste it, or null for what can't be one.
export function nameIn(words) {
  const name = /^\s*(?:var\()?["']?(?:--)?([a-z0-9]+(?:-[a-z0-9]+)*)["']?\)?\s*[:;]?\s*$/i.exec(words)?.[1].toLowerCase();
  return name && name.length <= 80 ? name : null;
}
