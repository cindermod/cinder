// Shared pieces of the node plugin tests (*_test.mjs). A test is its fakes and its checks:
//   const C = bootCinder({ now: () => 1000, ... });
//   const { default: Plugin, helper } = await bundle("plugins/x/index.ts");
//   check("name", got, want); ...
//   done();
//
// fakeNative(impl, opts): a stand-in for globalThis.__native (core/js.cpp's install_native). The
// functions in impl answer; any other function core/js.cpp provides returns undefined; a name
// core/js.cpp does not provide throws when called, so a test (or cinder.js) calling a native
// function that doesn't exist fails instead of getting a silent undefined.
// __native.log goes to impl.log, if given. An error-level line (console.error; report() in
// cinder.js: a plugin's start, stop or handler threw) also fails the test when it exits, unless
// opts.allowErrors is set: true, or a RegExp every expected error line matches.
// A host other than the desktop core (docs/host-contract.md): opts.without lists core/js.cpp
// functions it doesn't have (they are not there at all), and impl may also give HOST_ONLY ones.
//
// bootCinder(impl, opts): fakeNative(impl, opts) as globalThis.__native, then js/cinder.js run;
// returns globalThis.__cinder.
//
// bundle(specs, { imports, plugins }): bundles specs (and what they import) into one module as
// Cinder's build does, with Cinder's js/ modules aliased in, and imports it. A spec is a path under
// runtime/ ("plugins/x/index.tsx", "js/cinder/rest.js"; a plugin folder finds its index), a module
// name ("@webpack/common", "cinder/ui") or { ts: "source" }. One spec: returns its module; an
// array: an array of their modules, in one bundle (so they share the js/ modules).
// imports: modules imported first for their side effects (BOOT_IMPORTS: what core/js.cpp loads at
// startup). plugins: extra esbuild plugins. Each call is a fresh bundle, so a fresh plugin module.
// Plugin code is compiled as tools/build_plugins.mjs compiles it: everything but Cinder's js/
// modules (the plugins, the { ts } sources a test passes in, the npm libraries a plugin bundles)
// gets tools/plugin_syntax.mjs's lowering (async/await as .then, so code after an await keeps its
// owner plugin; js/cinder.js "owners"), also when an onLoad of `plugins` gave their contents. The
// js/ modules keep native async: production embeds them as they are and plugin bundles leave them
// external.
//
// check(name, got, want, key = JSON.stringify): passes when key(got) === key(want).
// ok(name, pass, extra): passes when pass is truthy; extra is printed when it fails.
// done(): prints "n/m passed" and exits, 1 if a check failed (or, via fakeNative, an error was logged).
// tempDir(): a fresh directory, removed when the process exits.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { pluginBuildOptions } from "../tools/plugin_syntax.mjs";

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

// Functions of the host contract that the desktop core doesn't have (it waits for async answers).
export const HOST_ONLY = new Set(["httpDone"]);

// What noticeShow and noticeClear take as an id (core/notice_id.h): a fake that took anything hid a text id once.
export const noticeIdOk = id => Number.isSafeInteger(id) && id >= 1;
const noticeChecked = impl => ({
    ...impl,
    ...(impl.noticeShow && { noticeShow: (id, ...rest) => noticeIdOk(id) ? impl.noticeShow(id, ...rest) : false }),
    ...(impl.noticeClear && { noticeClear: id => noticeIdOk(id) ? impl.noticeClear(id) : undefined }),
});

export function fakeNative(impl = {}, opts = {}) {
    impl = noticeChecked(impl);
    const unknown = Object.keys(impl).filter(k => !NATIVE_NAMES.has(k) && !HOST_ONLY.has(k));
    const without = new Set(opts.without ?? []);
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
            if (without.has(k)) return undefined;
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

export function tempDir() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-test-"));
    process.on("exit", () => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
}

// Cinder's build options for a plugin (tools/plugin_syntax.mjs). The test bundle takes their JSX,
// platform and main fields; the plugin code in it also their target and lowering (pluginLowering),
// which must not touch Cinder's js/ modules.
const P = pluginBuildOptions(R, "", "");
const JSX = { jsx: P.jsx, jsxFactory: P.jsxFactory, jsxFragment: P.jsxFragment };
const LOADERS = { ".ts": "ts", ".mts": "ts", ".cts": "ts", ".tsx": "tsx", ".js": "js", ".mjs": "js", ".cjs": "js", ".jsx": "jsx" };

// An esbuild plugin that lowers plugin sources (isPlugin(path)) as tools/build_plugins.mjs does.
// esbuild's `supported` applies to a whole bundle, so each plugin file is transformed on its own.
// wrap(p): p with its onLoad results for plugin sources lowered too (the first onLoad wins).
function pluginLowering(transform, isPlugin) {
    const lower = async (contents, loader, file) => ({
        contents: (await transform(contents, { loader, sourcefile: file, ...JSX, target: P.target, supported: P.supported })).code,
        loader: "js", resolveDir: path.dirname(file),
    });
    const filter = /\.[cm]?[jt]sx?$/;
    return {
        lowering: { name: "cinder-plugin-syntax", setup(b) {
            b.onLoad({ filter }, a => isPlugin(a.path) ? lower(fs.readFileSync(a.path), LOADERS[path.extname(a.path)], a.path) : undefined);
        } },
        wrap: p => ({ ...p, setup: b => p.setup(new Proxy(b, { get: (t, k) => k !== "onLoad" ? (typeof t[k] === "function" ? t[k].bind(t) : t[k])
            : (o, cb) => t.onLoad(o, async a => {
                const r = await cb(a);
                return r?.contents != null && isPlugin(a.path) && filter.test(a.path) ? { ...r, ...await lower(r.contents, r.loader ?? LOADERS[path.extname(a.path)], a.path) } : r;
            }) })) }),
    };
}

export async function bundle(specs, { imports = [], plugins = [] } = {}) {
    const { build, transform } = createRequire(path.join(R, "tools", "package.json"))("esbuild");
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-test-"));
    try {
        const alias = { cinder: path.join(R, "js/cinder") };
        for (const d of fs.readdirSync(path.join(R, "js"))) if (d.startsWith("@")) alias[d] = path.join(R, "js", d);
        const list = Array.isArray(specs) ? specs : [specs];
        const source = (s, i) => {
            if (typeof s === "object") { const f = path.join(tmp, `m${i}.ts`); fs.writeFileSync(f, s.ts); return f; }
            return /^(plugins|js)\//.test(s) ? path.join(R, s) : s;
        };
        // What production bundles into a plugin is lowered; Cinder's js/ modules are not.
        const jsDir = path.join(R, "js") + path.sep;
        const { lowering, wrap } = pluginLowering(transform, f => !f.startsWith(jsDir));
        const entry = path.join(tmp, "entry.js"), out = path.join(tmp, "bundle.mjs");
        fs.writeFileSync(entry, [
            ...imports.map(m => `import ${JSON.stringify(m)};`),
            ...list.map((s, i) => `export * as m${i} from ${JSON.stringify(source(s, i))};`),
        ].join("\n"));
        await build({
            // platform and mainFields as Cinder's build: an npm library (gifenc, ...) resolves to the same
            // file in tests as in the plugin bundles.
            entryPoints: [entry], bundle: true, format: "esm", outfile: out, platform: P.platform, mainFields: P.mainFields,
            ...JSX, alias, resolveExtensions: [".tsx", ".ts", ".jsx", ".js"], logLevel: "error",
            nodePaths: [path.join(R, "tools", "node_modules")],
            plugins: [...plugins.map(wrap), lowering, {   // js/cinder/version.js is written by tools/embed_js.py at build time
                name: "cinder-version",
                setup(b) {
                    b.onResolve({ filter: /^cinder\/version$/ }, () => ({ path: "version", namespace: "cinder-test" }));
                    b.onLoad({ filter: /.*/, namespace: "cinder-test" }, () => ({ contents: 'export const version = "0.0.0-test";\nexport const gitHash = "test";\n' }));
                },
            }],
        });
        const mod = await import(pathToFileURL(out).href);
        const mods = list.map((_, i) => mod[`m${i}`]);
        return Array.isArray(specs) ? mods : mods[0];
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
}

let checked = 0, failed = 0;
function result(name, pass, detail) {
    checked++;
    if (!pass) failed++;
    process.stdout.write((pass ? "PASS " : "FAIL ") + name + (pass ? "" : detail) + "\n");
}
export function check(name, got, want, key = JSON.stringify) {
    result(name, key(got) === key(want), `\n    want ${JSON.stringify(want)}\n    got  ${JSON.stringify(got)}`);
}
export function ok(name, pass, extra = "") {
    result(name, pass, "  " + extra);
}
export function done() {
    process.stdout.write(`\n${checked - failed}/${checked} passed\n`);
    process.exit(failed ? 1 : 0);
}
