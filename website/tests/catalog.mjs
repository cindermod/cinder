// The names of Cinder's plugins, as build.py hands them to the course: the first column of the table in PROGRESS.md.
import { readFileSync } from 'node:fs';

export function catalogNames() {
  const text = readFileSync(new URL('../../PROGRESS.md', import.meta.url), 'utf8');
  return [...text.split(/^## Plugins\s*$/m)[1].split(/^## /m)[0].matchAll(/^\| *([^|]+?) *\|/gm)].map(([, name]) => name).filter((name) => !/^(Plugin|Name|[-: ]+)$/.test(name));
}
