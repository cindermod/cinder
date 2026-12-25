// The small part of Markdown that the pages of /docs and docs/writing-plugins.md use, as HTML.
const escape = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const TOKEN = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`|\/\/[^\n]*|\b(?:import|from|const|export|default|if|return|function|let|async|await|static|using|auto|true|false|for|of|void|new|class)\b/g;
const PLAIN = new Set(['', 'text', 'sh', 'json']);

export const slug = (text) => text.toLowerCase().replace(/`/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export function code(text, language = 'ts') {
  if (PLAIN.has(language)) return escape(text);
  let html = '';
  let at = 0;
  for (const match of text.matchAll(TOKEN)) {
    const kind = match[0].startsWith('//') ? 'comment' : /^["'`]/.test(match[0]) ? 'string' : 'keyword';
    html += `${escape(text.slice(at, match.index))}<span class="tok-${kind}">${escape(match[0])}</span>`;
    at = match.index + match[0].length;
  }
  return html + escape(curly(text.slice(at)));
}

// Copy buttons come from components/Enhancements.jsx, which looks for .listing.
export const listing = (text, language, caption = 'Example') =>
  `<figure class="listing"><figcaption>${escape(caption)}</figcaption><pre tabindex="0"><code>${code(text, language)}</code></pre></figure>`;

// The website's apostrophe. Not for code.
export const curly = (text) => text.replace(/(?<=\w|^)'(?=\w)/g, '’');

// Text with `code`, **bold** and [links](address). link() says where an address leads.
export function inline(text, link = (address) => address) {
  let html = '';
  let at = 0;
  const parts = /(`+)(.+?)\1(?!`)|\*\*(.+?)\*\*|\[((?:[^\][]|`[^`]*`)+)\]\(([^()\s]+)\)/gs;
  for (const match of text.matchAll(parts)) {
    html += escape(curly(text.slice(at, match.index)));
    if (match[1]) html += `<code>${escape(match[2].replace(/^ (.+) $/s, '$1'))}</code>`;
    else if (match[3]) html += `<strong>${inline(match[3], link)}</strong>`;
    else html += `<a href="${escape(link(match[5]))}">${inline(match[4], link)}</a>`;
    at = match.index + match[0].length;
  }
  return html + escape(curly(text.slice(at)));
}

// Cuts a text into sentences. A full stop inside `code` or brackets, in a number or after "e.g." doesn't end one.
export function sentences(text) {
  const found = [];
  let start = 0;
  let depth = 0;
  let ticks = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '`') ticks = !ticks;
    if (ticks) continue;
    if (c === '(' || c === '[') depth++;
    if ((c === ')' || c === ']') && depth) depth--;
    if (depth || !'.!?'.includes(c)) continue;
    const rest = text.slice(i + 1);
    const end = /^["”*)]*\s+(?=["“`*([]*[A-Z0-9`"“/])/.exec(rest);
    if (!end || /\b(?:e\.g|i\.e|etc|vs)\.$|\.\.\.$/.test(text.slice(0, i + 1))) continue;
    found.push(text.slice(start, i + 1 + end[0].length).trim());
    start = i + 1 + end[0].length;
    i = start - 1;
  }
  const last = text.slice(start).trim();
  return last ? [...found, last] : found;
}

// Blocks: headings, fenced code, lists, tables and paragraphs.
export function blocks(source) {
  const lines = source.replaceAll('\r', '').split('\n');
  const found = [];
  for (let i = 0; i < lines.length; ) {
    const line = lines[i];
    let match;
    if (!line.trim()) i++;
    else if ((match = /^(\s*)```(\w*)\s*(.*)$/.exec(line))) {
      const body = [];
      for (i++; i < lines.length && !/^\s*```\s*$/.test(lines[i]); i++) body.push(lines[i].slice(match[1].length));
      if (i++ === lines.length) throw new Error(`Code that doesn't end: ${line}`);
      found.push({ type: 'code', language: match[2], caption: match[3], text: body.join('\n') });
    } else if ((match = /^(#{1,4}) (.+)$/.exec(line))) {
      found.push({ type: 'heading', level: match[1].length, text: match[2].trim() });
      i++;
    } else if ((match = /^(?:-|\d+\.) /.exec(line))) {
      const items = [];
      for (; i < lines.length && lines[i].trim() && !/^```|^#/.test(lines[i]); i++) {
        const item = /^(?:-|\d+\.) (.*)$/.exec(lines[i]);
        if (item) items.push(item[1]);
        else items[items.length - 1] += ` ${lines[i].trim()}`;
      }
      found.push({ type: 'list', ordered: !line.startsWith('-'), from: parseInt(line, 10) || 1, items });
    } else if (line.startsWith('|')) {
      const rows = [];
      for (; i < lines.length && lines[i].startsWith('|'); i++) rows.push(cells(lines[i]));
      rows.splice(1, 1);
      found.push({ type: 'table', rows });
    } else {
      const text = [];
      for (; i < lines.length && lines[i].trim() && !/^\s*```|^#{1,4} |^\||^(?:-|\d+\.) /.test(lines[i]); i++) text.push(lines[i].trim());
      found.push({ type: 'paragraph', text: text.join(' ') });
    }
  }
  return found;
}

const cells = (line) =>
  line.trim().slice(1, -1).split(/(?<!\\)\|/).map((cell) => cell.trim().replaceAll('\\|', '|'));

export function html(list, link, { cut = false } = {}) {
  return list
    .map((block) => {
      if (block.type === 'code') return listing(block.text, block.language, block.caption || undefined);
      if (block.type === 'list') {
        const tag = block.ordered ? 'ol' : 'ul';
        return `<${tag}${block.ordered && block.from > 1 ? ` start="${block.from}"` : ''}>${block.items.map((item) => `<li>${inline(item, link)}</li>`).join('')}</${tag}>`;
      }
      if (block.type === 'table') {
        const row = (tag) => (cellsOfRow) => `<tr>${cellsOfRow.map((cell) => `<${tag}>${inline(cell, link)}</${tag}>`).join('')}</tr>`;
        const [head, ...body] = block.rows;
        return `<div class="scroll-table" tabindex="0"><table><thead>${row('th')(head)}</thead><tbody>${body.map(row('td')).join('')}</tbody></table></div>`;
      }
      if (block.type === 'heading') return `<h4>${inline(block.text, link)}</h4>`;
      const all = sentences(block.text);
      if (all.length > 3 && !cut) throw new Error(`More than 3 sentences in a paragraph: ${block.text.slice(0, 90)}`);
      const parts = [];
      for (let i = 0; i < all.length; i += 3) parts.push(`<p>${inline(all.slice(i, i + 3).join(' '), link)}</p>`);
      return parts.join('');
    })
    .join('\n');
}

export const plain = (text) => curly(text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[`*]/g, ''));
