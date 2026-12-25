// Runs every node test in this folder (*_test.mjs), each in its own process, a few at a time, and
// prints one line per test and a summary. A failing test's output is printed after the summary. A test
// that can check nothing on this computer ends with "0/0 passed": it is SKIP, and named in the summary.
// They can change files in a temporary folder of this run only (test_folder.mjs).
// Exits 1 if any test fails. Each test runs with quickjs_env.mjs loaded first (no Intl, as in Cinder).
//   node runtime/test/run_all.mjs               all tests
//   node runtime/test/run_all.mjs url menus     only tests whose name contains "url" or "menus"
//   node runtime/test/run_all.mjs -v            print every test's output
// The tests bundle plugins with esbuild: run `npm install` in runtime/tools once first.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { makeFolder } from "./test_folder.mjs";

const dir = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const verbose = args.includes("-v");
const filters = args.filter(a => a !== "-v");
const tests = fs.readdirSync(dir).filter(f => f.endsWith("_test.mjs") && (!filters.length || filters.some(s => f.includes(s)))).sort();

if (!fs.existsSync(path.join(dir, "..", "tools", "node_modules", "esbuild"))) {
    process.stdout.write("esbuild is missing: run `npm install` in runtime/tools first\n");
    process.exit(1);
}
if (!tests.length) {
    process.stdout.write(`no tests match ${filters.join(", ")}\n`);
    process.exit(1);
}

const folder = makeFolder();

function run(file) {
    return new Promise(resolve => {
        const started = Date.now();
        const child = spawn(process.execPath, [...folder.flags, "--import", "./test/quickjs_env.mjs", path.join(dir, file)], { cwd: path.join(dir, ".."), env: folder.env, stdio: ["ignore", "pipe", "pipe"] });
        let out = "";
        child.stdout.on("data", d => { out += d; });
        child.stderr.on("data", d => { out += d; });
        child.on("close", code => {
            const last = out.trim().split("\n").pop() ?? "";
            resolve({ file, ok: code === 0, skipped: code === 0 && last === "0/0 passed", out, last, secs: (Date.now() - started) / 1000 });
        });
    });
}

const results = [];
const queue = [...tests];
const workers = Array.from({ length: Math.min(4, os.availableParallelism?.() ?? 4, tests.length) }, async () => {
    while (queue.length) {
        const r = await run(queue.shift());
        results.push(r);
        process.stdout.write(`${r.skipped ? "SKIP" : r.ok ? "PASS" : "FAIL"}  ${r.file.padEnd(28)} ${r.secs.toFixed(1).padStart(6)} s  ${r.last}\n`);
        if (verbose) process.stdout.write(r.out.replace(/^/gm, "    ") + "\n");
    }
});
await Promise.all(workers);
folder.remove();

const failed = results.filter(r => !r.ok), skipped = results.filter(r => r.skipped);
if (failed.length && !verbose) for (const r of failed) process.stdout.write(`\n---- ${r.file} ----\n${r.out}`);
process.stdout.write(`\n${results.length - failed.length - skipped.length}/${results.length} test files passed`
    + (skipped.length ? `, ${skipped.length} skipped: ${skipped.map(r => `${r.file} (${/^SKIP (.*)/m.exec(r.out)?.[1] ?? "nothing to check"})`).join(", ")}` : "") + "\n");
process.exit(failed.length ? 1 : 0);
