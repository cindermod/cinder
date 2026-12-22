// First import of harness.mjs and of every test that does without it. run_all.mjs starts tests with
// Node's permission model on (test_folder.mjs); a test started by itself starts itself again that way.
import { spawnSync } from "node:child_process";
import { subscribe } from "node:diagnostics_channel";
import { makeFolder } from "./test_folder.mjs";

if (!process.permission) {
    const folder = makeFolder();
    const r = spawnSync(process.execPath, [...folder.flags, ...process.execArgv, ...process.argv.slice(1)], { stdio: "inherit", env: folder.env });
    folder.remove();
    if (r.error) throw r.error;
    process.exit(r.status ?? 1);
}

// The code under test may catch the refusal and go on: the test fails for it all the same.
// (Older Nodes have no such channel. The write is refused there too, only not counted.)
const refused = [];
subscribe("node:permission-model:fs", m => refused.push(`${m.permission} ${m.resource}`));
process.on("exit", () => {
    if (!refused.length) return;
    process.stdout.write(`FAIL this test reached outside its own folder:\n  ${refused.join("\n  ")}\n`);
    process.exitCode = 1;
});
