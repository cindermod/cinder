// Bundle the same plugin sources and lifecycle as desktop. Only compiled
// source is shipped. Settings and drafts are always passed as JS arguments.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import assert from "node:assert/strict";

const root = fileURLToPath(new URL("../../", import.meta.url));
const dir = path.join(root, "platform/ios");
const { build } = createRequire(path.join(root, "tools/package.json"))("esbuild");
const alias = { cinder: path.join(root, "js/cinder") };
for (const name of fs.readdirSync(path.join(root, "js")))
    if (name.startsWith("@")) alias[name] = path.join(root, "js", name);
const {outputFiles} = await build({
    entryPoints: [path.join(dir, "plugins.js")], bundle: true, write: false, format: "iife",
    target: "ios16", alias, jsxFactory: "__cinder.h", jsxFragment: "__cinder.Fragment",
    minify: true, legalComments: "inline"
});
const source = [fs.readFileSync(path.join(dir, "bridge.js"), "utf8"),
    fs.readFileSync(path.join(root,"js/cinder.js"), "utf8"), outputFiles[0].text].join("\n;\n");
const ctx = vm.createContext({});
vm.runInContext(source,ctx);
const api = ctx.CinderMobile;
assert.equal(api.transform("brb"),"brb");
const prefs = { textReplace: true, timestamps: false, find:"brb", replace:"be right back" };
assert.deepEqual(Array.from(api.configure(prefs)),["TextReplace"]);
assert.equal(api.transform("brb"), "be right back");
assert.equal(api.transform("hello `18:00`"),"hello `18:00`");
assert.deepEqual(Array.from(api.configure({...prefs,textReplace:false,timestamps:true})),["SendTimestamps"]);
assert.match(api.transform("brb `18:00`"),/^brb <t:\d+:t>$/);
assert.deepEqual(Array.from(api.configure({...prefs,textReplace:false})),[]);
assert.equal(api.transform("brb"),"brb");
fs.mkdirSync(path.join(dir,"Generated"), {recursive:true});
fs.writeFileSync(path.join(dir,"Generated/Plugins.swift"),
    'enum PluginSource { static let base64 = "' + Buffer.from(source).toString("base64") + '" }\n');
console.log("Cinder mobile plugin lifecycle passed");
