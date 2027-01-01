// Resolve imports to Cinder's own modules. Never pass an import from the input to
// Node, a package loader or a filesystem resolver.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { build, transform } from "esbuild";
import { BOOT_IMPORTS, R } from "../core_facts.mjs";
import { pluginBuildOptions } from "../plugin_syntax.mjs";

const js = join(R, "js");
const modules = new Map();
for (const name of readdirSync(js, { recursive: true })) {
    const id = name.replaceAll("\\", "/").replace(/\.js$/, "");
    if (name.endsWith(".js") && (id.startsWith("@") || id.startsWith("cinder/"))) {
        modules.set(id, join(js, name));
    }
}

// gone: what the plugin imports of Vencord's and Cinder doesn't have (report.mjs). It gets stand-ins for that, as in Cinder
// (core/stand_ins.h), and may read them while it loads.
export async function compile(source, loader, gone = {}) {
    const { jsx, jsxFactory, jsxFragment, supported, target } = pluginBuildOptions(R, "", "");
    const lower = await transform(source, { loader, jsx, jsxFactory, jsxFragment, supported, target,
        legalComments: "none", sourcefile: "plugin." + loader, logLevel: "silent" });
    const result = await build({
        stdin: { contents: [...BOOT_IMPORTS.map(name => `import "${name}";`), 'import "check/loading";', lower.code, ";globalThis.__cinder.loadingUser = globalThis.__loadingUser;"].join("\n") },
        bundle: true, write: false, platform: "neutral", format: "iife", target, logLevel: "silent",
        plugins: [{
            name: "cinder-api",
            setup(b) {
                b.onResolve({ filter: /.*/ }, ({ path, importer }) => {
                    if (path === "check/loading") return { path, namespace: "loading" };
                    if (importer === "<stdin>" && Object.hasOwn(gone, path)) return { path, namespace: "gone" };
                    const id = path.replace(/\.js$/, "");
                    if (modules.has(id) || id === "cinder/version") return { path: id, namespace: "api" };
                    return { errors: [{ text: `Unsupported import ${JSON.stringify(path)}. Use a Cinder API or keep the implementation in this file.` }] };
                });
                b.onLoad({ filter: /.*/, namespace: "loading" }, () => ({
                    contents: `globalThis.__loadingUser = globalThis.__cinder.loadingUser; Object.assign(globalThis.__cinder, { loadingUser: () => true, userFile: () => "the plugin" });`,
                }));
                b.onLoad({ filter: /.*/, namespace: "gone" }, ({ path }) => {
                    const { there, whole, names } = gone[path], from = JSON.stringify(path);
                    return { contents: [`import { missingPart } from "cinder/standin";`, ...(there ? [`export * from ${from};`] : []), ...(whole ? [`export { default } from ${from};`] : []),
                        `const part = missingPart("the plugin", ${from});`, ...names.map((name, i) => `const p${i} = part(${JSON.stringify(name)}); export { p${i} as ${name} };`)].join("\n") };
                });
                b.onLoad({ filter: /.*/, namespace: "api" }, ({ path }) => ({
                    contents: path === "cinder/version" ? 'export const version = "0.0.0-test", gitHash = "";' : readFileSync(modules.get(path), "utf8"),
                }));
            },
        }],
    });
    return result.outputFiles[0].text;
}
