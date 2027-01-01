// Resolve imports to Cinder's own modules. Never pass an import from the input to
// Node, a package loader or a filesystem resolver. The libraries that Cinder has for everybody are its own files too, and only
// those look for their npm package.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { build, transform } from "esbuild";
import { BOOT_IMPORTS, FOR_PLUGINS, R } from "../core_facts.mjs";
import { LIBRARIES, pluginBuildOptions } from "../plugin_syntax.mjs";

const js = join(R, "js"), libraries = join(R, "tools", "libraries");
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
        bundle: true, write: false, platform: "neutral", mainFields: ["module", "main"], format: "iife", target, logLevel: "silent",
        plugins: [{
            name: "cinder-api",
            setup(b) {
                b.onResolve({ filter: /.*/ }, ({ path, importer }) => {
                    if (importer === "<stdin>" && LIBRARIES.includes(path)) return { path: join(libraries, `${path}.js`) };
                    if (importer.startsWith(libraries) || importer.startsWith(join(R, "tools", "node_modules"))) return undefined;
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
