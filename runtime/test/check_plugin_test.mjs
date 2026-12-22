// Exercise the public CLI from outside the checkout, including its exit codes and JSON output.
import { spawnSync } from "node:child_process";
import { copyFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, done, ok, R, tempDir } from "./harness.mjs";

const cwd = tempDir();
const cli = join(R, "tools/check-plugin.mjs");
const example = join(R, "../docs/portable-plugin/index.ts");

function run(...args) {
    const child = spawnSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8", timeout: 30000 });
    if (child.error) throw child.error;
    return child;
}

function report(file, exit = 0) {
    const { status, stdout, stderr } = run("--json", file);
    check(file + " exit", status, exit);
    if (!stdout) throw new Error(file + " produced no report\n" + stderr);
    const result = JSON.parse(stdout);
    check(file + " ok", result.ok, exit === 0);
    ok(file + " diagnostics", result.diagnostics.every(d => d.code && d.message), stdout);
    if (!exit) check(file + " no errors", result.diagnostics, []);
    return result;
}

function fixture(name, fields, imports = "") {
    const file = name + ".ts";
    writeFileSync(join(cwd, file), `
        import definePlugin from "@utils/types";
        ${imports}
        export default definePlugin({ name: "${name}", description: "Test", authors: [], ${fields} });
    `);
    return file;
}

const statuses = result => Object.fromEntries(result.profiles.map(p => [p.id, p.status]));
const all = { windows: "starts", linux: "starts", macos: "starts", "ios-react-native": "starts", "ios-phoenix": "starts", android: "skipped" };
check("missing path", run().status, 2);
const copy = "Draft Prefix with spaces.ts";
copyFileSync(example, join(cwd, copy));
const human = run(copy);
check("plain output exit", human.status, 0);
ok("plain output identifies the simulation and skipped host", /simulated/i.test(human.stdout) && /Android.*No result yet/.test(human.stdout));
for (const path of [example, copy]) {
    const result = report(path);
    check(path + " DraftPrefix", statuses(result), { ...all, "ios-phoenix": "limited" });
    ok("each row is labeled", result.profiles.every(p => p.label));
    ok("Phoenix explains the optional menu", /menu/i.test(result.profiles.find(p => p.id === "ios-phoenix")?.reason));
    check("Android has no verdict", result.profiles.find(p => p.id === "android")?.reason, "No result yet");
}

for (const [name, specifier] of [["VencordImport", "@api/Styles"], ["NodeImport", "node:fs"]]) {
    const result = report(fixture(name, "start() {}", `import "${specifier}";`), 1);
    ok(name + " identifies the missing module", result.diagnostics.some(d => d.code === "import" && d.message.includes(specifier)), JSON.stringify(result));
}

const pending = report(fixture("Pending", "async onBeforeMessageSend() { await new Promise(() => {}); }"), 1);
check("unsettled send is diagnosed once", pending.diagnostics.map(d => d.code), ["unanswered"]);
check("unsettled sends fail on every simulated host", pending.profiles.map(p => p.status),
    ["error", "error", "error", "error", "error", "skipped"]);

const fails = report(fixture("Fails", 'start() { if (hostPlatform() === "linux") throw new Error("start failed"); }',
    'import { hostPlatform } from "cinder/host";'), 1);
check("failure identifies the start hook", fails.diagnostics.map(d => d.code), ["start"]);
check("a start error is isolated to one host", statuses(fails), { ...all, linux: "error" });

const keys = report(fixture("Shortcuts", 'requires: ["keys"], start() {}'));
check("unsupported hosts stay off", statuses(keys), { ...all, "ios-react-native": "off", "ios-phoenix": "off" });

const patch = report(fixture("SourcePatch", 'patches: [{ find: "menu", replacement: { match: /abc/, replace: "def" } }]'), 1);
check("source patches affect the exit code", patch.diagnostics.map(d => d.code), ["webpack-patch"]);

const syntax = report(fixture("Truncated", "start("), 1);
check("syntax failure, no partial simulation", [syntax.diagnostics[0].code, syntax.profiles], ["compile", []]);
const skipped = report(fixture("NeverAvailable", 'requires: ["keys"], start() { throw Error("not supported here"); }'), 1);
check("off hosts cannot mask a startup failure", skipped.profiles.map(p => p.status),
    ["error", "error", "error", "off", "off", "skipped"]);

const isolated = report(fixture("Isolated", `
    start() {
        for (const key of ["process", "require", "Buffer", "module", "__dirname", "__filename"])
            if (typeof globalThis[key] !== "undefined") throw new Error("unexpected Node global " + key);
    }
`));
check("Node globals unavailable", statuses(isolated), all);
done();
