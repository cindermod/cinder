// Resolve imports to Cinder's own modules. Never pass an import from the input to
// Node, a package loader or a filesystem resolver.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { build, transform } from "esbuild";
import { BOOT_IMPORTS, FOR_PLUGINS, R } from "../core_facts.mjs";
import { pluginBuildOptions } from "../plugin_syntax.mjs";

const js = join(R, "js");
const modules = new Map();
for (const name of readdirSync(js, { recursive: true })) {
    const id = name.replaceAll("\\", "/").replace(/\.js$/, "");
    if (name.endsWith(".js") && (id.startsWith("@") || id.startsWith("cinder/"))) {
        modules.set(id, join(js, name));
    }
}

export async function compile(source, loader) {
    const { jsx, jsxFactory, jsxFragment, supported, target } = pluginBuildOptions(R, "", "");
    const lower = await transform(source, { loader, jsx, jsxFactory, jsxFragment, supported, target,
        legalComments: "none", sourcefile: "plugin." + loader, logLevel: "silent" });
    const result = await build({
        stdin: { contents: [...BOOT_IMPORTS.map(name => `import "${name}";`), lower.code].join("\n") },
        bundle: true, write: false, platform: "neutral", format: "iife", target, logLevel: "silent",
        plugins: [{
            name: "cinder-api",
            setup(b) {
                b.onResolve({ filter: /.*/ }, ({ path, importer }) => {
                    const name = path.replace(/\.js$/, ""), id = importer === "<stdin>" ? FOR_PLUGINS[name] ?? name : name;
                    if (modules.has(id) || id === "cinder/version") return { path: id, namespace: "api" };
                    return { errors: [{ text: `Unsupported import ${JSON.stringify(path)}. Use a Cinder API or keep the implementation in this file.` }] };
                });
                b.onLoad({ filter: /.*/, namespace: "api" }, ({ path }) => ({
                    contents: path === "cinder/version" ? 'export const version = "0.0.0-test", gitHash = "";' : readFileSync(modules.get(path), "utf8"),
                }));
            },
        }],
    });
    return result.outputFiles[0].text;
}
