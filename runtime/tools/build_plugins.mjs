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
import { build } from "esbuild";
import { existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const outRoot = join(root, "out", "gen", "plugins");
const only = process.argv.includes("--only") ? process.argv.slice(process.argv.indexOf("--only") + 1) : null;
if (only) {
    const missing = only.filter(name => !existsSync(join(root, "plugins", name)));
    if (!only.length || missing.length) {
        console.error(only.length ? `no plugin folder ${missing.join(", ")} in plugins/` : "--only needs plugin folder names");
        process.exit(1);
    }
} else rmSync(outRoot, { recursive: true, force: true });

// Cinder's API modules are the js/@* entries (folders, and @webpack.js); only they and cinder/*
// stay imports. Any other import, a scoped npm package included, is bundled, or fails the build
// when it isn't installed, instead of becoming an import nothing provides at runtime.
const external = ["cinder/*"];
for (const e of readdirSync(join(root, "js"))) if (e.startsWith("@")) external.push(e.replace(/\.js$/, ""), `${e.replace(/\.js$/, "")}/*`);

let n = 0, failed = 0;
for (const name of only ?? readdirSync(join(root, "plugins"))) {
    const entry = ["index.tsx", "index.ts", "index.jsx", "index.js"].map(f => join(root, "plugins", name, f)).find(existsSync);
    if (!entry) continue;   // a C++ plugin
    try {
        await build({
            entryPoints: [entry],
            outfile: join(outRoot, name, "index.js"),
            bundle: true,
            format: "esm",
            target: "es2023",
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
        });
        n++;
    } catch {
        failed++;
    }
}
console.log(`bundled ${n} JS plugin(s)` + (failed ? `, ${failed} FAILED` : ""));
// Written last, and only when every build worked, so a reload never picks up a half-written file.
if (only && !failed) writeFileSync(join(root, "out", "gen", ".reload"), only.join("\n") + "\n");
process.exit(failed ? 1 : 0);
