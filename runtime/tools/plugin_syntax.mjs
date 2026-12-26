// How Cinder's build compiles a plugin: the esbuild options tools/build_plugins.mjs bundles each
// plugin with (pluginBuildOptions), shared with test/harness.mjs so the plugin tests compile plugin
// code the same way, and with test/pluginsyntax_test.mjs, which checks them.
//
// `supported`: async/await becomes generators driven by Promise.then. js/cinder.js ("owners") runs a
// .then callback as the plugin that added it, so with the lowering the code after an `await` in a
// plugin keeps running as that plugin: its timers are the plugin's and are cleared when it stops. A
// native await does not call .then, so its continuation would be no plugin's. Cinder's own js/
// modules are embedded as they are, stay external to plugin bundles and keep native async.
import { existsSync, readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";

export const supported = { "async-await": false, "async-generator": false, "for-await": false };

// root: runtime/; entry: the plugin's index file; outfile: where its bundle goes.
export function pluginBuildOptions(root, entry, outfile) {
    // Cinder's API modules are the js/@* entries (folders, and @webpack.js); only they and cinder/*
    // stay imports, resolved at runtime from the embedded js/ folder. Any other import, a scoped npm
    // package included, is bundled, or fails the build when it isn't installed, instead of becoming
    // an import nothing provides at runtime.
    const external = ["cinder/*"];
    for (const e of readdirSync(join(root, "js"))) if (e.startsWith("@")) external.push(e.replace(/\.js$/, ""), `${e.replace(/\.js$/, "")}/*`);
    return {
        absWorkingDir: root,   // the path comments in the bundle are relative to runtime/, from any folder
        // A plugin's native.ts, as a user plugin's (core/js.cpp): index.ts reaches it with VencordNative.pluginHelpers.
        ...(entry && ["ts", "js"].some(e => existsSync(join(dirname(entry), `native.${e}`))) ? {
            stdin: { resolveDir: dirname(entry), sourcefile: "native-side.js", contents: `import plugin from "./${basename(entry)}"; import * as native from "./native"; __cinder.ourNative(plugin.name, native);` },
            alias: { electron: "cinder/electron" },
        } : { entryPoints: [entry] }),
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
