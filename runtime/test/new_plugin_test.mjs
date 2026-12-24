// Node test: tools/new-plugin.mjs, the plugin it makes and what it refuses. It writes next to itself, so a copy of it runs in
// a folder of its own. Run: node runtime/test/new_plugin_test.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { check, done } from "./harness.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-new-plugin-"));
try {
    for (const d of ["tools", "plugins", "test"]) fs.mkdirSync(path.join(dir, d));
    const tool = path.join(dir, "tools", "new-plugin.mjs");
    fs.copyFileSync(fileURLToPath(new URL("../tools/new-plugin.mjs", import.meta.url)), tool);
    const run = (...args) => spawnSync(process.execPath, [tool, ...args], { cwd: dir, encoding: "utf8" });
    const source = folder => fs.readFileSync(path.join(dir, "plugins", folder, "index.ts"), "utf8").replaceAll("\r\n", "\n");
    const authors = folder => /^ {4}authors: (.*),$/m.exec(source(folder))?.[1];

    check("a name alone", [run("PlainOne", "--author", "Alice").status, authors("plainOne"), source("plainOne").includes("import { Devs }")], [0, "[Devs.Alice]", true]);
    check("with an id: Vencord's form, whole, and no import that nothing uses",
        [run("WithId", "--author", "Alice", "--author-id", "100000000000000001").status, authors("withId"), source("withId").includes("Devs")], [0, '[{ name: "Alice", id: 100000000000000001n }]', false]);
    check("the order doesn't matter", [run("--author-id", "100000000000000001", "Other", "--author", "Alice").status, authors("other")], [0, '[{ name: "Alice", id: 100000000000000001n }]']);
    for (const bad of ["1234", "0", "alice", "100000000000000001n", "18446744073709551616", "1000000000000000000001", "1, x: 100000000000000001", ""]) {
        const r = run("Refused", "--author", "Alice", "--author-id", bad);
        check(`${JSON.stringify(bad)} is refused, and why`, [r.status, /17 to 20 digits/.test(r.stderr)], [1, true]);
    }
    check("... as is none after --author-id", run("Refused", "--author-id").status, 1);
    check("... and nothing is made", fs.readdirSync(path.join(dir, "plugins")).sort(), ["other", "plainOne", "withId"]);
} finally {
    fs.rmSync(dir, { recursive: true, force: true });
}
done();
