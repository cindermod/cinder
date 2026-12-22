// keep_in_folder.mjs and test_folder.mjs: a test can change files in its own folder only. The place
// "outside" is a name next to that folder, so nothing is hurt if the guard ever fails.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { check, done, ok, R, tempDir } from "./harness.mjs";

const dir = tempDir();
const root = path.dirname(os.tmpdir());
for (const name of ["HOME", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "TEMP", "TMP", "TMPDIR"])
    ok(`${name} is in the tests' folder`, process.env[name].startsWith(root + path.sep), process.env[name]);
ok("so is the home folder", os.homedir().startsWith(root + path.sep), os.homedir());

// Each change is made by a test of its own, which catches the error as the code under test may.
const outside = path.join(path.dirname(root), `outside-${path.basename(root)}`);
const keep = JSON.stringify(new URL("./keep_in_folder.mjs", import.meta.url).href);
const run = (name, code) => {
    const file = path.join(dir, `${name}.mjs`);
    fs.writeFileSync(file, `import ${keep};\nimport fs from "node:fs";\nconst inside = ${JSON.stringify(path.join(dir, "inside"))}, outside = ${JSON.stringify(outside)};\n`
        + `try { ${code} } catch {}\nconsole.log("went on");\nprocess.exit(0);\n`);
    fs.writeFileSync(path.join(dir, "inside"), "x");
    return spawnSync(process.execPath, [...process.execArgv, file], { cwd: R, encoding: "utf8" });
};
const CHANGES = {
    write: "fs.writeFileSync(outside, 'x')", append: "fs.appendFileSync(outside, 'x')", mkdir: "fs.mkdirSync(outside)",
    rename: "fs.renameSync(inside, outside)", copy: "fs.copyFileSync(inside, outside)", remove: "fs.rmSync(outside, { recursive: true, force: true })",
    promise: "await fs.promises.writeFile(outside, 'x')",
};
for (const [name, code] of Object.entries(CHANGES)) {
    const r = run(name, code);
    ok(`${name} outside: refused, and the test fails though it went on`, r.status === 1 && r.stdout.includes("went on") && r.stdout.includes("outside its own folder"),
        `exit ${r.status}\n${r.stdout}${r.stderr}`);
}
check("nothing outside was made", fs.existsSync(outside), false);
const fine = run("fine", "fs.writeFileSync(inside, 'y'); fs.rmSync(inside); fs.readFileSync(process.execPath)");
check("the same inside, and reading anywhere: fine", [fine.status, fine.stdout.trim()], [0, "went on"]);
// What a Node program prints that a test starts: nothing about the lock, but every other warning and every error.
const says = code => spawnSync(process.execPath, ["-e", code], { encoding: "utf8" });
check("a program that a test starts prints nothing about the lock", [says("console.log(1)")].map(r => [r.status, r.stdout.trim(), r.stderr]), [[0, "1", ""]]);
check("its own warnings and errors stay", [says("process.emitWarning('kept')").stderr.includes("Warning: kept"), says("throw new Error('kept')").stderr.includes("Error: kept")], [true, true]);
// The lock is for tests. A tool that loads it, through whatever it imports, would be locked in as well.
const tools = path.join(R, "tools"), seen = new Map();
const follow = (file, from) => {
    if (seen.has(file) || !fs.existsSync(file)) return;
    seen.set(file, from);
    for (const m of fs.readFileSync(file, "utf8").matchAll(/(?:from|import)\s*\(?\s*"(\.[^"]+)"/g)) follow(path.resolve(path.dirname(file), m[1]), file);
};
const sources = fs.readdirSync(tools, { recursive: true }).filter(f => /\.[cm]?js$/.test(f) && !f.includes("node_modules"));
for (const f of sources) follow(path.join(tools, f), "");
ok("the tools were found", sources.length > 4, sources.join(" "));
check("no tool loads the lock", [...seen].filter(([f]) => /(?:keep_in_folder|harness)\.mjs$/.test(f)).map(([f, from]) => `${path.basename(from)} -> ${path.basename(f)}`), []);

// And every test does, by itself or through the harness.
const own = path.join(R, "test");
check("every test loads the lock", fs.readdirSync(own).filter(f => f.endsWith("_test.mjs")
    && !/from "\.\/harness\.mjs"|^import "\.\/keep_in_folder\.mjs"/m.test(fs.readFileSync(path.join(own, f), "utf8"))), []);

done();
