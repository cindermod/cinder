// Turns the import and export lines of a plugin into plain JavaScript that a function can hold. Every line keeps its
// number. Only the start of a statement outside of brackets counts, so the word "import" in a text stays as it is.
const TEXT = /"(?:[^"\\\n]|\\[\s\S])*"?|'(?:[^'\\\n]|\\[\s\S])*'?|`(?:[^`\\]|\\[\s\S])*`?|\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/y;
const REGEX = /\/(?![/*])(?:[^\\/[\n]|\\.|\[(?:[^\]\\\n]|\\.)*\])+\/[a-z]*/y;
const WORD = /[\w$]+/y;
const IMPORT =
  /import\s*(?:(type\b)\s*)?(?:([\w$]+)\s*(?:,\s*)?)?(?:(?:\{([^}]*)\}|\*\s*as\s+([\w$]+))\s*)?(?:from\s*)?(["'])([^"'\n]*)\5[ \t]*;?/y;
const EXPORT = /export\s+(?:(default\b)\s*)?/y;

function at(pattern, code, i) {
  pattern.lastIndex = i;
  return pattern.exec(code);
}

function imported([all, type, main, list, whole, , name]) {
  const lines = '\n'.repeat(all.split('\n').length - 1);
  if (type) return lines;
  const from = JSON.stringify(name);
  const names = (list ?? '')
    .split(',')
    .map((part) => part.trim().split(/\s+as\s+/))
    .filter(([key]) => key && !key.startsWith('type '));
  const wanted = [...(main ? ['default'] : []), ...names.map(([key]) => key)];
  const parts = [...(main ? [`default: ${main}`] : []), ...names.map(([key, as]) => (as ? `${key}: ${as}` : key))];
  const target = whole ?? `{ ${parts.join(', ')} }`;
  const both = whole && main ? `const { default: ${main} } = __use(${from}, ["default"]);` : '';
  return `${both}const ${target} = __use(${from}, ${JSON.stringify(whole ? [] : wanted)});${lines}`;
}

export function places(code) {
  let out = '';
  let depth = 0;
  let before = ''; // the last character that means something
  let word = '';
  for (let i = 0; i < code.length; ) {
    const c = code[i];
    let found = at(TEXT, code, i);
    if (!found && c === '/' && (!before || /[(,=:[!&|?{};+\-*%<>~^]/.test(before) || word === 'return')) found = at(REGEX, code, i);
    if (found) {
      out += found[0];
      if (!/^\/[/*]/.test(found[0])) [before, word] = ['"', ''];
      i += found[0].length;
      continue;
    }
    const letters = at(WORD, code, i);
    if (letters) {
      if (!depth && before !== '.') {
        const line = letters[0] === 'import' && at(IMPORT, code, i);
        const given = letters[0] === 'export' && at(EXPORT, code, i);
        if (line || given) {
          out += line ? imported(line) : (given[1] ? '__out.default = ' : '') + given[0].replace(/[^\n]/g, '');
          i += (line || given)[0].length;
          [before, word] = [line ? ';' : '=', ''];
          continue;
        }
      }
      out += word = letters[0];
      before = 'a';
      i += word.length;
      continue;
    }
    if ('({['.includes(c)) depth++;
    if (')}]'.includes(c)) depth--;
    if (/\S/.test(c)) [before, word] = [c, ''];
    out += c;
    i++;
  }
  return out;
}
