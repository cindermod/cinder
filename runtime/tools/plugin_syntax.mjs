// How Cinder's build compiles a plugin: the esbuild options tools/build_plugins.mjs bundles each
// plugin with (pluginBuildOptions), shared with test/harness.mjs so the plugin tests compile plugin
// code the same way, and with test/pluginsyntax_test.mjs, which checks them.
//
// `supported`: async/await becomes generators driven by Promise.then. js/cinder.js ("owners") runs a
// .then callback as the plugin that added it, so with the lowering the code after an `await` in a
// plugin keeps running as that plugin: its timers are the plugin's and are cleared when it stops. A
// native await does not call .then, so its continuation would be no plugin's. Cinder's own js/
// modules are embedded as they are, stay external to plugin bundles and keep native async.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { literalPluginName } from "./check-plugin/diagnostics.mjs";

export const supported = { "async-await": false, "async-generator": false, "for-await": false };

function entryOptions(entry) {
    const helper = entry && ["tsx", "ts", "jsx", "js"].find(e => existsSync(join(dirname(entry), `native.${e}`)));
    if (!helper) return { entryPoints: [entry] };
    const name = literalPluginName(readFileSync(entry, "utf8"), extname(entry).slice(1));
    const file = JSON.stringify("./" + basename(entry));
    // Static imports run before the body of this wrapper. Let esbuild bundle
    // the local entry as a synchronous callback so helpers are ready first.
    const load = name
        ? `__cinder.ourNative(${JSON.stringify(name)}, native, () => { const m = require(${file}); return m.default ?? m; });`
        : `import plugin from ${file}; __cinder.ourNative(plugin.name, native);`;
    return {
        stdin: { resolveDir: dirname(entry), contents: `import * as native from "./native.${helper}"; ${load}` },
        alias: { electron: "cinder/electron" },
    };
}

// The npm libraries that Cinder has for everybody's plugins (build_libraries.mjs). core/user_plugins.h shared_library() has the
// same names.
export const LIBRARIES = ["fflate", "gifenc"];
// A library's file beside a plugin's index file.
const beside = (dir, name) => ["", "/index"].some(more => [".tsx", ".ts", ".jsx", ".js"].some(e => existsSync(join(dir, name + more + e))));

// root: runtime/; entry: the plugin's index file; outfile: where its bundle goes.
export function pluginBuildOptions(root, entry, outfile) {
    // Cinder's API modules are the js/@* entries (folders, and @webpack.js); only they and cinder/*
    // stay imports, resolved at runtime from the embedded js/ folder. Any other import, a scoped npm
    // package included, is bundled, or fails the build when it isn't installed, instead of becoming
    // an import nothing provides at runtime.
    // So do the libraries that Cinder has for everybody's plugins (build_libraries.mjs), unless the plugin has its own.
    const external = ["cinder/*", ...LIBRARIES.filter(name => !entry || !beside(dirname(entry), name))];
    for (const e of readdirSync(join(root, "js"))) if (e.startsWith("@")) external.push(e.replace(/\.js$/, ""), `${e.replace(/\.js$/, "")}/*`);
    return {
        absWorkingDir: root,   // the path comments in the bundle are relative to runtime/, from any folder
        ...entryOptions(entry),
        outfile,
        bundle: true,
        format: "esm",
        target: "es2023",
        supported,   // async/await lowered to .then, so code after an await stays the plugin's
        platform: "neutral",
        external,
        // Libraries that plugins import (gifenc, ...): a file of that name beside the plugin's index file, as for a user
        // plugin (core/user_plugins.h library()), then what is installed from npm.
        nodePaths: [...(entry ? [dirname(entry)] : []), join(root, "tools", "node_modules")],
        mainFields: ["module", "main"],
        jsx: "transform",
        jsxFactory: "__cinder.h",
        jsxFragment: "__cinder.Fragment",
        charset: "utf8",
        logLevel: "warning",
        legalComments: "none",
    };
}
