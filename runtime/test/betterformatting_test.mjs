// Node test: BetterFormatting's toolbar stand-in (the chat bar's "Format" menu) through the real
// cinder.js and stores. A format wraps the whole message (spaces kept outside), the same format
// takes it off again, and the box is only written while it still holds what the menu read.
// Run: node runtime/test/betterformatting_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { build } = createRequire(path.join(R, "tools", "package.json"))("esbuild");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-betterformatting-"));
const entry = path.join(tmp, "entry.js");
fs.writeFileSync(entry, `export * from ${JSON.stringify(path.join(R, "plugins/betterFormatting/index.tsx"))};\n` +
    `export { default as Plugin } from ${JSON.stringify(path.join(R, "plugins/betterFormatting/index.tsx"))};\n`);
const alias = { cinder: path.join(R, "js/cinder") };
for (const d of fs.readdirSync(path.join(R, "js"))) if (d.startsWith("@")) alias[d] = path.join(R, "js", d);
const bundle = path.join(tmp, "bundle.mjs");
await build({
    entryPoints: [entry], bundle: true, format: "esm", outfile: bundle, jsx: "transform", jsxFactory: "__cinder.h",
    jsxFragment: "__cinder.Fragment", alias, resolveExtensions: [".tsx", ".ts", ".js"], logLevel: "error",
});

const stored = new Map();
let draft = "", canWrite = true;
const replaced = [], copied = [], toasts = [], opened = [];
globalThis.__native = new Proxy({
    now: () => 1000, pluginEnabled: () => true, log: () => { },
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    draftText: () => draft,
    replaceDraftText: (expected, text) => { if (!canWrite) return false; replaced.push([expected, text]); if (draft === expected) draft = text; return true; },
    copy: t => { copied.push(t); return true; },
    toast: t => { toasts.push(t); return true; },
    contextMenuOpen: id => { opened.push(id); return true; },
}, { get: (t, k) => k in t ? t[k] : () => undefined });
new Function(fs.readFileSync(path.join(R, "js/cinder.js"), "utf8"))();
const C = globalThis.__cinder;
const M = await import(pathToFileURL(bundle).href);
C.sync();

let n = 0, bad = 0;
const check = (name, got, want) => {
    n++;
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) bad++;
    process.stdout.write((ok ? "PASS " : "FAIL ") + name + (ok ? "" : `\n    want ${JSON.stringify(want)}\n    got  ${JSON.stringify(got)}`) + "\n");
};

const { toggleWrap, activeFormats, applyFormat, FormatMenu, format } = M;
check("wrap", toggleWrap("hello", "^^"), "^^hello^^");
check("unwrap", toggleWrap("^^hello^^", "^^"), "hello");
check("spaces and line breaks stay outside", toggleWrap("  hi there \n", "%%"), "  %%hi there%% \n");
check("unwrap keeps them too", toggleWrap(" %%hi%% ", "%%"), " hi ");
check("empty stays empty", toggleWrap("   ", "^^"), "   ");
check("a bare wrapper is wrapped, not unwrapped", toggleWrap("^^", "^^"), "^^^^^^");
check("another format's wrapper is wrapped around", toggleWrap("##a##", "^^"), "^^##a##^^");
check("wrapped text formats on send as before", format(toggleWrap("hi", "^^")), "ʰᶦ");

check("default active formats", activeFormats().map(f => f.wrapper), ["^^", "%%", "##", "&&", "=="]);
check("custom wrapper and an extra format", activeFormats({ ...Object.fromEntries(activeFormats().map(f => [f.id + "Format", true])),
    superscriptWrapper: "^^", smallcapsWrapper: "%%", fullwidthWrapper: "##", upsidedownWrapper: "&&", variedWrapper: "~~",
    leetFormat: true, leetWrapper: "++" }).map(f => f.wrapper), ["^^", "%%", "##", "&&", "~~", "++"]);

const items = () => JSON.parse(C.navMenu(opened.at(-1)));
draft = "";
C.openContextMenu(undefined, () => FormatMenu());
let it = items();
check("menu: one item per active format", it.map(i => i.label), ["Superscript   ^^text^^", "Smallcaps   %%text%%", "Full Width   ##text##", "Upsidedown   &&text&&", "Varied Caps   ==text=="]);
check("menu: all off while the message box is empty", it.every(i => i.disabled), true);

draft = "good morning";
C.openContextMenu(undefined, () => FormatMenu());
it = items();
check("menu: on once there is text", it.every(i => !i.disabled), true);
C.menuAction("Cinder", `${opened.at(-1)}|${it.find(i => i.label.startsWith("Smallcaps")).id}`);
check("Smallcaps wraps the message, replacing what was read", [replaced.at(-1), draft], [["good morning", "%%good morning%%"], "%%good morning%%"]);
C.openContextMenu(undefined, () => FormatMenu());
C.menuAction("Cinder", `${opened.at(-1)}|${items().find(i => i.label.startsWith("Smallcaps")).id}`);
check("Smallcaps again takes it off", draft, "good morning");

canWrite = false;
applyFormat("^^");
check("box can't be written: copied, with a toast", [copied, toasts.length, draft], [["^^good morning^^"], 1, "good morning"]);

stored.set("BetterFormatting.superscriptFormat", false);
stored.set("BetterFormatting.smallcapsFormat", false);
stored.set("BetterFormatting.fullwidthFormat", false);
stored.set("BetterFormatting.upsidedownFormat", false);
stored.set("BetterFormatting.variedFormat", false);
C.settingsChanged?.();
C.openContextMenu(undefined, () => FormatMenu());
check("no active formats: one disabled note", items().map(i => [i.label, i.disabled]), [["No formats are active", true]]);

process.stdout.write(`\n${n - bad}/${n} passed\n`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
