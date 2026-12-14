// Bundles each built-in plugin (plugins/<name>/index.{ts,tsx,js,jsx}) into one ES module at
// out/gen/plugins/<name>/index.js, the way Vencord's build does: TypeScript and JSX are compiled,
// the plugin's own files are bundled, and Cinder's API modules ("@utils/types", "@api/...",
// "@webpack/common", ...) stay imports, resolved at runtime from the embedded js/ folder.
// JSX elements become __cinder.h(type, props, ...children) calls (Menu.MenuItem etc.).
import { build } from "esbuild";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const outRoot = join(root, "out", "gen", "plugins");
rmSync(outRoot, { recursive: true, force: true });

let n = 0, failed = 0;
for (const name of readdirSync(join(root, "plugins"))) {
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
            external: ["@*", "cinder/*"],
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
process.exit(failed ? 1 : 0);
