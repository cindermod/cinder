// What Cinder has for a plugin, for tools/plugin-report/read.mjs: the modules with what they export and what is in that,
// the fields of definePlugin and the menus with the feature each needs, and the features in words. Nothing here is a list to
// keep: Cinder's own JavaScript (runtime/js) is loaded, away from everything, and asked.
import { createContext, Script } from "node:vm";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { build } from "esbuild";
import { BOOT_IMPORTS } from "../core_facts.mjs";

const known = JSON.parse(readFileSync(new URL("./known.json", import.meta.url), "utf8"));

// One of cinder.js's tables, as text: `const NAME = { ... };` or `const NAME = Object.fromEntries([ ... ]...);`
const table = (source, name) => {
    const text = source.match(new RegExp(`^    const ${name} = ([\\s\\S]*?\\n    [}\\]].*);$`, "m"))?.[1];
    if (!text) throw new Error(`plugin-report: js/cinder.js has no table ${name}`);
    return new Script(`(${text})`).runInContext(createContext(Object.create(null)));
};

// Runs in the context of Cinder's JavaScript: every module's exports, each with the names of what is in it.
const ask = `(() => {
    const skip = new Set([...Object.getOwnPropertyNames(Object.prototype), ...Object.getOwnPropertyNames(Function.prototype), "prototype", "caller", "arguments"]);
    const inside = v => {
        const names = new Set();
        if (v === null || typeof v !== "object" && typeof v !== "function" || Array.isArray(v) || v instanceof Map || v instanceof Set) return [];
        for (let o = v; o && o !== Object.prototype && o !== Function.prototype; o = Object.getPrototypeOf(o))
            for (const k of Object.getOwnPropertyNames(o)) if (!skip.has(k) && names.size < 400) names.add(k);
        return [...names].sort();
    };
    const out = {};
    for (const id of Object.keys(globalThis.__modules).sort()) {
        const m = globalThis.__modules[id];
        out[id] = Object.fromEntries(Object.keys(m).sort().filter(k => m[k] !== undefined).map(k => [k, inside(m[k]).join(" ")]));
    }
    return JSON.stringify(out);
})()`;

export async function facts(root) {
    const js = join(root, "js"), core = readFileSync(join(js, "cinder.js"), "utf8");
    const ids = readdirSync(js, { recursive: true }).map(f => f.replaceAll("\\", "/")).filter(f => f.endsWith(".js") && f !== "cinder.js").map(f => f.slice(0, -3)).sort();
    const bundled = await build({
        stdin: { contents: [...BOOT_IMPORTS.map(id => `import "${id}";`), ...ids.map((id, i) => `import * as m${i} from "${id}";`),
            `globalThis.__modules = { ${ids.map((id, i) => `"${id}": m${i}`)} };`].join("\n"), resolveDir: js },
        bundle: true, write: false, platform: "neutral", format: "iife", target: "es2023", logLevel: "silent",
        plugins: [{ name: "cinder's modules", setup(b) {
            b.onResolve({ filter: /^[^.]/ }, ({ path }) => path === "cinder/version" ? { path, namespace: "version" } : { path: join(js, path.replace(/\.js$/, "") + ".js") });
            b.onLoad({ filter: /.*/, namespace: "version" }, () => ({ contents: 'export const version = "", gitHash = "";' }));
        } }],
    });
    const context = createContext(Object.create(null));
    const run = text => new Script(text).runInContext(context);
    run("globalThis.__native = new Proxy({}, { get: (t, k) => t[k] ??= () => undefined });");   // a host where nothing happens
    run(core);
    run(bundled.outputFiles[0].text);
    const modules = JSON.parse(run(ask));
    modules["cinder/version"] = { version: "", gitHash: "" };
    // A browser's names, and Vencord's, that Cinder has by now. (Node's own context knows WebAssembly, QuickJS doesn't.)
    const there = new Set(JSON.parse(run(`JSON.stringify(${JSON.stringify([...known.globals.split(" "), ...known.constants.split(" ")])}.filter(n => n !== "WebAssembly" && n in globalThis))`)));
    const names = text => text.split(" ").filter(n => !there.has(n));
    const sources = ["cinder.js", ...ids.map(id => id + ".js")].map(f => readFileSync(join(js, f), "utf8")).join("\n");
    const all = re => [...new Set([...sources.matchAll(re)].map(m => m[1]))].sort();
    const own = readFileSync(join(root, "core/user_plugins.h"), "utf8").match(/^inline std::string node_module\([\s\S]*?^\}/m)?.[0] ?? "";
    const node = [...own.matchAll(/first == "([\w-]+)"/g), ...(own.match(/for \(const char\* n : \{([^}]*)\}/)?.[1] ?? "").matchAll(/"(\w+)"/g)].map(m => m[1]);
    if (node.length < 20) throw new Error("plugin-report: could not read node_module() in core/user_plugins.h");
    return {
        modules, node, does: known.does, answers: known.answers, gateway: known.gateway, differs: known.differs, quiet: known.quiet, elements: known.elements,
        empty: JSON.parse(run("JSON.stringify(Object.entries(__modules).flatMap(([id, m]) => Object.keys(m).filter(k => m[k] === undefined).map(k => id + '/' + k)))")),
        features: Object.fromEntries(Object.entries(table(core, "FEATURES")).map(([id, f]) => [id, f.what[0].toLowerCase() + f.what.slice(1)])),
        parts: JSON.parse(run("JSON.stringify(Object.entries(__cinder.discordParts).map(([feature, part]) => [feature, Object.keys(part)]))")),   // of Discord's code
        // VencordNative's groups, each with what doesn't only refuse (cinder.js notHere()).
        helpers: JSON.parse(run(`JSON.stringify(Object.fromEntries(Object.entries(VencordNative).filter(([group]) => group !== "pluginHelpers")
            .map(([group, all]) => [group, Object.keys(all).filter(name => !String(all[name]).includes("isn't available in Cinder"))])))`)),
        fields: table(core, "FIELD_FEATURES"), menus: table(core, "MENU_FEATURES"),
        hooks: all(/\bcan\(\w+, "(\w+)"\)/g),                                              // fields that cinder.js calls
        made: all(/\b(?:runFlux|runFluxSteps|dispatchFlux\??\.?)\("([A-Z_]+)"/g),            // events that Cinder makes itself
        actions: all(/\baction\.type === "([A-Z_]+)"/g),                                     // and actions it handles
        // Fields that start something and say nothing about what: a button, an event, a menu.
        asks: known.asks.split(" "),
        dead: known.fields.split(" ").filter(f => !core.includes(f)),
        globals: names(known.globals), constants: names(known.constants),
    };
}
