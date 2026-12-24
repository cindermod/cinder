// docs/linux-status.md: one row for every bundled plugin, with a state it explains, and the numbers in its text are
// those of the table.
// Run: node runtime/test/linux_status_test.mjs
import "./keep_in_folder.mjs";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

let n = 0, bad = 0;
function check(what, got, want) {
    n++;
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) bad++;
    process.stdout.write(`${ok ? "PASS" : "FAIL"} ${what}${ok ? "" : `: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}\n`);
}

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const plugins = path.join(root, "runtime/plugins");
const names = fs.readdirSync(plugins).flatMap(d => ["index.ts", "index.tsx"].map(f => path.join(plugins, d, f)).filter(f => fs.existsSync(f)))
    .map(f => /^ {4}name: "(.+?)"/m.exec(fs.readFileSync(f, "utf8"))[1]);
const text = fs.readFileSync(path.join(root, "docs/linux-status.md"), "utf8").replace(/\r\n/g, "\n");
const rows = t => t.split("\n").filter(l => /^\| (?!Plugin |Feature |-)/.test(l)).map(l => l.split(" | ").map(c => c.replace(/^\| | \|$/g, "")));
const [head, table] = text.split("\n## Plugins\n");
const states = [...head.matchAll(/^- \*\*(.+?)\*\*: /gm)].map(m => m[1]);
const list = rows(table);

const sorted = a => [...a].sort();
check("every bundled plugin has its row", sorted(list.map(r => r[0])), sorted(names));
check("five cells in each row", [...rows(head), ...list].filter(r => r.length !== 5).map(r => r[0]), []);
check("each state is one the text explains", [...rows(head), ...list].filter(r => !states.includes(r[1])).map(r => r[0]), []);
const count = s => list.filter(r => r[1] === s).length;
check("the numbers in the text", /Of (\d+) bundled plugins: (\d+) work, (\d+) work partly, (\d+) is off and says so, (\d+) can't be tested here\./
    .exec(head.replace(/\n/g, " "))?.slice(1).map(Number),
    [names.length, count("works"), count("partly"), count("off, says so"), count("not testable here")]);
check("a plugin nobody saw isn't left out of the numbers", count("not seen"), 0);

process.stdout.write(`\n${n - bad}/${n} passed\n`);
process.exit(bad ? 1 : 0);
