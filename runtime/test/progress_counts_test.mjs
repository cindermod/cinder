// Node test: the counted lines of PROGRESS.md, README.md, docs/plugin-status.md and docs/release-notes-linux.txt match
// the tables and docs/linux-plugins.md (tools/progress-counts.mjs). git merges those lines stale when two PRs change statuses, so this
// fails until `node tools/progress-counts.mjs --write` recounts them. Also checks the tool itself on
// small samples.
// Run: node runtime/test/progress_counts_test.mjs
import "./keep_in_folder.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const T = await import(pathToFileURL(path.join(ROOT, "tools", "progress-counts.mjs")).href);

let n = 0, bad = 0;
const check = (name, got, want) => {
    n++;
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) bad++;
    process.stdout.write((ok ? "PASS " : "FAIL ") + name + (ok ? "" : `\n    want ${JSON.stringify(want)}\n    got  ${JSON.stringify(got)}`) + "\n");
};

// The repository's own docs.
const stale = T.run(false, ROOT);
check("PROGRESS.md, README.md, plugin-status.md and release-notes-linux.txt counts match the tables (fix: node tools/progress-counts.mjs --write)", stale, []);

// PROGRESS.md: summary and the "N plugins:" sentence from the rows.
const progress = [
    "✅ 1 · 🧩 0 · ⚠️ 0 · 🚧 0 · ⌛ 0 · ❌ 0 · 🏠 0 · 🚫 0 · ➖ 2",
    "",
    "2 plugins: all that Vencord lists.",
    "",
    "| Plugin | Status | Description | Notes |",
    "|---|---|---|---|",
    "| A | ✅ | a | done |",
    "| B | ✅ | b \\| c | done (was ➖ before a merge) |",
    "| C | ➖ | c | not started |",
    "",
    "| Badges | ✅ | another table, not counted |",
].join("\n");
const p = T.fixProgress(progress);
check("stale summary recounted", p.text.split("\n")[0], "✅ 2 · 🧩 0 · ⚠️ 0 · 🚧 0 · ⌛ 0 · ❌ 0 · 🏠 0 · 🚫 0 · ➖ 1");
check("plugin total recounted", p.text.split("\n")[2], "3 plugins: all that Vencord lists.");
check("both reported", p.stale.length, 2);
check("other tables not counted", T.progressRows(progress).map(r => r.name), ["A", "B", "C"]);
check("a fixed file is up to date", T.fixProgress(p.text).stale, []);
check("unknown status reported", T.fixProgress(progress.replace("| C | ➖ |", "| C | ?? |")).stale.some(s => s.includes("C (??)")), true);

// README.md: the sentence with PROGRESS.md's counts, wrapped as it is.
const readme = "One 5.\n\nThe [table](PROGRESS.md) covers 9 plugins and features. It counts 9 as done,\n9 built into Cinder and 9 with partial support. 9 stays.\n";
const rd = T.fixReadme(readme, T.progressRows(progress));
check("README counts from the table", rd.text, "One 5.\n\nThe [table](PROGRESS.md) covers 3 plugins and features. It counts 2 as done,\n0 built into Cinder and 0 with partial support. 9 stays.\n");
check("a stale README is reported, a fixed one not", [rd.stale.length, T.fixReadme(rd.text, T.progressRows(progress)).stale.length], [1, 0]);
check("a README without the sentence is reported", T.fixReadme("Nothing.\n", []).stale.length, 1);

// plugin-status.md: the counts of its rows.
const detail = [
    "Counts: done 3.",
    "",
    "| Plugin | Status | Notes |",
    "|---|---|---|",
    "| A | done | x |",
    "| B | partial | y |",
    "| C | todo D | z |",
].join("\n");
const q = T.fixDetail(detail);
check("counts line recounted (todo X counts as todo)", q.text.split("\n")[0], "Counts: done 1, partial 1, todo 1.");
check("a fixed file is up to date", T.fixDetail(q.text).stale, []);

// release-notes-linux.txt: the counts of linux-plugins.md, which is written from the code.
const plugins = "# Plugins on Linux\n\n**3** have all they need, **2** work in part, **1** can't do anything yet.\n";
const notes = "# Cinder on Linux\n\nOf the 9 plugins that come with Cinder, 9 have all they need on Linux, 9 work in part and 9 can't do anything yet. Those 9 have no switch.\n";
const ln = T.fixLinuxNotes(notes, plugins);
check("the Linux notes get them", ln.text, "# Cinder on Linux\n\nOf the 6 plugins that come with Cinder, 3 have all they need on Linux, 2 work in part and 1 can't do anything yet. Those 1 have no switch.\n");
check("stale notes are reported, fixed ones not", [ln.stale.length, T.fixLinuxNotes(ln.text, plugins).stale.length], [1, 0]);
check("so are notes or a list without the sentence", [T.fixLinuxNotes("Nothing.\n", plugins).stale.length, T.fixLinuxNotes(notes, "Nothing.\n").stale.length], [1, 1]);

// The same files with CRLF line endings (a Windows checkout): counted alike, written back as CRLF.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "progress-counts-"));
try {
    fs.mkdirSync(path.join(tmp, "docs"));
    const crlf = s => s.replace(/\n/g, "\r\n");
    fs.writeFileSync(path.join(tmp, "PROGRESS.md"), crlf(p.text));
    fs.writeFileSync(path.join(tmp, "README.md"), crlf(readme));
    fs.writeFileSync(path.join(tmp, "docs", "plugin-status.md"), crlf(detail));
    fs.writeFileSync(path.join(tmp, "docs", "release-notes-linux.txt"), crlf(notes));
    fs.writeFileSync(path.join(tmp, "docs", "linux-plugins.md"), crlf(plugins));
    check("CRLF files: the same stale lines as with LF", T.run(false, tmp), [...rd.stale, ...T.fixDetail(detail).stale, ...ln.stale]);
    T.run(true, tmp);
    const fixed = fs.readFileSync(path.join(tmp, "docs", "plugin-status.md"), "utf8");
    const fixedReadme = fs.readFileSync(path.join(tmp, "README.md"), "utf8");
    const fixedNotes = fs.readFileSync(path.join(tmp, "docs", "release-notes-linux.txt"), "utf8");
    check("CRLF files: written back as CRLF, up to date",
        [fixed === crlf(q.text), fixedReadme === crlf(rd.text), fixedNotes === crlf(ln.text), T.run(false, tmp)], [true, true, true, []]);
} finally {
    fs.rmSync(tmp, { recursive: true, force: true });
}

process.stdout.write(`\n${n - bad}/${n} passed\n`);
process.exit(bad ? 1 : 0);
