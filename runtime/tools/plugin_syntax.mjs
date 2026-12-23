// How Cinder's build compiles a plugin: the esbuild options tools/build_plugins.mjs bundles each
// plugin with (pluginBuildOptions), shared with test/harness.mjs so the plugin tests compile plugin
// code the same way, and with test/pluginsyntax_test.mjs, which checks them.
//
// `supported`: async/await becomes generators driven by Promise.then. js/cinder.js ("owners") runs a
// .then callback as the plugin that added it, so with the lowering the code after an `await` in a
// plugin keeps running as that plugin: its timers are the plugin's and are cleared when it stops. A
// native await does not call .then, so its continuation would be no plugin's. Cinder's own js/
// modules are embedded as they are, stay external to plugin bundles and keep native async.
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

export const supported = { "async-await": false, "async-generator": false, "for-await": false };

// What Vencord's build gives a plugin besides its files, so that a copied plugin folder builds as it is:
//   "./style.css", "./style.css?managed"   nothing: Phoenix has no CSS. The build says so once per file.
//   "~git-hash", "~plugins"                Cinder's commit, and the plugins that are loaded
//   "file://help.txt"                      a file's text, or with ?base64 its bytes in Base64
//   "@plugins/name/file"                   another plugin's file
// The names that Vencord's build replaces: Phoenix is Discord's desktop client, and Cinder updates itself.
const BUILD_CONSTANTS = {
    IS_DISCORD_DESKTOP: "true", IS_WEB: "false", IS_VESKTOP: "false", IS_EXTENSION: "false", IS_USERSCRIPT: "false", IS_DEV: "false", IS_REPORTER: "false",
    IS_STANDALONE: "true", IS_UPDATER_DISABLED: "true", IS_ANTI_CRASH_TEST: "false",
};
export const GENERATED = {
    "~git-hash": 'export { gitHash as default } from "cinder/version";',
    "~git-remote": 'export default "";',
    "~plugins": 'export { plugins as default } from "@api/PluginManager"; export const PluginMeta = {}, ExcludedPlugins = {};',
};
// Another plugin's files that a plugin imports are bundled with it. Such a file defines its plugin a second time;
// what it gets instead is the loaded one (or its own definition, where Cinder has no such plugin).
const OTHERS_TYPES = `export * from "@utils/types";
import { plugins } from "@api/PluginManager";
function definePlugin(p) {
    if (p.settings) p.settings.pluginName = p.name;
    return new Proxy(p, { get: (t, k) => (plugins[t.name] ?? t)[k] });
}
export { definePlugin, definePlugin as default };`;
const at = b => b.initialOptions.absWorkingDir ?? process.cwd();
export const vencordImports = (root, entry = "") => ({
    name: "cinder-vencord-imports-2",   // (the number: count up when what it makes changes, see build_plugins.mjs)
    setup(b) {
        b.onResolve({ filter: /\.css(\?.*)?$/ }, a => ({
            path: basename(a.path.replace(/\?.*/, "")), namespace: "cinder-css",
            warnings: [{ text: `${a.path} is ignored: Phoenix has no CSS. Style with inline styles (docs/writing-plugins.md)` }],
        }));
        b.onLoad({ filter: /.*/, namespace: "cinder-css" }, a => ({ contents: `export default ${JSON.stringify(a.path)};` }));
        b.onResolve({ filter: /^~/ }, a => Object.hasOwn(GENERATED, a.path) ? { path: a.path, namespace: "cinder-generated" } : undefined);
        b.onLoad({ filter: /.*/, namespace: "cinder-generated" }, a => ({ contents: GENERATED[a.path], resolveDir: root }));
        b.onResolve({ filter: /^file:\/\// }, a => {
            const [path, query] = a.path.slice("file://".length).split("?");
            // (relative, as esbuild writes it into the bundle: nobody's folders in a file that is given away)
            return { path: relative(at(b), resolve(a.resolveDir || dirname(a.importer), path)).replaceAll("\\", "/"), namespace: "cinder-file", suffix: /\bbase64\b/.test(query) ? "?base64" : "" };
        });
        b.onLoad({ filter: /.*/, namespace: "cinder-file" }, a => ({
            contents: `export default ${JSON.stringify(readFileSync(resolve(at(b), a.path), a.suffix ? "base64" : "utf8"))};`, watchFiles: [resolve(at(b), a.path)],
        }));
        // (its folder may be a link: esbuild names the files by where they really are)
        const own = entry ? [dirname(entry), realpathSync(dirname(entry))].map(d => d + sep) : [];
        b.onResolve({ filter: /^@utils\/types$/ }, a => !entry || a.namespace !== "file" || own.some(d => a.importer.startsWith(d)) || /[\\/]node_modules[\\/]/.test(a.importer)
            ? undefined : { path: "types", namespace: "cinder-other-plugin" });
        b.onLoad({ filter: /.*/, namespace: "cinder-other-plugin" }, () => ({ contents: OTHERS_TYPES, resolveDir: root }));
        b.onResolve({ filter: /^@plugins\// }, a => b.resolve("./" + a.path.slice("@plugins/".length), { resolveDir: join(root, "plugins"), kind: a.kind }));
    },
});
// The file behind a name in a build's metafile, relative to its absWorkingDir with "/", or undefined for what the build made itself.
export function inputFile(name) {
    if (!name.startsWith("cinder-")) return name;
    return name.startsWith("cinder-file:") ? name.slice("cinder-file:".length).replace(/\?base64$/, "") : undefined;
}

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
        entryPoints: [entry],
        outfile,
        bundle: true,
        format: "esm",
        target: "es2023",
        supported,   // async/await lowered to .then, so code after an await stays the plugin's
        platform: "neutral",
        external,
        define: BUILD_CONSTANTS,
        plugins: [vencordImports(root, entry)],
        nodePaths: [join(root, "tools", "node_modules")],   // npm libraries plugins import (gifenc, ...)
        mainFields: ["module", "main"],
        tsconfigRaw: {},   // tsconfig.json is for editors and tsc: its paths lead to types/, and no plugin's changes the build
        jsx: "transform",
        jsxFactory: "__cinder.h",
        jsxFragment: "__cinder.Fragment",
        charset: "utf8",
        logLevel: "warning",
        legalComments: "none",
    };
}
