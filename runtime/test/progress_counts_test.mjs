// Node test: the counted lines of PROGRESS.md and docs/priority-status.md match their tables
// (tools/progress-counts.mjs). git merges those lines stale when two PRs change statuses, so this
// fails until `node tools/progress-counts.mjs --write` recounts them. Also checks the tool itself on
// small samples.
// Run: node runtime/test/progress_counts_test.mjs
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
check("PROGRESS.md and priority-status.md counts match their tables (fix: node tools/progress-counts.mjs --write)", stale, []);

// PROGRESS.md: summary and the plugins/⭐ sentence from the rows.
const progress = [
    "✅ 1 · 🧩 0 · ⚠️ 0 · 🚧 0 · ⌛ 0 · ❌ 0 · 🏠 0 · 🚫 0 · ➖ 2",
    "",
    "3 plugins: all that Vencord lists. 1 rows have a ⭐ (the list).",
    "",
    "| Plugin | Status | ⭐ | Description | Notes |",
    "|---|---|---|---|---|",
    "| A | ✅ | ⭐ | a | done |",
    "| B | ✅ | ⭐ | b | done (was ➖ before a merge) |",
    "| C | ➖ |  | c | not started |",
    "",
    "| Badges | ✅ | another table, not counted |",
].join("\n");
const p = T.fixProgress(progress);
check("stale summary recounted", p.text.split("\n")[0], "✅ 2 · 🧩 0 · ⚠️ 0 · 🚧 0 · ⌛ 0 · ❌ 0 · 🏠 0 · 🚫 0 · ➖ 1");
check("⭐ count recounted, plugin total kept", p.text.split("\n")[2], "3 plugins: all that Vencord lists. 2 rows have a ⭐ (the list).");
check("both reported", p.stale.length, 2);
check("other tables not counted", T.progressRows(progress).map(r => r.name), ["A", "B", "C"]);
check("a fixed file is up to date", T.fixProgress(p.text).stale, []);
check("unknown status reported", T.fixProgress(progress.replace("| C | ➖ |", "| C | ?? |")).stale.some(s => s.includes("C (??)")), true);

// priority-status.md: listed plugins and the rest.
const list = "# priority\nA\nB\nC\n";
const priority = [
    "Counts (the 3 in `priority-plugins.txt`): done 3.",
    "Also in the table, ported from `vencord-triage.md` (1): done 1",
    "(Zed).",
    "",
    "| Plugin | Status | Notes |",
    "|---|---|---|",
    "| A | done | x |",
    "| B | partial | y |",
    "| C | todo D | z |",
    "| Yak | partial | ported from the triage |",
    "| Zed | done | ported from the triage |",
].join("\n");
const q = T.fixPriority(priority, list);
check("counts line recounted (todo X counts as todo)", q.text.split("\n")[0], "Counts (the 3 in `priority-plugins.txt`): done 1, partial 1, todo 1.");
check("'Also in the table' counts and names", q.text.split("\n").slice(1, 3), ["Also in the table, ported from `vencord-triage.md` (2): done 1, partial 1", "(Yak, Zed)."]);
check("a fixed file is up to date", T.fixPriority(q.text, list).stale, []);
check("a listed plugin without a row is reported", T.fixPriority(priority, list + "D\n").stale.some(s => s.includes("no row for D")), true);

process.stdout.write(`\n${n - bad}/${n} passed\n`);
process.exit(bad ? 1 : 0);
