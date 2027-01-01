// The npm libraries that Cinder has for the plugins people put in themselves (tools/libraries): each as one module,
// out/gen/lib/<name>.js, which embed_js.py puts into Cinder. Cinder's own plugins import the same one (tools/plugin_syntax.mjs),
// so none is there twice.
import { build } from "esbuild";
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { LIBRARIES } from "./plugin_syntax.mjs";

export async function buildLibraries(root, write = true) {
    if (write) rmSync(join(root, "out", "gen", "lib"), { recursive: true, force: true });
    const there = readdirSync(join(root, "tools", "libraries")).map(f => f.slice(0, -3)).sort();
    if (there.join() !== LIBRARIES.join()) throw new Error(`tools/libraries has ${there.join(", ")}`);
    const { outputFiles } = await build({
        entryPoints: LIBRARIES.map(n => join(root, "tools", "libraries", `${n}.js`)),
        absWorkingDir: root, outdir: join(root, "out", "gen", "lib"), write,
        bundle: true, format: "esm", target: "es2023", platform: "neutral", mainFields: ["module", "main"],
        minify: true, charset: "utf8", legalComments: "none", logLevel: "warning",
    });
    return outputFiles;
}
