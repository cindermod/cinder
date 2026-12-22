#!/usr/bin/env node
// Recounts the summary lines of PROGRESS.md and docs/plugin-status.md from their tables, the
// lines git merges stale when two PRs change statuses (each side's count is right, the merge is not),
// and the same counts in README.md.
//
//   node tools/progress-counts.mjs           check: prints what is stale, exits 1 if anything is
//   node tools/progress-counts.mjs --write   rewrite the stale lines in place
//
// What it counts:
// - PROGRESS.md: the Summary line (one count per status emoji, in the legend's order) and the
//   "N plugins: ..." sentence, from the plugin table.
// - README.md: "covers N plugins and features. It counts N as done, N built into Cinder and N with
//   partial support", from PROGRESS.md's plugin table.
// - docs/plugin-status.md: the "Counts:" line, from its rows. A status is the first word of the row's
//   Status cell.
// runtime/test/progress_counts_test.mjs runs the check with the other tests.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
export const EMOJI = ["✅", "🧩", "⚠️", "🚧", "⌛", "❌", "🏠", "🚫", "➖"];
const WORDS = ["core", "done", "partial", "n/a", "stock", "todo", "unknown"];

// PROGRESS.md's plugin rows: | Plugin | status | description | notes |
export function progressRows(text) {
    const rows = [];
    for (const line of text.split("\n")) {
        const m = /^\| ([^|]+?) \| (\S+) \| (?:\\\||[^|])+ \| /.exec(line);
        if (m && m[1] !== "Plugin") rows.push({ name: m[1], status: m[2] });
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
    text = text.replace(/^(\d+) plugins:/m, (line, total) => {
        if (+total !== rows.length) stale.push(`PROGRESS.md: "${total} plugins" should be ${rows.length}`);
        return `${rows.length} plugins:`;
    });
    return { text, stale };
}

// README.md's sentence, with the counts of PROGRESS.md's rows.
export function fixReadme(text, rows) {
    const n = emoji => rows.filter(r => r.status === emoji).length;
    const counts = [rows.length, n("✅"), n("🧩"), n("⚠️")];
    const stale = [];
    let found = false;
    text = text.replace(/covers \d+ plugins and features\.\s+It counts \d+ as done,\s+\d+ built into Cinder and \d+ with partial support/, was => {
        found = true;
        let i = 0;
        const fixed = was.replace(/\d+/g, () => counts[i++]);
        if (fixed !== was) stale.push(`README.md\n    is:        ${was.replace(/\s+/g, " ")}\n    should be: ${fixed.replace(/\s+/g, " ")}`);
        return fixed;
    });
    if (!found) stale.push("README.md: the sentence with the counts of PROGRESS.md is gone or worded differently (fixReadme in tools/progress-counts.mjs)");
    return { text, stale };
}

// docs/plugin-status.md's rows: | Plugin | status | notes |
export function detailRows(text) {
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

export function fixDetail(text) {
    const want = `Counts: ${countWords(detailRows(text))}.`;
    const stale = [];
    text = text.replace(/^Counts: .*$/m, line => {
        if (line !== want) stale.push(`plugin-status.md counts\n    is:        ${line}\n    should be: ${want}`);
        return want;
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
        readme: path.join(root, "README.md"),
        detail: path.join(root, "docs", "plugin-status.md"),
    };
    const progress = readLf(files.progress), readme = readLf(files.readme), detail = readLf(files.detail);
    const p = fixProgress(progress.text);
    const r = fixReadme(readme.text, progressRows(progress.text));
    const q = fixDetail(detail.text);
    if (write) {
        writeAs(files.progress, p.text, progress.crlf);
        writeAs(files.readme, r.text, readme.crlf);
        writeAs(files.detail, q.text, detail.crlf);
    }
    return [...p.stale, ...r.stale, ...q.stale];
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const write = process.argv.includes("--write");
    const stale = run(write);
    if (!stale.length) { console.log("progress counts: up to date"); process.exit(0); }
    for (const s of stale) console.log((write ? "fixed: " : "stale: ") + s);
    process.exit(write ? 0 : 1);
}
