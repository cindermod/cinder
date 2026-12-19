// Node test: plugin keybinds. A plugin's `keybinds` are registered with core (__native.keyWant) while
// it runs and dropped when it stops; core's keyDown reaches onKeyDown only for an exact combo match,
// with a KeyboardEvent-like object, and returns the reply/edit commands the handlers started.
// Run: node runtime/test/keybinds_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { fakeNative } from "./harness.mjs";
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { build } = createRequire(path.join(R, "tools", "package.json"))("esbuild");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-keybinds-"));
const src = path.join(tmp, "plugin.ts");
fs.writeFileSync(src, `import definePlugin from "@utils/types";
import { FluxDispatcher } from "@webpack/common";
export const seen: any[] = [];
export default definePlugin({
    name: "KeyTest", description: "test", authors: [], enabledByDefault: true,
    keybinds: [{ key: "ArrowUp", ctrl: true }, { key: "k", ctrl: true, shift: true }, { key: "F5" }, { key: "Nope" }],
    onKeyDown(e) {
        seen.push(e);
        // F5 starts a reply, as QuickReply does.
        if (e.key === "F5") FluxDispatcher.dispatch({ type: "CREATE_PENDING_REPLY", message: { id: "55" }, shouldMention: false });
    },
});`);
const alias = { cinder: path.join(R, "js/cinder") };
for (const d of fs.readdirSync(path.join(R, "js"))) if (d.startsWith("@")) alias[d] = path.join(R, "js", d);
const bundle = path.join(tmp, "bundle.mjs");
await build({ entryPoints: [src], bundle: true, format: "esm", outfile: bundle, alias, resolveExtensions: [".tsx", ".ts", ".js"], logLevel: "error" });

let enabled = true;
const wants = new Map(), logs = [];
globalThis.__native = fakeNative({
    now: () => 1000, pluginEnabled: () => enabled, log: (lvl, msg) => logs.push(String(msg)),
    keyWant: (vk, mods, on) => { const k = `${vk}:${mods}`; wants.set(k, (wants.get(k) ?? 0) + (on ? 1 : -1)); },
}, { allowErrors: /unknown key "Nope"/ });   // the bad key the test declares
const origErr = console.error; const errs = [];
console.error = (...a) => errs.push(a.join(" "));
new Function(fs.readFileSync(path.join(R, "js/cinder.js"), "utf8"))();
const C = globalThis.__cinder;
const { seen } = await import(pathToFileURL(bundle).href);
C.sync();
console.error = origErr;

let n = 0, bad = 0;
const check = (name, got, want) => {
    n++;
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) bad++;
    process.stdout.write((ok ? "PASS " : "FAIL ") + name + (ok ? "" : `\n    want ${JSON.stringify(want)}\n    got  ${JSON.stringify(got)}`) + "\n");
};
const live = () => [...wants].filter(([, c]) => c > 0).map(([k]) => k).sort();
const pick = e => e && { key: e.key, code: e.code, keyCode: e.keyCode, ctrl: e.ctrlKey, shift: e.shiftKey, alt: e.altKey, repeat: e.repeat };

check("start registers the known combos (Ctrl+Up, Ctrl+Shift+K, F5)", live(), ["116:0", "38:1", "75:3"]);
check("an unknown key is reported", [...errs, ...logs].some(l => /unknown key "Nope"/.test(l)), true);

const upOut = C.keyDown("38", "1", "0");
check("Ctrl+Up reaches onKeyDown", pick(seen.at(-1)), { key: "ArrowUp", code: "ArrowUp", keyCode: 38, ctrl: true, shift: false, alt: false, repeat: false });
C.keyDown("75", "3", "1");
check("Ctrl+Shift+K: upper-case key, KeyK, repeat", pick(seen.at(-1)), { key: "K", code: "KeyK", keyCode: 75, ctrl: true, shift: true, alt: false, repeat: true });
const f5Out = C.keyDown("116", "0", "0");
check("F5 named F5", pick(seen.at(-1)), { key: "F5", code: "F5", keyCode: 116, ctrl: false, shift: false, alt: false, repeat: false });
check("a reply started in onKeyDown is returned for Phoenix to run, as from a message click", JSON.parse(f5Out || "null"), { cmds: [{ cmd: "reply", id: "55", mention: false }] });
check("a key that starts nothing returns \"\"", upOut, "");
check("after the key, reply/edit are refused again (only inside a click or key)", C.queueUiCommand({ cmd: "edit", id: "1" }), false);
const before = seen.length;
C.keyDown("38", "3", "0");
C.keyDown("75", "1", "0");
C.keyDown("38", "0", "0");
check("no exact match (Ctrl+Shift+Up, Ctrl+K, bare Up): onKeyDown not called", seen.length, before);
check("preventDefault exists and does not throw", (() => { seen.at(-1).preventDefault(); seen.at(-1).stopPropagation(); return true; })(), true);

enabled = false;
C.sync();
check("stop unregisters every combo", live(), []);
C.keyDown("38", "1", "0");
check("a stopped plugin gets no keys", [seen.length, C.keyDown("116", "0", "0")], [before, ""]);
enabled = true; console.error = () => { };
C.sync();
check("restart registers them again, once", [...wants.values()].filter(c => c > 0).length === 3 && [...wants.values()].every(c => c <= 1), true);

fs.rmSync(tmp, { recursive: true, force: true });
process.stdout.write(`${n - bad}/${n} passed\n`);
process.exit(bad ? 1 : 0);
