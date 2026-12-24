// The code grows from step to step, and it is the reader's own. So a step adds its lines to what is there instead of
// replacing it. Each of these returns null if the code looks so different that the place can't be found.

const withComma = (line) => (/[,{([]\s*$/.test(line) ? line : line.replace(/\s*$/, ','));

// Adds lines after the line that starts with `name`, such as "description:".
export function addAfter(code, name, text) {
  const lines = code.split('\n');
  const i = lines.findIndex((line) => line.trim().startsWith(name));
  if (i < 0 || /\[\s*$/.test(lines[i])) return null; // not there, or it goes on in the next line
  lines[i] = withComma(lines[i]);
  lines.splice(i + 1, 0, text);
  return lines.join('\n');
}

// Adds lines at the end of the plugin, before the closing "});".
export function addAtEnd(code, text) {
  const end = code.lastIndexOf('\n});');
  if (end < 0) return null;
  const lines = code.slice(0, end).trimEnd().split('\n');
  lines.push(withComma(lines.pop()), '', text);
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

const VALUE = (name) => new RegExp(`^(\\s*${name}:\\s*)("(?:[^"\\\\\\n]|\\\\.)*")`, 'm');

export function getText(code, name) {
  try {
    return JSON.parse(code.match(VALUE(name))[2]);
  } catch {
    return null;
  }
}

export function setText(code, name, value) {
  if (getText(code, name) === null) return null;
  return code.replace(VALUE(name), (_, before) => before + JSON.stringify(value));
}
