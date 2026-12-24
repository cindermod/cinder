// The code grows from step to step, and it is the reader's own. So a step adds its lines to what is there instead of
// replacing it. Each of these returns null if the code looks so different that the place can't be found.

const withComma = (line) => (/[,{([]\s*$/.test(line) ? line : line.replace(/\s*$/, ','));

// Adds lines after the line that starts with `name`, such as "description:".
export function addAfter(code, name, text) {
  const lines = code.split('\n');
  const i = lines.findIndex((line) => line.trim().startsWith(name));
  if (i < 0) return null;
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
