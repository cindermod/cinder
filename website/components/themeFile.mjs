// Reads a theme file as Cinder does (runtime/ui/themes.cpp), for the preview on /docs-themes. tests/theme.test.mjs compares both
// with the cases of runtime/test/theme_cases.json. `names` is what the build takes from themes.cpp, and the colours that we know:
// { tokens: { name: '#rrggbbaa' in the dark theme }, aliases: { older name: [names] }, shades: [blurple and its shades] }.
export const BASES = ['dark', 'light', 'midnight', 'darker'];
const DARK = [0, 2, 3];

// Only these characters are a space for Cinder, and only A to Z have a small letter.
const trim = (text) => text.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '');
const lower = (text) => text.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const byte = (value) => Math.round(Math.min(255, Math.max(0, value)));
const pack = (r, g, b, a) => ((byte(r) << 24) | (byte(g) << 16) | (byte(b) << 8) | byte(a * 255)) >>> 0;
// The number a text starts with, as C reads it: "1.5deg" is 1.5, and "abc" is 0.
const start = (text) => Number(/^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)/i.exec(text)?.[1] ?? 0);
const number = (text, whole) => (text.endsWith('%') ? (start(text) / 100) * whole : start(text));
export const isBrand = (name) => ['brand-experiment', 'brand-500', 'brand'].includes(name);

export const toHex = (rgba) => `#${rgba.toString(16).padStart(8, '0')}`;

function hue(p, q, turn) {
  const t = turn < 0 ? turn + 1 : turn > 1 ? turn - 1 : turn;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 0.5) return q;
  return t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p;
}

// 0xRRGGBBAA, or null for what isn't a colour.
export function parseColour(value) {
  let text = lower(trim(value));
  if (text.length > 10 && text.endsWith('!important')) text = trim(text.slice(0, -10));
  if (text === 'transparent') return 0;
  if (text === 'white') return 0xffffffff;
  if (text === 'black') return 0x000000ff;
  if (text.startsWith('#')) {
    if (!/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.test(text)) return null;
    const digits = text.length < 6 ? text.slice(1).replace(/./g, '$&$&') : text.slice(1);
    return parseInt(digits.padEnd(8, 'f'), 16);
  }
  const [from, to] = [text.indexOf('('), text.lastIndexOf(')')];
  if (from < 0 || to < from) return null;
  const kind = trim(text.slice(0, from));
  const parts = text.slice(from + 1, to).split(/[, /\t]/).filter(Boolean);
  if (parts.length < 3) return null;
  const alpha = parts.length > 3 ? number(parts[3], 1) : 1;
  if (kind === 'rgb' || kind === 'rgba') return pack(...parts.slice(0, 3).map((part) => number(part, 255)), alpha);
  if (kind !== 'hsl' && kind !== 'hsla') return null;
  const turn = (start(parts[0]) % 360) / 360;
  const [h, s, l] = [turn < 0 ? turn + 1 : turn, start(parts[1]) / 100, start(parts[2]) / 100];
  if (s === 0) return pack(l * 255, l * 255, l * 255, alpha);
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return pack(hue(p, q, h + 1 / 3) * 255, hue(p, q, h) * 255, hue(p, q, h - 1 / 3) * 255, alpha);
}

// What a file gives. `unknown` and `wrong` say more than Cinder's notes: which names and which values. `used` has what counts,
// in its order.
function collect(names) {
  const found = { name: '', author: '', description: '', colours: 0, notes: [], over: BASES.map(() => new Map()), used: [], unknown: [], wrong: [] };
  const targets = (name) =>
    Object.hasOwn(names.tokens, name) ? [name] : Object.hasOwn(names.aliases, name) ? names.aliases[name].filter((one) => Object.hasOwn(names.tokens, one)) : [];
  const set = (bases, name, rgba) => bases.forEach((base) => found.over[base].set(name, rgba));
  // The brand colour goes to all that is blurple in Discord's dark theme. Each keeps its shade and its transparency,
  // and none is lighter than the brand colour in the light theme.
  const brand = (bases, name, rgba) => {
    found.used.push([bases, name, rgba]);
    const blurple = parseInt(names.shades[0].slice(1), 16);
    for (const [name, hex] of Object.entries(names.tokens)) {
      if (!names.shades.includes(hex.slice(0, 7))) continue;
      const own = parseInt(hex.slice(1), 16);
      const part = (at, most) => ((rgba >>> at) & 255) * Math.min(most, ((own >>> at) & 255) / ((blurple >>> (at - 8)) & 255));
      for (const base of bases) set([base], name, pack(...[24, 16, 8].map((at) => part(at, BASES[base] === 'light' ? 1 : Infinity)), (own & 255) / 255));
    }
    found.colours++;
  };
  // False: no colour has this name.
  const use = (bases, name, rgba) => {
    const all = targets(name);
    if (all.length) found.used.push([bases, name, rgba]);
    all.forEach((one) => set(bases, one, rgba));
    if (all.length) found.colours++;
    return all.length > 0;
  };
  return { found, targets, brand, use };
}

// ---- JSON

const DEPTH = 500;
// The text without its comments, which may stand wherever a space may. Null: one has no end.
export function withoutComments(text) {
  let clean = '';
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '"') {
      const from = i;
      for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === '\\') i++;
      clean += text.slice(from, i + 1);
    } else if (text.startsWith('//', i)) {
      const end = text.slice(i).search(/[\n\r]/);
      const to = end < 0 ? text.length : i + end;
      clean += ' '.repeat(to - i);
      i = to - 1;
    } else if (text.startsWith('/*', i)) {
      const end = text.indexOf('*/', i + 2);
      if (end < 0) return null;
      clean += text.slice(i, end + 2).replace(/[^\n]/g, ' ');
      i = end + 1;
    } else clean += text[i];
  }
  return clean;
}
// What JavaScript takes as JSON and Cinder doesn't: half a letter, a number without end, too many lists in each other.
const odd = (value, depth = 1) => {
  if (typeof value === 'string') return /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(value);
  if (typeof value === 'number') return !Number.isFinite(value);
  if (!value || typeof value !== 'object') return false;
  return depth > DEPTH || Object.entries(value).some(([key, one]) => odd(key) || odd(one, depth + 1));
};
export function parseJson(text) {
  const clean = withoutComments(text);
  if (clean === null) return undefined;
  try {
    const value = JSON.parse(clean);
    return odd(value) ? undefined : value;
  } catch {
    return undefined;
  }
}
const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);

function readJson(text, names) {
  const { found, brand, use } = collect(names);
  const file = parseJson(text);
  if (!isObject(file)) return { ...found, notes: ['not valid JSON'] };
  for (const field of ['name', 'author', 'description']) if (typeof file[field] === 'string') found[field] = file[field];
  for (const theme of Array.isArray(file.themes) ? file.themes : [file]) {
    if (!isObject(theme) || !isObject(theme.colors)) continue;
    const base = BASES.indexOf(lower([theme.base, theme.id].find((one) => typeof one === 'string') ?? ''));
    const bases = base > 0 ? [base] : DARK;
    // Cinder goes through the names from a to z, whatever their order is in the file.
    for (const name of Object.keys(theme.colors).sort()) {
      const value = theme.colors[name];
      const rgba = typeof value === 'string' ? parseColour(value) : null;
      if (rgba === null) found.wrong.push([name, value]);
      else if (isBrand(name)) brand(bases, name, rgba);
      else if (!use(bases, name, rgba)) found.unknown.push(name);
    }
  }
  if (found.unknown.length) found.notes.push(count(found.unknown.length, 'unknown colour name', 'unknown colour names'));
  if (found.wrong.length) found.notes.push(count(found.wrong.length, 'colour that could not be read', 'colours that could not be read'));
  return found;
}

// ---- CSS

const bytes = (text) => new TextEncoder().encode(text).length;
// The same text with spaces for its comments, so that every place in it stays where it is.
export const blankCss = (text) => text.replace(/\/\*[^]*?(?:\*\/|$)/g, (one) => one.replace(/[^\n]/g, ' '));
const withoutCssComments = (text) => text.replace(/\/\*[^]*?(?:\*\/|$)/g, '');
export function basesOf(selector) {
  // Match themes.cpp. Each selector contributes its own bases to the rule.
  return [...new Set(selector.split(',').flatMap((one) => basesForOne(trim(one))))].sort((a, b) => a - b);
}

function basesForOne(selector) {
  const has = (part) => selector.includes(part);
  const bases = [
    ...(has('.theme-light') ? [1] : []),
    ...(has('.theme-darker') ? [3] : []),
    ...(has('.theme-midnight') ? [2] : []),
    ...(has('.theme-dark') && !has('.theme-darker') ? DARK : []),
  ];
  if (bases.length) return bases;
  return has(':root') || selector === 'html' || selector === 'body' || has('.visual-refresh') ? [0, 1, 2, 3] : [];
}

function readCss(raw, names) {
  const { found, targets, brand, use } = collect(names);
  const header = (tag) => {
    const at = raw.indexOf(tag);
    return at < 0 ? '' : trim(raw.slice(at + tag.length).split('\n')[0]);
  };
  for (const field of ['name', 'author', 'description']) found[field] = header(`@${field}`);
  const text = withoutCssComments(raw);
  const all = []; // the declarations that count: [bases, name, value]
  const variables = new Map(); // for var(): the last one of the file, from any block
  let rules = 0;
  for (let at = 0, open; (open = text.indexOf('{', at)) >= 0; ) {
    const selector = trim(lower(trim(text.slice(at, open))).split(';').at(-1));
    if (selector.startsWith('@')) {
      at = open + 1; // @media and @supports: what is inside counts
      continue;
    }
    const close = text.indexOf('}', open);
    if (close < 0) break;
    const bases = basesOf(selector);
    let [any, other] = [false, false];
    for (const line of text.slice(open + 1, close).split(';').map(trim).filter(Boolean)) {
      const colon = line.indexOf(':');
      if (!line.startsWith('--') || colon < 0) {
        other = true;
        continue;
      }
      const [name, value] = [trim(line.slice(2, colon)), trim(line.slice(colon + 1))];
      variables.set(name, value);
      if (!bases.length) continue;
      all.push([bases, name, value]);
      any = true;
    }
    if (other || !any) rules++;
    at = close + 1;
  }
  const resolve = (value) => {
    for (let i = 0; i < 8; i++) {
      const at = value.indexOf('var(');
      if (at < 0) break;
      if (bytes(value) > 1000) return '';
      const end = value.indexOf(')', at);
      if (end < 0) break;
      const inside = value.slice(at + 4, end);
      const comma = inside.indexOf(',');
      const name = trim(comma < 0 ? inside : inside.slice(0, comma)).replace(/^--/, '');
      value = value.slice(0, at) + (variables.get(name) ?? (comma < 0 ? '' : trim(inside.slice(comma + 1)))) + value.slice(end + 1);
    }
    return value;
  };
  for (const [bases, name, value] of all) {
    if (!isBrand(name) && !targets(name).length) {
      found.unknown.push(name);
      continue;
    }
    const rgba = parseColour(resolve(value));
    if (rgba === null) found.wrong.push([name, value]);
    else if (isBrand(name)) brand(bases, name, rgba);
    else use(bases, name, rgba);
  }
  const imports = text.split('@import').length - 1;
  if (found.unknown.length) found.notes.push(count(found.unknown.length, 'variable Phoenix has no colour for', 'variables Phoenix has no colour for'));
  if (rules) found.notes.push(count(rules, 'CSS rule not supported on Phoenix', 'CSS rules not supported on Phoenix'));
  if (imports) found.notes.push('@import is not supported');
  // Cinder counts the variables that are only there for var() too. They are fine as they are.
  const own = new Set([...text.matchAll(/var\(\s*--([^\s,)]+)/g)].map((one) => one[1]));
  found.unknown = found.unknown.filter((name) => !own.has(name));
  return found;
}

export function readTheme(text, kind, names) {
  const own = text.replace(/^\ufeff/, '');
  return kind === 'json' ? readJson(own, names) : readCss(own, names);
}

// ---- What the page does with a theme

const short = (rgba) => toHex(rgba).replace(/ff$/, '');
const inside = (key, value) => `${JSON.stringify(key)}: ${JSON.stringify(value)}`;
// The same theme as the other kind of file: { text, whole }, where whole says if it still has the same colours.
export function convert(theme, kind, names) {
  // The new names stand for the old ones, so the order of the lines can't change much: [bases, name] -> value
  const parts = new Map();
  for (const [bases, name, rgba] of theme.used)
    for (const key of bases.length === 1 ? [BASES[bases[0]]] : bases.includes(1) ? ['dark', 'light'] : ['dark']) {
      const part = parts.get(key) ?? parts.set(key, new Map()).get(key);
      for (const one of isBrand(name) ? ['brand'] : Object.hasOwn(names.tokens, name) ? [name] : names.aliases[name]) {
        part.delete(one);
        part.set(one, short(rgba));
      }
    }
  const list = BASES.filter((base) => parts.has(base)).map((base) => [base, [...parts.get(base)]]);
  // In CSS the fields stand in a comment, so they can't have its end in them.
  const fields = ['name', 'author', 'description'].filter((field) => theme[field]).map((field) => [field, kind === 'css' ? theme[field].replace(/\s+|\*\//g, ' ').trim() : theme[field]]);
  let text;
  if (kind === 'css') {
    const head = fields.length ? `/**\n${fields.map(([field, value]) => ` * @${field} ${value}\n`).join('')} */\n` : '';
    text = head + list.map(([base, all]) => `.theme-${base} {\n${all.map(([name, value]) => `  --${name === 'brand' ? 'brand-experiment' : name}: ${value};\n`).join('')}}\n`).join('\n');
  } else {
    const colours = (all, space) => all.map(([name, value]) => `${space}${inside(name, value)}`).join(',\n');
    const head = fields.map(([field, value]) => `  ${inside(field, value)},\n`).join('');
    text = `{\n${head}  "themes": [${list
      .map(([base, all]) => `\n    {\n      "base": "${base}",\n      "colors": {\n${colours(all, '        ')}\n      }\n    }`)
      .join(',')}${list.length ? '\n  ' : ''}]\n}\n`;
  }
  const again = readTheme(text, kind, names);
  const all = (one) => JSON.stringify(one.over.map((map) => [...map].sort()));
  return { text, whole: all(again) === all(theme) && !theme.unknown.length && !theme.wrong.length };
}

// Where a file stops being JSON, in words, or null when it is JSON. The browsers' own messages differ, and most name no line.
export function jsonTrouble(text) {
  if (isObject(parseJson(text))) return null;
  const clean = withoutComments(text);
  if (clean === null) return 'A comment starts with /* and has no */ at its end.';
  let at = 0;
  const fail = (words, where = at) => {
    throw Object.assign(Error(words), { line: clean.slice(0, where).split('\n').length });
  };
  const skip = () => {
    while (at < clean.length && ' \t\r\n'.includes(clean[at])) at++;
  };
  const string = (what) => {
    const from = at;
    if (clean[at] !== '"') fail(/['‘’“”]/.test(clean[at] ?? '') ? 'Use straight double quotes: "' : `${what} is missing here. Put it in double quotes.`);
    for (at++; clean[at] !== '"'; at++) {
      if (at >= clean.length || clean[at] === '\n') fail('The text that starts here has no " at the end.', from);
      if (clean[at] === '\\') at++;
    }
    at++;
    try {
      JSON.parse(clean.slice(from, at));
    } catch {
      fail('There’s a \\ in this text that JSON doesn’t understand.', from);
    }
  };
  // The end of what stood before the space: a comma that is missing belongs there.
  const before = () => clean.slice(0, at).trimEnd().length;
  const inside = (close, one) => {
    const from = at++;
    skip();
    if (clean[at] === close) return void at++;
    for (;;) {
      one();
      skip();
      if (clean[at] === close) return void at++;
      if (at >= clean.length) fail(`The ${clean[from]} on this line has no matching ${close}.`, from);
      if (clean[at] !== ',') fail(`There’s a comma or a ${close} missing at the end of this line.`, before());
      const comma = at++;
      skip();
      if (clean[at] === close) fail(`The last entry before a ${close} can’t have a comma after it. Remove this comma.`, comma);
    }
  };
  const value = () => {
    skip();
    if (clean[at] === '{')
      return inside('}', () => {
        string('A name');
        skip();
        if (clean[at] !== ':') fail('There’s a colon missing after the name.', before());
        at++;
        value();
      });
    if (clean[at] === '[') return inside(']', value);
    const word = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)(?![\w.])/.exec(clean.slice(at, at + 400));
    if (word) return void (at += word[0].length);
    string('A value');
  };
  try {
    skip();
    if (clean[at] !== '{') fail('The file has to start with a {.');
    value();
    skip();
    if (at < clean.length) fail('The theme ends before this, but there’s more text after it.');
  } catch (e) {
    if (!e.line) return 'There are too many brackets inside each other.';
    return `Line ${e.line}: ${e.message}`;
  }
  return 'There’s a number or character in here that Cinder can’t read.';
}
