// Bundles each built-in plugin (plugins/<name>/index.{ts,tsx,js,jsx}) into one ES module at
// out/gen/plugins/<name>/index.js, the way Vencord's build does: TypeScript and JSX are compiled,
// the plugin's own files are bundled, and Cinder's API modules ("@utils/types", "@api/...",
// "@webpack/common", ...) stay imports, resolved at runtime from the embedded js/ folder.
// JSX elements become __cinder.h(type, props, ...children) calls (Menu.MenuItem etc.).
//
//   node tools/build_plugins.mjs                    every plugin (build.sh / build.cmd)
//   node tools/build_plugins.mjs --only a [b ...]   only these plugin folders, then lists them in
//       out/gen/.reload: a Discord started with CINDER_JS_DIR=<this runtime folder> reloads them
//       in place (core/js.cpp), without a runtime build or a restart.
//
// A plugin is rebundled only when something its bundle came from changed: out/gen/plugin-stamps/
// <name>.json keeps the esbuild version and options, the files of every folder the bundle read
// from (a new file can change what an import resolves to), the tsconfig.json / package.json files
// esbuild would read above them, and a hash of every file it read.
import { build, version as esbuildVersion } from "esbuild";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const outRoot = join(root, "out", "gen", "plugins");
const stampRoot = join(root, "out", "gen", "plugin-stamps");
const only = process.argv.includes("--only") ? process.argv.slice(process.argv.indexOf("--only") + 1) : null;
if (only) {
    const missing = only.filter(name => !existsSync(join(root, "plugins", name)));
    if (!only.length || missing.length) {
        console.error(only.length ? `no plugin folder ${missing.join(", ")} in plugins/` : "--only needs plugin folder names");
        process.exit(1);
    }
}

// Cinder's API modules are the js/@* entries (folders, and @webpack.js); only they and cinder/*
// stay imports. Any other import, a scoped npm package included, is bundled, or fails the build
// when it isn't installed, instead of becoming an import nothing provides at runtime.
const external = ["cinder/*"];
for (const e of readdirSync(join(root, "js"))) if (e.startsWith("@")) external.push(e.replace(/\.js$/, ""), `${e.replace(/\.js$/, "")}/*`);

const sha = file => createHash("sha256").update(readFileSync(file)).digest("hex");
// The names in a folder (with plugins/<name>/, its subfolders too), sorted.
const listing = (dir, deep) => readdirSync(dir, { withFileTypes: true }).flatMap(e =>
    deep && e.isDirectory() ? [e.name + "/", ...listing(join(dir, e.name), true).map(f => `${e.name}/${f}`)] : [e.name]).sort();
const folders = (inputs, name) => {
    const dirs = new Set(Object.keys(inputs).map(f => dirname(f)).filter(d => !d.split("/").includes("node_modules")));
    const out = { [`plugins/${name}/`]: listing(join(root, "plugins", name), true) };
    for (const d of [...dirs].sort()) out[d] ??= listing(join(root, d), false);
    return out;
};
// The settings files esbuild reads besides the inputs: tsconfig.json / jsconfig.json / package.json
// in the folder of each file it read and every folder above: path -> hash, or null where there is none.
const configs = inputs => {
    const dirs = new Set();
    for (const f of Object.keys(inputs)) for (let d = dirname(resolve(root, f)); !dirs.has(d); d = dirname(d)) {
        dirs.add(d);
        if (dirname(d) === d) break;
    }
    const out = {};
    for (const d of [...dirs].sort()) for (const n of ["tsconfig.json", "jsconfig.json", "package.json"]) {
        const f = join(d, n);
        out[f] = existsSync(f) ? sha(f) : null;
    }
    return out;
};
// Up to date: built with these options, no folder it read from has a file more or less, the settings
// files above them are the same, and every file it read has the same content.
function upToDate(name, key) {
    let st;
    try { st = JSON.parse(readFileSync(join(stampRoot, `${name}.json`), "utf8")); } catch { return false; }
    if (st.key !== key || !existsSync(join(outRoot, name, "index.js"))) return false;
    try {
        if (JSON.stringify(folders(st.inputs, name)) !== JSON.stringify(st.folders)) return false;
        if (JSON.stringify(configs(st.inputs)) !== JSON.stringify(st.configs)) return false;
        return Object.entries(st.inputs).every(([f, h]) => sha(join(root, f)) === h);
    } catch { return false; }   // a file it read is gone
}

const names = only ?? readdirSync(join(root, "plugins"));
const entries = new Map(names.map(name =>
    [name, ["index.tsx", "index.ts", "index.jsx", "index.js"].map(f => join(root, "plugins", name, f)).find(existsSync)]));
// The bundles of plugins that are gone (or became C++ only) go too: embed_js.py embeds every one.
if (!only && existsSync(outRoot)) {
    for (const name of readdirSync(outRoot)) {
        if (!entries.get(name)) {
            rmSync(join(outRoot, name), { recursive: true, force: true });
            rmSync(join(stampRoot, `${name}.json`), { force: true });
        }
    }
}
mkdirSync(stampRoot, { recursive: true });

let n = 0, skipped = 0, failed = 0;
for (const [name, entry] of entries) {
    if (!entry) continue;   // a C++ plugin
    const options = {
        absWorkingDir: root,   // the path comments in the bundle are relative to runtime/, from any folder
        entryPoints: [entry],
        outfile: join(outRoot, name, "index.js"),
        bundle: true,
        format: "esm",
        target: "es2023",
        // async/await as generators driven by Promise.then: an `await` in a plugin then goes
        // through the .then that js/cinder.js wraps, so the code after it keeps running as
        // the plugin (its timers are the plugin's and are cleared when it stops). A native
        // await does not call .then, so its continuation would be no plugin's.
        supported: { "async-await": false, "async-generator": false, "for-await": false },
        platform: "neutral",
        external,
        nodePaths: [join(root, "tools", "node_modules")],   // npm libraries plugins import (gifenc, ...)
        mainFields: ["module", "main"],
        jsx: "transform",
        jsxFactory: "__cinder.h",
        jsxFragment: "__cinder.Fragment",
        charset: "utf8",
        logLevel: "warning",
        legalComments: "none",
    };
    const key = createHash("sha256").update(JSON.stringify([esbuildVersion, options])).digest("hex");
    if (upToDate(name, key)) { skipped++; continue; }
    rmSync(join(stampRoot, `${name}.json`), { force: true });
    try {
        const { metafile } = await build({ ...options, metafile: true });
        const inputs = {};   // metafile paths are relative to absWorkingDir, with "/"
        for (const f of Object.keys(metafile.inputs).sort()) inputs[f] = sha(join(root, f));
        writeFileSync(join(stampRoot, `${name}.json`), JSON.stringify({ key, folders: folders(inputs, name), configs: configs(inputs), inputs }, null, 1));
        n++;
    } catch {
        failed++;
    }
}
console.log(`bundled ${n} JS plugin(s)` + (skipped ? `, ${skipped} unchanged` : "") + (failed ? `, ${failed} FAILED` : ""));
// Written last, and only when every build worked, so a reload never picks up a half-written file.
if (only && !failed) writeFileSync(join(root, "out", "gen", ".reload"), only.join("\n") + "\n");
process.exit(failed ? 1 : 0);
