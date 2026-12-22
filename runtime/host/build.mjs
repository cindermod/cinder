// Builds what a phone host ships. A file in features/ or react-native/ is in as soon as it exists.
//   runtime(): { modules, info }
//     modules  name -> source. Each is "(function (require, exports, module) {...})", loaded when needed:
//              "host" (kernel.mjs and features/), "cinder" (cinder.js, a plain script), every module under
//              js/ and every plugin, as "plugin:<name>"
//     info     (for phone.mjs) plugins (what cinder.js describe() says, and what each needs), features, boot modules
//   reactNative(): the script for Discord's own engine
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { pluginBuildOptions } from "../tools/plugin_syntax.mjs";
import { start } from "./phone.mjs";

const { build, transform } = createRequire(new URL("../tools/package.json", import.meta.url))("esbuild");
const root = fileURLToPath(new URL("../", import.meta.url));
const here = join(root, "host");
export const contract = JSON.parse(readFileSync(join(here, "contract.json"), "utf8"));
export const plugins = JSON.parse(readFileSync(join(here, "plugins.json"), "utf8"));
const ids = folder => readdirSync(join(here, folder)).filter(f => f.endsWith(".js") && f !== "kernel.js").map(f => basename(f, ".js")).sort();

// One entry that imports a kernel and every file of its folder, by name.
async function bundleFolder(folder, first, last, options) {
    const names = ids(folder);
    const known = new Set([...contract.features.map(f => f.id), ...Object.keys(contract.hooks).map(h => `hook.${h}`)]);
    for (const n of names) if (!known.has(n)) throw new Error(`${folder}/${n}.js: contract.json has no feature ${n}`);
    const contents = [first, ...names.map((n, i) => `import f${i} from "./${folder}/${n}.js";`),
        `const features = {${names.map((n, i) => `${JSON.stringify(n)}: f${i}`).join(", ")}};`, last].join("\n");
    const { outputFiles } = await build({ stdin: { contents, resolveDir: here, sourcefile: `${folder}.js` }, bundle: true, write: false,
        format: "iife", legalComments: "none", logLevel: "warning", ...options });
    return outputFiles[0].text;
}

// What plugins protect (definePlugin({ protects })), for a client that has to know it before any plugin runs, or when
// none can: { name, what, needs, "message.send": [routes], "http.request": [...], "http.block": [...] }. It is in
// plugins.json, and runtime() compares it with the plugin.
// files: what it protects in messages is only their files, so one without never waits for it.
const guards = Object.values(plugins).filter(p => p.protects).map(({ needs = [], protects: { name, what, words, ...on } }) =>
    ({ name, what, needs, on, files: words.includes("file names") && !words.includes("message text") }));
// The runtime says of a route that what protects there runs, not which plugin does.
for (const feature of ["http.block", "http.request"]) for (const route of guards.flatMap(g => g.on[feature] ?? []))
    if (guards.filter(g => g.on[feature]?.includes(route)).length > 1) throw new Error(`two plugins protect ${route}: let the client know which of them runs (lib/wanted.js)`);
const MESSAGES = ["POST /channels/:id/messages", "PATCH /channels/:id/messages/:id"];
// The plugin says what it protects in words of contract.json, and exactly that waits when it can't do its work. A word
// that isn't there, or a plugin that does nothing for a word, never ships.
export function protects(p) {
    if (p.protects === undefined) return undefined;
    const words = p.protects, wrong = text => { throw new Error(`${p.name}: protects ${text}`); };
    if (!Array.isArray(words) || !words.length) wrong(`must be a list with some of: ${Object.keys(contract.protects).join(", ")}`);
    const routes = Object.keys(p.httpRequest ?? {}), does = {
        "message.send": MESSAGES.filter((r, i) => routes.includes(r) || (i ? p.onBeforeMessageEdit : p.onBeforeMessageSend)),
        "http.block": Object.keys(p.httpBlock ?? {}), "http.request": routes.filter(r => !MESSAGES.includes(r)),
    };
    const on = {};
    for (const word of words) {
        if (!Object.hasOwn(contract.protects, word)) wrong(`"${word}", which contract.json doesn't have`);
        let any = false;
        for (const [feature, list] of Object.entries(contract.protects[word].on)) for (const route of list) {
            if (!does[feature]?.includes(route)) continue;
            any = true;
            if (!(on[feature] ??= []).includes(route)) on[feature].push(route);
        }
        if (!any) wrong(`"${word}", but it does nothing for that`);
    }
    if ((p.onBeforeMessageSend || p.onBeforeMessageEdit) && !words.includes("message text")) wrong("something and changes texts: say \"message text\" too");
    return { name: p.name, what: words.join(", "), words, ...on };
}

export const reactNative = () => bundleFolder("react-native", `import { start } from "./react-native/kernel.js"; import gate from "./react-native/always/gate.js";`,
    `const bridge = globalThis.__cinderHost; delete globalThis.__cinderHost;
     if (bridge) start(bridge, Object.fromEntries(Object.entries(features).filter(([id]) => !(bridge.without || []).includes(id))), ${JSON.stringify(guards)}, [gate]);`,
    { target: "es2017", supported: { "async-await": false } });

const wrap = code => `(function (require, exports, module) {${code}\n})`;
async function commonjs(source, file) {
    const { code } = await transform(source, { loader: "js", format: "cjs", target: "safari16", sourcefile: file, legalComments: "none" });
    return wrap(code);
}
function version() {
    for (const python of ["python3", "python"])
        try { return execFileSync(python, [join(root, "../tools/version.py")], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { }
    return "0.0.0";
}

// only: plugin folders, for tests. Everything else is the same.
export async function runtime(only) {
    const modules = {};
    modules.host = await bundleFolder("features", `import { createHost } from "./kernel.mjs";`,
        `createHost(globalThis.__link, features, ${JSON.stringify({ features: contract.features.map(({ id, functions }) => ({ id, functions })), hooks: contract.hooks })});`,
        { target: "safari16" });
    modules.cinder = readFileSync(join(root, "js/cinder.js"), "utf8");
    await Promise.all(readdirSync(join(root, "js"), { recursive: true }).map(f => f.replaceAll("\\", "/")).filter(f => f.endsWith(".js") && f !== "cinder.js")
        .map(async f => { modules[f.slice(0, -3)] = await commonjs(readFileSync(join(root, "js", f), "utf8"), f); }));
    modules["cinder/version"] = await commonjs(`export const version = ${JSON.stringify(only ? "0.0.0" : version())}; export const gitHash = "";`, "cinder/version.js");

    const has = readdirSync(join(root, "plugins"));
    // One that plugins.json doesn't know isn't in the app until someone has looked at it.
    const folders = only ?? Object.keys(plugins).filter(f => has.includes(f));
    await Promise.all(folders.map(async folder => {
        const entry = ["index.tsx", "index.ts", "index.jsx", "index.js"].map(f => join(root, "plugins", folder, f)).find(existsSync);
        if (!entry) throw new Error(`no plugin ${folder}`);
        const { outputFiles } = await build({ ...pluginBuildOptions(root, entry, join(root, "out/unused.js")), format: "cjs", target: "safari16", write: false });
        modules[`plugin:${folder}`] = wrap(outputFiles[0].text);
    }));
    // The modules core/js.cpp imports at startup, before any plugin.
    const boot = [...(/const char\* boot = "(.*)";/.exec(readFileSync(join(root, "core/js.cpp"), "utf8"))?.[1] ?? "").matchAll(/import \\"([^"\\]+)\\"/g)].map(m => m[1]);
    if (!boot.length) throw new Error("could not read the boot imports in core/js.cpp");

    // What the settings show for a plugin comes from the plugin itself, once, here: a phone then
    // reads the list without running any plugin.
    const nothing = () => undefined;
    globalThis.__link = { info: {}, system: [], send: nothing, log: (level, text) => { if (level === "error") throw new Error(text); }, source: n => modules[n],
        native: { now: Date.now, log: nothing, wake: nothing, settingsGen: () => 0, pluginEnabled: () => false, settingSet: () => true } };
    const phone = start({ boot, plugins: [] });
    const names = folders.map(folder => {
        const before = phone.C.plugins.length;
        phone.load(`plugin:${folder}`);
        if (phone.C.plugins.length !== before + 1) throw new Error(`${folder} doesn't define one plugin`);
        return phone.C.plugins.at(-1).name;
    });
    const described = new Map(JSON.parse(phone.C.describe()).map(d => [d.name, d]));
    const list = folders.map((folder, i) => {
        const { verdict, needs = [], also = [], hook, note } = plugins[folder];
        const plugin = phone.C.plugins.find(p => p.name === names[i]);
        const guarded = JSON.stringify(protects(plugin));
        if (guarded !== JSON.stringify(plugins[folder].protects)) throw new Error(`plugins.json: ${folder} needs "protects": ${guarded}`);
        // Saves lists or data of its own, which stay when it is switched off. Its page says so.
        const keeps = plugin.keepsData || modules[`plugin:${folder}`].includes('"@api/DataStore"')
            || Object.values(plugin.settings?.def ?? {}).some(d => d.type === 7) || undefined;   // OptionType.CUSTOM
        // What can never run here isn't shipped.
        if (verdict === "no" || verdict === "ask") delete modules[`plugin:${folder}`];
        return { folder, ...described.get(names[i]), protects: plugins[folder].protects?.words, verdict, needs: hook ? [...needs, `hook.${hook}`] : needs, also, note, keeps };
    });
    // Starts it all on a phone, whose engine has no import of its own.
    const { outputFiles } = await build({ stdin: { contents: `import { start } from "./phone.mjs"; globalThis.__start = start;`, resolveDir: here }, bundle: true, write: false, format: "iife", target: "safari16" });
    modules.start = outputFiles[0].text;
    return { modules, info: { boot, plugins: list, choices: contract.choices, names: Object.fromEntries([...contract.features, ...contract.closed].map(f => [f.id, f.name])),
        features: [...contract.features.map(f => f.id), ...Object.keys(contract.hooks).map(h => `hook.${h}`)] } };
}
