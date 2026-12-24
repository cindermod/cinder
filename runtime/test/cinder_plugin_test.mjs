// Node test: tools/cinder-plugin.mjs, the commands for whoever writes a plugin outside this checkout: a new plugin
// passes every check as it is made, `build` makes one file of it, and `dev` writes it into the user plugins folder at
// each save and shows what plugin-dev.log says about it. The log here has the lines of a real one (core/js.cpp dev_log;
// plugin_dev_test.sh tests that side). CINDER_PLUGIN_CLI: another copy of the tool to test (cinder_plugin_npm_test.sh).
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { dataFolder, devLog } from "../tools/cinder-plugin.mjs";
import { check, done, ok, R, tempDir } from "./harness.mjs";

const cwd = tempDir(), data = join(cwd, "data");
mkdirSync(data, { mode: 0o700 });
const env = { ...process.env, CINDER_DATA_DIR: data };
const cli = process.env.CINDER_PLUGIN_CLI || join(R, "tools", "cinder-plugin.mjs");
const run = (...args) => {
    const r = spawnSync(process.execPath, [cli, ...args], { cwd, env, encoding: "utf8" });
    return { status: r.status, out: r.stdout + r.stderr };
};
const at = (...p) => join(cwd, ...p);
const read = (...p) => readFileSync(at(...p), "utf8");

// ---- new, check, build
let r = run("new", "HelloThere", "--author", 'O"Neil');
check("new", [r.status, readdirSync(at("helloThere")).sort()], [0, [".cinder", ".gitignore", "index.tsx", "tsconfig.json"]]);
ok("new: says what comes next", r.out.includes("dev helloThere"), r.out);
ok("new: no path of this computer outside .cinder, which git leaves out", !read("helloThere", "tsconfig.json").includes(R) && read("helloThere", ".cinder", ".gitignore") === "*\n");
check("new: never over something", run("new", "HelloThere").status, 2);
check("new: a name in another style", run("new", "hello-there").status, 2);
r = run("check", "helloThere", "--json");
let result = JSON.parse(r.out);
check("a new plugin passes every check without a hint", [r.status, result.ok, result.types, result.diagnostics], [0, true, [], []]);
r = run("build", "helloThere");
const built = read("helloThere", "dist", "helloThere.js");
check("build", r.status, 0);
ok("build: one module, Cinder's modules left to Cinder", /from "@webpack\/common"/.test(built) && /export \{/.test(built) && !/: string|<div/.test(built));

mkdirSync(at("helloThere", "parts"));
writeFileSync(at("helloThere", "parts", "shout.tsx"), "export function shout(what: string) {\n    return <b>{what.toUpperCase()}</b>;\n}\n");
const source = read("helloThere", "index.tsx");
const withPart = source.replace("start() {", "start() {\n        shout(1);");
writeFileSync(at("helloThere", "index.tsx"), 'import { shout } from "./parts/shout";\n' + withPart);
r = run("check", "helloThere");
check("check: a type error fails it", r.status, 1);
ok("check: with its place", /index\.tsx\(\d+,\d+\): error TS2345/.test(r.out) && r.out.includes("1 type error"), r.out);
ok("check --no-types: still the simulated hosts", /what\.toUpperCase is not a function \(parts\/shout\.tsx:2\)/.test(run("check", "helloThere", "--no-types").out));
r = run("build", "helloThere", "--out", "one.js");
ok("build: several files in one, without a look at the types", r.status === 0 && read("one.js").includes("toUpperCase") && read("one.js").includes('__cinder.h("b"'), r.out);
writeFileSync(at("helloThere", "index.tsx"), 'import { shout } from "./parts/shuot";\nimport { slep } from "@utils/misc";\nslep(shout);\n' + source);
r = run("build", "helloThere", "--out", "two.js");
ok("build: everything that is missing", r.status === 1 && r.out.includes("./parts/shuot") && r.out.includes("Did you mean sleep?") && !existsSync(at("two.js")), r.out);

// The example in docs/writing-plugins.md, as somebody would paste it.
run("new", "CopyMessageThing");
const example = /```tsx\n([^]*?)```/.exec(readFileSync(join(R, "..", "docs", "writing-plugins.md"), "utf8"))[1];
writeFileSync(at("copyMessageThing", "index.tsx"), example);
result = JSON.parse(run("check", "copyMessageThing", "--json").out);
check("the example in the docs passes every check", [example.includes("CopyMessageThing"), result.ok, result.types, result.diagnostics], [true, true, [], []]);

// ... and its test, beside the plugin, as the docs say.
const exampleTest = /```js\n([^]*?)```/.exec(readFileSync(join(R, "..", "docs", "writing-plugins.md"), "utf8"))[1];
writeFileSync(at("copyMessageThing", "test.mjs"), exampleTest.replace("/path/to/cinder/runtime/test/harness.mjs", pathToFileURL(join(R, "test", "harness.mjs")).href));
const own = spawnSync(process.execPath, [at("copyMessageThing", "test.mjs")], { cwd, encoding: "utf8" });
ok("the test in the docs passes in the plugin's own folder", own.status === 0 && own.stdout.includes("6/6 passed"), own.stdout + own.stderr);

// A folder brought from elsewhere: its own tsconfig.json knows nothing of Cinder, and is left as it is.
mkdirSync(at("port"));
writeFileSync(at("port", "index.ts"), 'import definePlugin from "@utils/types";\nexport default definePlugin({ name: "Port", description: "", authors: [] });\n');
r = run("check", "port");
check("check: a folder without a tsconfig.json, and nothing written there", [r.status, readdirSync(at("port"))], [0, ["index.ts"]]);
writeFileSync(at("port", "tsconfig.json"), "{}");
check("check: one that knows nothing of Cinder", [run("check", "port").status, read("port", "tsconfig.json")], [0, "{}"]);
// What Vencord's build makes besides the plugin's files.
mkdirSync(at("copied"));
writeFileSync(at("copied", "index.ts"), 'import "./style.css";\nimport hash from "~git-hash";\nimport help from "file://help.txt";\nimport definePlugin from "@utils/types";\n' +
    'export default definePlugin({ name: "Copied", description: "", authors: [], start() { console.log(hash, help, IS_WEB, IS_DISCORD_DESKTOP); } });\n');
writeFileSync(at("copied", "help.txt"), "Some help");
r = run("check", "copied");
ok("check: a copied plugin's style sheet is a hint", r.status === 0 && r.out.includes('[css] index.ts:1: "./style.css" is left out') && r.out.includes("Types: no errors"), r.out);
r = run("build", "copied", "--out", "copied.js");
ok("build: it says so, and the rest is in the file", r.status === 0 && r.out.includes('"./style.css" is left out') && read("copied.js").includes("Some help") && read("copied.js").includes("false, true)") && !/IS_WEB|from "~/.test(read("copied.js")) && !read("copied.js").includes(cwd), r.out);
// What of a plugin from Vencord loads and then isn't there, and what tsc says worse than the check.
mkdirSync(at("ported"));
const ported = (names, body) => writeFileSync(at("ported", "index.ts"), `import type { VoiceState } from "@vencord/discord-types";
import definePlugin, { type PluginNative } from "@utils/types";
import { ${names} } from "@webpack/common";
const Native = VencordNative.pluginHelpers.Ported as PluginNative<typeof import("./native")>;
export default definePlugin({ name: "Ported", description: "", authors: [], privacy: [], security: [],
    flux: { VOICE_STATE_UPDATES({ voiceStates }: { voiceStates: VoiceState[]; }) { for (const s of voiceStates) void Native.write(s.userId); } },
    start() { ${body} } });
`);
writeFileSync(at("ported", "native.ts"), 'import type { IpcMainInvokeEvent } from "electron";\nimport { writeFile } from "fs/promises";\nexport const write = (_: IpcMainInvokeEvent, text: string) => writeFile("a", text);\n');
ported("moment", "console.log(moment);");
result = JSON.parse(run("check", "ported", "--json").out);
check("check: native.ts and moment are hints", [result.ok, result.types, result.diagnostics.map(d => d.code).sort()], [true, [], ["native", "undefined-export"]]);
ported("Alerts, ChannelStore", "const n: number = ''; console.log(Alerts, ChannelStore, n);");
r = run("check", "ported");
ok("check: what [import] says better isn't said twice", r.status === 1 && r.out.includes("1 type error:") && r.out.includes("TS2322") && !/TS2305|TS2307/.test(r.out) && r.out.includes('has no Alerts. Ask with confirmAction from @utils/discord.'), r.out);
ported("Alerts", "console.log(Alerts);");
ok("check: ... nor called no error", run("check", "ported").out.startsWith("Types: only the imports below."));
check("wrong commands", [run("chekc").status, run("build", "nowhere").status, run("dev", "port", "--nonsense").status, run("--help").status], [2, 2, 2, 0]);
check("dev: no data folder, none is made", [run("dev", "port", "--data", at("nothing")).status, existsSync(at("nothing"))], [2, false]);

// ---- the data folder
check("the data folder on each system", [
    dataFolder({}, "linux", "/me"), dataFolder({ XDG_DATA_HOME: "/x" }, "linux", "/me"), dataFolder({ CINDER_DATA_DIR: "/d" }, "win32", "/me"),
    dataFolder({ LOCALAPPDATA: "/l" }, "win32", "/me"), dataFolder({}, "darwin", "/me"),
].map(p => p.replaceAll("\\", "/")), ["/me/.local/share/cinder", "/x/cinder", "/d", "/l/Cinder", "/me/Library/Application Support/Cinder"]);

// ---- dev
const target = join(data, "userplugins", "helloThere", "index.js"), log = join(data, "plugin-dev.log");
mkdirSync(join(data, "userplugins", "helloThere"), { recursive: true });
writeFileSync(target, "// somebody's own");
check("dev: a file it didn't make stays", [run("dev", "helloThere").status, readFileSync(target, "utf8")], [2, "// somebody's own"]);

writeFileSync(at("helloThere", "index.tsx"), source);
const dev = spawn(process.execPath, [cli, "dev", "helloThere", "--force"], { cwd, env });
let out = "";
dev.stdout.on("data", d => { out += d; });
dev.stderr.on("data", d => { out += d; });
const ended = new Promise(end => dev.on("close", end));
let from = 0;
async function shows(what, text) {
    const until = Date.now() + 20000;
    while (Date.now() < until && !(text instanceof RegExp ? text.test(out.slice(from)) : out.slice(from).includes(text))) await new Promise(s => setTimeout(s, 25));
    const since = out.slice(from);
    ok("dev: " + what, text instanceof RegExp ? text.test(since) : since.includes(text), "\n" + since);
    from = out.length;
}
// The editor saves in one step here, as many do.
const save = (file, text) => { writeFileSync(at("saving"), text); renameSync(at("saving"), at("helloThere", file)); };
await shows("builds at the start, and says how to start Discord", /CINDER_PLUGIN_DEV=1[^]*Built\./);
ok("dev: in the user plugins folder, and nothing left beside it", readFileSync(target, "utf8").includes("Hello from HelloThere!") && readdirSync(join(data, "userplugins", "helloThere")).length === 1);
if (process.platform !== "win32") ok("dev: for the user only", statSync(target).mode % 0o100 === 0);

save("index.tsx", 'import { shout } from "./parts/shout";\n' + withPart);
await shows("builds again at a save", "Built.");
await shows("type errors, and it runs all the same", /1 type error \(it runs all the same\):\n  index\.tsx\(\d+,\d+\): error TS2345/);
ok("dev: the new version is there", readFileSync(target, "utf8").includes("toUpperCase"));
const line = readFileSync(target, "utf8").split("\n").findIndex(l => l.includes("toUpperCase")) + 1;
writeFileSync(log, `plugin-dev.log: for whoever writes a plugin. DON'T SHARE IT: errors are in it with their full text.
load user plugin 1 of 3 is another.js
info plugin Another started
error [Another] secret of another
load user plugin 2 of 3 is helloThere/index.js
info plugin HelloThere started
error HelloThere start: TypeError: not a function
      at shout (user plugin 2 of 3:${line}:20)
      at next (native)
      at fulfilled (user plugin 2 of 3:1:29)
      at runAs (js/cinder.js:414:37)
log [HelloThere] said \x1b[31mthis
`);
await shows("what Discord says, in the plugin's own lines", /It started in Discord\.[^]*error: HelloThere start: TypeError: not a function\n      at shout \(parts\/shout\.tsx:2\)\n[^]*\[HelloThere\] said  \[31mthis\n/);
ok("dev: nothing of other plugins, nor of Cinder's stack or its build's helpers", !/secret|Another|runAs|fulfilled|\(native\)/.test(out), out);
save("parts/shout.tsx", "export const shout = (what: any) => what +;");
await shows("a mistake: said, and Discord keeps the last version", /Not built, so Discord keeps the last version:\n  parts\/shout\.tsx:1: Unexpected ";"/);
ok("dev: it does", readFileSync(target, "utf8").includes("toUpperCase"));
save("parts/shout.tsx", "export const shout = (what: any) => what;");
await shows("and goes on after it", "Built.");
appendFileSync(log, "reloaded HelloThere (its settings changed: restart Discord to see them on its page)\n");
await shows("the reload", "Discord runs the new version. Its settings changed: restart Discord");
dev.kill("SIGINT");
await ended;
if (process.platform !== "win32") await shows("how to take it out", `delete ${join(data, "userplugins", "helloThere")}`);
ok("dev: the plugin stays", existsSync(target));

// ---- the log, across starts of Discord
const told = [];
const poll = devLog({ file: at("dev.log"), key: "mine/index.js", name: "Mine", placeOf: () => undefined, tell: t => told.push(t) });
writeFileSync(at("dev.log"), "load user plugin 1 of 1 is mine/index.js\nerror [Mine] before\n");
poll();
check("what was there before is not told", told.splice(0), []);
appendFileSync(at("dev.log"), "error user plugin 1 of 1:3:1 went wrong\nlog [Mine] hal");
poll();
check("a line is told when it is whole", told.splice(0), ["error: mine/index.js:3:1 went wrong"]);
appendFileSync(at("dev.log"), "f\nerror user plugin 1 of 10: another\n");
poll();
check("... and only this plugin's", told.splice(0), ["[Mine] half"]);
writeFileSync(at("dev.log"), "load user plugin 2 of 2 is mine/index.js\nfailed user plugin 2 of 2\n");
poll();
check("Discord started again: another number", told.splice(0), ["Discord could not load it."]);

done();
