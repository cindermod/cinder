#!/usr/bin/env node
// Recounts the summary lines of PROGRESS.md and docs/priority-status.md from their tables, the
// lines git merges stale when two PRs change statuses (each side's count is right, the merge is not).
//
//   node tools/progress-counts.mjs           check: prints what is stale, exits 1 if anything is
//   node tools/progress-counts.mjs --write   rewrite the stale lines in place
//
// What it counts:
// - PROGRESS.md: the Summary line (one count per status emoji, in the legend's order) and the
//   "N plugins: ... M rows have a ⭐" sentence, from the plugin table (rows with the ⭐ column).
// - docs/priority-status.md: the "Counts (the N in `priority-plugins.txt`)" line, from the rows of
//   plugins in docs/priority-plugins.txt, and the "Also in the table" paragraph (its counts and its
//   list of names), from the other rows. A status is the first word of the row's Status cell.
// runtime/test/progress_counts_test.mjs runs the check with the other tests.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
export const EMOJI = ["✅", "🧩", "⚠️", "🚧", "⌛", "❌", "🏠", "🚫", "➖"];
const WORDS = ["core", "done", "partial", "n/a", "stock", "todo", "unknown"];

// PROGRESS.md's plugin rows: | Plugin | status | ⭐ or blank | description | notes |
export function progressRows(text) {
    const rows = [];
    for (const line of text.split("\n")) {
        const m = /^\| ([^|]+?) \| (\S+) \| (⭐)? *\|/.exec(line);
        if (m && m[1] !== "Plugin") rows.push({ name: m[1], status: m[2], star: !!m[3] });
    }
    return rows;
}

export function progressSummary(rows) {
    const n = Object.fromEntries(EMOJI.map(e => [e, 0]));
    for (const r of rows) if (r.status in n) n[r.status]++;
    return EMOJI.map(e => `${e} ${n[e]}`).join(" · ");
}

// Returns { text, stale: [descriptions] } with PROGRESS.md's counted lines as the table says.
export function fixProgress(text) {
    const rows = progressRows(text);
    const stale = [];
    const unknown = rows.filter(r => !EMOJI.includes(r.status));
    if (unknown.length) stale.push(`PROGRESS.md: rows with an unknown status: ${unknown.map(r => `${r.name} (${r.status})`).join(", ")}`);
    const want = progressSummary(rows);
    text = text.replace(/^✅ \d+ · .*$/m, line => {
        if (line !== want) stale.push(`PROGRESS.md summary\n    is:        ${line}\n    should be: ${want}`);
        return want;
    });
    const stars = rows.filter(r => r.star).length;
    text = text.replace(/^(\d+) plugins:(.*?)(\d+) rows have a ⭐/m, (line, total, mid, star) => {
        const fixed = `${rows.length} plugins:${mid}${stars} rows have a ⭐`;
        if (+total !== rows.length || +star !== stars) stale.push(`PROGRESS.md: "${total} plugins … ${star} rows have a ⭐" should be ${rows.length} and ${stars}`);
        return fixed;
    });
    return { text, stale };
}

// docs/priority-status.md's rows: | Plugin | status | notes |
export function priorityRows(text) {
    const rows = [];
    for (const line of text.split("\n")) {
        const m = /^\| ([^|]+?) \| ([^|]+?) \|/.exec(line);
        if (!m || m[1] === "Plugin" || /^-+$/.test(m[1])) continue;
        rows.push({ name: m[1], status: m[2].trim().split(/\s+/)[0] });
    }
    return rows;
}

const countWords = rows => {
    const n = new Map();
    for (const r of rows) n.set(r.status, (n.get(r.status) ?? 0) + 1);
    const known = WORDS.filter(w => n.has(w)).map(w => `${w} ${n.get(w)}`);
    const other = [...n.keys()].filter(w => !WORDS.includes(w)).sort().map(w => `${w} ${n.get(w)}`);
    return [...known, ...other].join(", ");
};

// The names of a paragraph's list, wrapped as the file wraps them (lines up to 100 characters).
function wrapNames(names, first) {
    const lines = [];
    let cur = first;
    names.forEach((name, i) => {
        const word = (i === 0 ? "(" : "") + name + (i === names.length - 1 ? ")." : ",");
        if (cur.length + 1 + word.length > 100) { lines.push(cur); cur = word; }
        else cur += (cur ? " " : "") + word;
    });
    lines.push(cur);
    return lines.join("\n");
}

export function fixPriority(text, listText) {
    const listed = new Set(listText.split("\n").map(l => l.trim()).filter(l => l && !l.startsWith("#")));
    const rows = priorityRows(text);
    const stale = [];
    const inList = rows.filter(r => listed.has(r.name)), extra = rows.filter(r => !listed.has(r.name));
    const noRow = [...listed].filter(n => !rows.some(r => r.name === n));
    if (noRow.length) stale.push(`priority-status.md: no row for ${noRow.join(", ")}`);
    const want = `Counts (the ${listed.size} in \`priority-plugins.txt\`): ${countWords(inList)}.`;
    text = text.replace(/^Counts \(the \d+ in `priority-plugins\.txt`\): .*$/m, line => {
        if (line !== want) stale.push(`priority-status.md counts\n    is:        ${line}\n    should be: ${want}`);
        return want;
    });
    const names = extra.map(r => r.name).sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" }));
    text = text.replace(/^Also in the table, ported from `vencord-triage\.md` \(\d+\): [\s\S]*?\)\.$/m, para => {
        const head = `Also in the table, ported from \`vencord-triage.md\` (${extra.length}): ${countWords(extra)}`;
        const fixed = head + "\n" + wrapNames(names, "");
        if (para !== fixed) stale.push(`priority-status.md "Also in the table" paragraph\n    should be: ${fixed.replace(/\n/g, "\n               ")}`);
        return fixed;
    });
    return { text, stale };
}

// A Windows checkout (core.autocrlf) has CRLF line endings: count on LF, and write a file back with
// its own endings.
function readLf(file) {
    const raw = fs.readFileSync(file, "utf8");
    return { text: raw.replace(/\r\n/g, "\n"), crlf: raw.includes("\r\n") };
}
function writeAs(file, text, crlf) {
    fs.writeFileSync(file, crlf ? text.replace(/\n/g, "\r\n") : text);
}

export function run(write, root = ROOT) {
    const files = {
        progress: path.join(root, "PROGRESS.md"),
        priority: path.join(root, "docs", "priority-status.md"),
        list: path.join(root, "docs", "priority-plugins.txt"),
    };
    const progress = readLf(files.progress), priority = readLf(files.priority);
    const p = fixProgress(progress.text);
    const q = fixPriority(priority.text, readLf(files.list).text);
    if (write) {
        writeAs(files.progress, p.text, progress.crlf);
        writeAs(files.priority, q.text, priority.crlf);
    }
    return [...p.stale, ...q.stale];
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const write = process.argv.includes("--write");
    const stale = run(write);
    if (!stale.length) { console.log("progress counts: up to date"); process.exit(0); }
    for (const s of stale) console.log((write ? "fixed: " : "stale: ") + s);
    process.exit(write ? 0 : 1);
}
