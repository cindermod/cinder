// One line per test, and the reason right below a test that failed. Node's own list names the reasons only after the last
// test, so a run that is stopped before that would never say them.
import { relative } from 'node:path';

const LINES = 14; // of a reason

export function reason(error) {
  const cause = error?.cause ?? error;
  const said = String(cause?.stack ?? cause).split('\n').map((line) => (line.length > 400 ? `${line.slice(0, 400)}...` : line));
  // The message, then the places in our own files.
  const from = said.findIndex((line) => /^\s+at /.test(line));
  if (from < 0) return said.slice(0, LINES);
  const places = said.slice(from).filter((line) => /^\s+at /.test(line) && !line.includes('node:'));
  return [...said.slice(0, Math.min(from, LINES)), ...places.slice(0, 4).map((line) => line.replace(/file:\/\/\S*?(?=\/tests\/|\/course\/)/, 'website'))];
}

export default async function* (events) {
  const count = { pass: 0, fail: 0, skipped: 0 };
  for await (const { type, data } of events) {
    if (type === 'test:stdout' || type === 'test:stderr') yield data.message;
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    const space = '  '.repeat(data.nesting);
    const skipped = data.skip !== undefined && data.skip !== false;
    const kind = type === 'test:fail' ? 'fail' : skipped ? 'skipped' : 'pass';
    count[kind]++;
    const name = data.name.endsWith('.mjs') ? relative(process.cwd(), data.name) : data.name;
    yield `${space}${{ pass: 'ok', fail: 'FAILED', skipped: 'not run' }[kind]}  ${name} (${Math.round(data.details.duration_ms)} ms)${typeof data.skip === 'string' && data.skip ? `: ${data.skip}` : ''}\n`;
    if (kind === 'fail') yield `${reason(data.details.error).map((line) => `${space}    ${line}`).join('\n')}\n`;
  }
  yield `${count.pass} passed, ${count.fail} failed, ${count.skipped} not run\n`;
}
