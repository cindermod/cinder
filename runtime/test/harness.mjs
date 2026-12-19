// Shared pieces of the node plugin tests (*_test.mjs).
//
// fakeNative(impl, opts): a stand-in for globalThis.__native (core/js.cpp's install_native). The
// functions in impl answer; any other function core/js.cpp provides returns undefined; a name
// core/js.cpp does not provide throws when called, so a test (or cinder.js) calling a native
// function that doesn't exist fails instead of getting a silent undefined.
// __native.log goes to impl.log, if given. An error-level line (console.error; report() in
// cinder.js: a plugin's start, stop or handler threw) also fails the test when it exits, unless
// opts.allowErrors is set: true, or a RegExp every expected error line matches.
//
// bootCinder(impl, opts): fakeNative(impl, opts) as globalThis.__native, then js/cinder.js run;
// returns globalThis.__cinder.
// bundlePlugin(rel, { boot }): bundles plugins/<rel> (and what it imports) as Cinder's build does,
// with Cinder's js/ modules aliased in, and imports it: returns the module. With an array of paths,
// one bundle (so the js/ modules are shared) whose module has their default exports as p0, p1, ...
// boot: true loads the modules core/js.cpp loads at startup first (stores, MessageEvents, ...).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

export const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// The names in install_native's fns[] table.
const table = fs.readFileSync(path.join(R, "core/js.cpp"), "utf8").match(/void install_native\(\) \{[\s\S]*?\n\}/)?.[0] ?? "";
export const NATIVE_NAMES = new Set([...table.matchAll(/\{"(\w+)", n_\w+, \d+\}/g)].map(m => m[1]));
if (NATIVE_NAMES.size < 10) throw new Error("harness: could not read install_native's table in core/js.cpp");

// The helpers plugins' C++ files register (static NativeHelper h{"Plugin", "name", ...}), as
// __native.nativeHelpers(plugin) lists them: { Plugin: ["name", ...] }.
export const NATIVE_HELPERS = {};
for (const d of fs.readdirSync(path.join(R, "plugins"))) {
    const dir = path.join(R, "plugins", d);
    for (const f of fs.readdirSync(dir).filter(f => f.endsWith(".cpp"))) {
        for (const m of fs.readFileSync(path.join(dir, f), "utf8").matchAll(/NativeHelper \w+\{"(\w+)", "(\w+)"/g)) (NATIVE_HELPERS[m[1]] ??= []).push(m[2]);
    }
}

// The modules core/js.cpp imports at startup, before any plugin.
export const BOOT_IMPORTS = [...(fs.readFileSync(path.join(R, "core/js.cpp"), "utf8").match(/const char\* boot = "(.*)";/)?.[1] ?? "")
    .matchAll(/import \\"([^"\\]+)\\"/g)].map(m => m[1]);
if (!BOOT_IMPORTS.length) throw new Error("harness: could not read the boot imports in core/js.cpp");

const errors = [];   // unexpected error lines (the first 50: a benchmark loop can log many)
let errorCount = 0;
let exitHooked = false;

export function fakeNative(impl = {}, opts = {}) {
    const unknown = Object.keys(impl).filter(k => !NATIVE_NAMES.has(k));
    if (unknown.length) throw new Error(`harness: __native has no ${unknown.join(", ")} (core/js.cpp install_native)`);
    const allow = opts.allowErrors ?? false;
    const expected = text => allow === true || (allow instanceof RegExp && allow.test(text));
    if (!exitHooked) {
        exitHooked = true;
        process.on("exit", () => {
            if (!errorCount) return;
            process.stdout.write(`FAIL ${errorCount} error(s) logged (pass allowErrors to fakeNative if expected):\n${errors.map(t => `    ${t}`).join("\n")}\n`);
            process.exitCode = 1;
        });
    }
    const target = {
        ...impl,
        log: (level, text) => {
            if (level === "error" && !expected(String(text)) && errorCount++ < 50) errors.push(String(text));
            return impl.log?.(level, text);
        },
    };
    return new Proxy(target, {
        get: (t, k) => {
            if (k in t || typeof k === "symbol") return t[k];
            if (NATIVE_NAMES.has(k)) return () => undefined;
            return () => { throw new Error(`__native.${String(k)} does not exist (core/js.cpp install_native)`); };
        },
    });
}

export function bootCinder(impl, opts) {
    globalThis.__native = fakeNative(impl, opts);
    new Function(fs.readFileSync(path.join(R, "js/cinder.js"), "utf8"))();
    return globalThis.__cinder;
}

export async function bundlePlugin(rel, { boot = false } = {}) {
    const { build } = createRequire(path.join(R, "tools", "package.json"))("esbuild");
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-test-"));
    const alias = { cinder: path.join(R, "js/cinder") };
    for (const d of fs.readdirSync(path.join(R, "js"))) if (d.startsWith("@")) alias[d] = path.join(R, "js", d);
    const out = path.join(tmp, "bundle.mjs");
    const file = r => JSON.stringify(path.join(R, "plugins", r));
    const entry = path.join(tmp, "entry.js");
    fs.writeFileSync(entry, [
        ...(boot ? BOOT_IMPORTS.map(m => `import "${m}";`) : []),
        ...(Array.isArray(rel) ? rel.map((r, i) => `export { default as p${i} } from ${file(r)};`) : [`export * from ${file(rel)};`, `export { default } from ${file(rel)};`]),
    ].join("\n"));
    await build({
        entryPoints: [entry], bundle: true, format: "esm", outfile: out, jsx: "transform", jsxFactory: "__cinder.h",
        jsxFragment: "__cinder.Fragment", alias, resolveExtensions: [".tsx", ".ts", ".jsx", ".js"], logLevel: "error",
        nodePaths: [path.join(R, "tools", "node_modules")],
        plugins: [{   // js/cinder/version.js is written by tools/embed_js.py at build time
            name: "cinder-version",
            setup(b) {
                b.onResolve({ filter: /^cinder\/version$/ }, () => ({ path: "version", namespace: "cinder-test" }));
                b.onLoad({ filter: /.*/, namespace: "cinder-test" }, () => ({ contents: 'export const version = "0.0.0-test";\nexport const gitHash = "test";\n' }));
            },
        }],
    });
    try { return await import(pathToFileURL(out).href); } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
