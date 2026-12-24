// Node test: every C++ test script (test/*.sh) compiles with $SAN_FLAGS from test/sanitize.inc, so that
// CINDER_SANITIZE reaches all of them (docs/building.md).
// Run: node runtime/test/sanitize_scripts_test.mjs
import "./keep_in_folder.mjs";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const DIR = path.dirname(fileURLToPath(import.meta.url));

// Times, which say nothing in a sanitizer build.
const NOT = new Set(["perf_bench.sh"]);
let n = 0, bad = 0;
for (const f of fs.readdirSync(DIR).filter(f => f.endsWith(".sh") && !NOT.has(f)).sort()) {
    const lines = fs.readFileSync(path.join(DIR, f), "utf8").split("\n").filter(l => !l.startsWith("#"));
    if (!lines.some(l => l.includes("${CXX:-"))) continue;
    n++;
    const ok = lines.includes(". test/sanitize.inc") && lines.some(l => /\$SAN_(FLAGS|PRELOAD)/.test(l));
    if (!ok) bad++;
    process.stdout.write(`${ok ? "PASS" : "FAIL"} ${f} takes CINDER_SANITIZE\n`);
}
if (n < 40) { bad++; process.stdout.write(`FAIL only ${n} scripts that compile a test were found\n`); }
process.stdout.write(bad ? `${bad} FAILED\n` : `all ${n} passed\n`);
process.exit(bad ? 1 : 0);
