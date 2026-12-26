// Turns the site's own finished HTML into Markdown for the MCP server and llms-full.txt, so both say what the pages say.
// Only the tags that the pages use. Another one is an error: otherwise its text could go missing without anybody noticing.
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: ' ', '#39': "'", '#x27': "'" };
const unescape = (text) =>
  text.replace(/&([a-z]+|#\w+);/g, (all, name) => {
    if (!Object.hasOwn(ENTITIES, name)) throw new Error(`Unknown entity ${all}`);
    return ENTITIES[name];
  });
const BLOCKS = new Set(['p', 'div', 'section', 'article', 'figure', 'details', 'dl', 'dd', 'ul', 'ol', 'table']);
const SILENT = new Set(['thead', 'tbody', 'small', 'span']);

export function markdown(html, address = '') {
  const page = new URL(address, 'https://cinder.inimi.dev/');
  let out = '';
  const lists = [];
  const links = [];
  let pre = false;
  let skip = 0; // inside of something that only makes sense on the page
  let cells = 0;
  const line = () => (out = out.replace(/[ \n]+$/, '') + '\n');
  const block = () => (out = out.replace(/[ \n]+$/, '') + '\n\n');
  for (const [, close, tag, attributes, text] of html.matchAll(/<(\/?)([a-z][a-z0-9]*)([^>]*)>|([^<]+)/g)) {
    if (skip) {
      if (tag === 'div' || tag === 'a' || tag === 'aside') skip += close ? -1 : 1;
      continue;
    }
    if (text !== undefined) {
      if (pre) out += unescape(text);
      else if (text.trim() || !/\n/.test(text)) out += unescape(text).replace(/\s+/g, ' ');
      continue;
    }
    if (!close && (tag === 'aside' || / hidden\b/.test(attributes) || /class="(?:anchor|toc-link|chapter-label|chapter-links)"/.test(attributes))) skip = 1;
    else if (tag === 'pre') {
      if (close) out = `${out.replace(/\n+$/, '')}\n\`\`\`\n\n`;
      else {
        block();
        out += '```\n';
      }
      pre = !close;
    } else if (tag === 'code') out += pre ? '' : '`';
    else if (tag === 'strong') out += '**';
    else if (tag === 'span' && /class="tag/.test(attributes)) out += ' - ';
    else if (SILENT.has(tag)) continue;
    else if (/^h[1-4]$/.test(tag)) {
      block();
      if (!close) out += `${'#'.repeat(Number(tag[1]))} `;
    } else if (tag === 'a') {
      if (!close) {
        links.push(unescape(/href="([^"]*)"/.exec(attributes)?.[1] ?? ''));
        out += '[';
      } else out += `](${new URL(links.pop(), page).href})`;
    } else if (tag === 'figcaption' || tag === 'summary' || tag === 'dt') {
      if (close) out += ':';
      block();
    } else if (tag === 'li') {
      if (close || !out.endsWith('\n\n')) line();
      if (!close) out += `${'  '.repeat(Math.max(0, lists.length - 1))}${lists.at(-1).ordered ? `${lists.at(-1).at++}.` : '-'} `;
    } else if (tag === 'tr') {
      if (close) {
        const head = !/\|\n$/.test(out.slice(0, out.lastIndexOf('\n') + 1));
        out += head ? ` |\n|${'---|'.repeat(cells)}\n` : ' |\n';
      }
      cells = 0;
    } else if (tag === 'th' || tag === 'td') {
      if (!close) out += cells++ ? ' | ' : '| ';
    } else if (BLOCKS.has(tag)) {
      if (tag === 'ul' || tag === 'ol') {
        if (close) lists.pop();
        else lists.push({ ordered: tag === 'ol', at: Number(/start="(\d+)"/.exec(attributes)?.[1] ?? 1) });
      }
      block();
    } else throw new Error(`Unknown tag <${tag}>`);
  }
  if (pre || skip || lists.length || links.length) throw new Error('The HTML is not complete');
  return out.replace(/\n{3,}/g, '\n\n').trim();
}

// The headings of a Markdown text with what is below each: [{ level, title, text }]. What looks like one inside of code isn't one.
export function sections(text) {
  const found = [];
  let code = false;
  let at = 0;
  for (const line of text.split('\n')) {
    if (/^\s*```/.test(line)) code = !code;
    const match = !code && /^(#{1,4}) (.+)$/.exec(line);
    if (match) found.push({ level: match[1].length, title: match[2].replace(/[`*]|\s*\{.*\}$/g, '').trim(), from: at });
    at += line.length + 1;
  }
  return found.map(({ level, title, from }, i) => ({
    level,
    title,
    own: text.slice(from, found[i + 1]?.from).trim(),
    text: text.slice(from, found.slice(i + 1).find((next) => next.level <= level)?.from).trim(),
  }));
}
