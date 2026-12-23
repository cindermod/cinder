// Writes test/vencord_imports.json: for every plugin of Vencord's, what it imports and which fields its
// definition has, as test/vencordcompat_test.mjs checks them against js/. Names only, no code of Vencord's.
//   node runtime/tools/vencord_imports.mjs <a git checkout of Vencord>
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { pluginBuildOptions } from "./plugin_syntax.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
if (!process.argv[2]) { console.error("usage: node runtime/tools/vencord_imports.mjs <a git checkout of Vencord>"); process.exit(2); }
const vencord = resolve(process.argv[2]), from = join(vencord, "src", "plugins");
const { resolve: find } = createRequire(import.meta.url);
const installed = name => { try { find(name); return true; } catch { return false; } };

// src/plugins/x, x.ts, _api/x, ...: [name, entry file].
const entryOf = path => statSync(path).isDirectory() ? ["index.tsx", "index.ts"].map(f => join(path, f)).find(existsSync) : /\.tsx?$/.test(path) ? path : undefined;
const all = readdirSync(from).filter(d => d !== "index.ts").flatMap(d => d.startsWith("_") ? readdirSync(join(from, d)).map(e => `${d}/${e}`) : [d])
    .map(d => [d.replace(/\.tsx?$/, ""), entryOf(join(from, d))]).filter(([, entry]) => entry);

const plugins = {};
for (const [name, entry] of all) {
    const npm = [];
    const options = pluginBuildOptions(root, entry, join(root, "out", "unused.js"));
    const { outputFiles: [{ text }] } = await build({
        ...options, write: false, logLevel: "error",
        plugins: [{ name: "vencord", setup(b) {
            b.onResolve({ filter: /^@plugins\// }, a => b.resolve("./" + a.path.slice("@plugins/".length), { resolveDir: from, kind: a.kind }));
            b.onResolve({ filter: /^@(api|components|debug|main|shared|utils|vencord|webpack)(\/|$)/ }, a => ({ path: a.path, external: true }));
            b.onResolve({ filter: /^@?[a-z]/ }, a => a.path.startsWith("cinder/") || a.kind === "entry-point" || a.path.startsWith("file:") || installed(a.path) ? undefined : (npm.push(a.path), { path: a.path, external: true }));
        } }, ...options.plugins],
    });
    // What the bundle still imports: only what the plugin really uses.
    const imports = {};
    for (const [, names, module] of text.matchAll(/^import (?:(.*?) from )?"([^"]+?)(?:\.js)?";$/gm)) {
        if (module === "cinder/version") continue;   // (what ~git-hash becomes)
        const used = !names ? [] : names.startsWith("{") ? names.slice(1, -1).split(",").map(n => n.trim().split(" as ")[0]) : names.startsWith("*") ? [] : ["default"];
        imports[module] = [...new Set([...imports[module] ?? [], ...used])].sort();
    }
    // The fields of definePlugin({ ... }): in esbuild's own layout they are the lines with two spaces before them.
    const itself = /^ {2}([\w$]+) as default,?$/m.exec(text)?.[1];
    const definition = text.slice(text.indexOf(`var ${itself} = `)).split(/^\}/m)[0];
    const fields = [...definition.matchAll(/^ {2}(?:async |get |\*)*"?([A-Za-z]\w*)"?(?=[:(,\n])/gm)].map(m => m[1]);
    const menus = /^ {2}contextMenus: \{\n([\s\S]*?)^ {2}\}/m.exec(definition)?.[1] ?? "";
    plugins[name] = {
        imports: Object.fromEntries(Object.entries(imports).filter(([m]) => !npm.includes(m)).sort(([a], [b]) => a < b ? -1 : 1).map(([m, names]) => [m, names.join(" ")])),
        fields: [...new Set(fields)].join(" "),
        ...(menus && { menus: [...menus.matchAll(/^ {4}"?([\w-]+)"?[:(]/gm)].map(m => m[1]).join(" ") }),
        ...(npm.length && { npm: npm.join(" ") }),
    };
}
const commit = execFileSync("git", ["-C", vencord, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
writeFileSync(join(root, "test", "vencord_imports.json"), `{\n"about": "Names from Vencord (https://github.com/Vendicated/Vencord, GPL-3.0-or-later), made by tools/vencord_imports.mjs",\n"commit": "${commit}",\n"plugins": {\n${
    Object.entries(plugins).map(([name, p]) => `${JSON.stringify(name)}: ${JSON.stringify(p)}`).join(",\n")}\n}\n}\n`);
console.log(`${Object.keys(plugins).length} plugins`);
