// Node test: @api/Commands' option parsing. Subcommands ("/tags delete greet") come as Discord
// sends them, and commands without subcommands parse as before. Run: node runtime/test/commands_test.mjs
// (needs npm install in runtime/tools).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { build } = createRequire(path.join(R, "tools", "package.json"))("esbuild");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-commands-"));
const entry = path.join(tmp, "entry.js");
fs.writeFileSync(entry, `export { parseArgs } from "@api/Commands";\n`);
const alias = { cinder: path.join(R, "js/cinder") };
for (const d of fs.readdirSync(path.join(R, "js"))) if (d.startsWith("@")) alias[d] = path.join(R, "js", d);
const bundle = path.join(tmp, "bundle.mjs");
await build({ entryPoints: [entry], bundle: true, format: "esm", outfile: bundle, alias, resolveExtensions: [".ts", ".js"], logLevel: "error" });

globalThis.__native = new Proxy({ now: () => 1000, pluginEnabled: () => true, log: () => { } }, { get: (t, k) => k in t ? t[k] : () => undefined });
new Function(fs.readFileSync(path.join(R, "js/cinder.js"), "utf8"))();
const { parseArgs } = await import(pathToFileURL(bundle).href);

let n = 0, bad = 0;
const check = (name, got, want) => {
    n++;
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) bad++;
    process.stdout.write((ok ? "PASS " : "FAIL ") + name + (ok ? "" : `\n    want ${JSON.stringify(want)}\n    got  ${JSON.stringify(got)}`) + "\n");
};

const T = { SUB: 1, STRING: 3, BOOLEAN: 5 };
const cmd = { name: "x", options: [{ name: "a", type: T.SUB }, { name: "b", type: T.SUB, options: [{ name: "n", type: T.STRING, required: true }] }] };
check("subcommand without options", parseArgs(cmd, "a"), [{ name: "a", type: T.SUB, options: [], focused: undefined }]);
check("subcommand with a lone string option takes the rest", parseArgs(cmd, "b  two words"), [{ name: "b", type: T.SUB, options: [{ name: "n", type: T.STRING, value: "two words", focused: undefined }], focused: undefined }]);
const err = text => { try { parseArgs(cmd, text); return "no error"; } catch (e) { return String(e); } };
check("unknown subcommand", err("c"), 'unknown subcommand "c", use one of: a, b');
check("no subcommand", err(""), "use one of: a, b");
check("subcommand's required option", err("b"), "n is required");
check("commands without subcommands parse as before", parseArgs({ options: [{ name: "m", type: T.STRING }] }, " hi there "), [{ name: "m", type: T.STRING, value: "hi there", focused: undefined }]);

const plain = { options: [{ name: "user", type: 6, required: true }, { name: "count", type: 4 }, { name: "loud", type: T.BOOLEAN }] };
check("commands without subcommands: name:value options as before", parseArgs(plain, 'loud:yes user:<@123456789012345678> count:3'),
    [{ name: "user", type: 6, value: "123456789012345678", focused: undefined }, { name: "count", type: 4, value: 3, focused: undefined }, { name: "loud", type: T.BOOLEAN, value: true, focused: undefined }]);

process.stdout.write(`\n${n - bad}/${n} passed\n`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
