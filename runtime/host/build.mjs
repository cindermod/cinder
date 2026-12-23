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
import { carries, READS } from "./message.mjs";
import { needsOf } from "./needs.mjs";
import { start } from "./phone.mjs";

const { build, transform } = createRequire(new URL("../tools/package.json", import.meta.url))("esbuild");
const root = fileURLToPath(new URL("../", import.meta.url));
const here = join(root, "host");
export const contract = JSON.parse(readFileSync(join(here, "contract.json"), "utf8"));
// Only what somebody has to decide, one line with the reason each. A plugin that isn't in it needs nothing: all the
// rest is in its own file.
//   leftOut     makes no sense on a phone        offLimits   Cinder doesn't do that on phones
//   notes       what is different on a phone, for its settings page
export const decided = JSON.parse(readFileSync(join(here, "plugins.json"), "utf8"));
const INDEX = ["index.tsx", "index.ts", "index.jsx", "index.js"];
export const folders = readdirSync(join(root, "plugins")).filter(f => INDEX.some(i => existsSync(join(root, "plugins", f, i))));
for (const [list, entries] of Object.entries(decided)) for (const f of Object.keys(entries))
    if (!folders.includes(f)) throw new Error(`plugins.json: ${list} has ${f}, but there is no such plugin`);
const isLeftOut = folder => decided.leftOut[folder] ?? decided.offLimits[folder];
const files = folder => readdirSync(join(here, folder)).filter(f => f.endsWith(".js") && f !== "kernel.js").map(f => basename(f, ".js")).sort();

// One entry that imports a kernel and every file of its folder, by name.
async function bundleFolder(folder, first, last, options) {
    const names = files(folder);
    const known = new Set([...contract.features.map(f => f.id), ...Object.keys(contract.hooks).map(h => `hook.${h}`)]);
    for (const n of names) if (!known.has(n)) throw new Error(`${folder}/${n}.js: contract.json has no feature ${n}`);
    const contents = [first, ...names.map((n, i) => `import f${i} from "./${folder}/${n}.js";`),
        `const features = {${names.map((n, i) => `${JSON.stringify(n)}: f${i}`).join(", ")}};`, last].join("\n");
    const { outputFiles } = await build({ stdin: { contents, resolveDir: here, sourcefile: `${folder}.js` }, bundle: true, write: false,
        format: "iife", legalComments: "none", logLevel: "warning", ...options });
    return outputFiles[0].text;
}

// What plugins protect (definePlugin({ protects })), for a client that has to know it before any plugin runs, or when
// The routes of a message and of an edit.
const MESSAGES = contract.protects["message text"].on["message.send"];
// What a plugin protects, in words of contract.json (definePlugin({ protects })), and what of it the plugin does where:
// { words, on: { feature: routes } }. Exactly that waits when it can't do its work, also before any plugin runs, or
// when none can, so a client has to know it. A word that isn't there, or a plugin that does nothing for a word, never ships.
export function protects(p) {
    if (p.protects === undefined) return undefined;
    const words = p.protects, wrong = text => { throw new Error(`${p.name}: protects ${text}`); };
    if (!Array.isArray(words) || !words.length) wrong(`must be a list with some of: ${Object.keys(contract.protects).join(", ")}`);
    const routes = Object.keys(p.httpRequest ?? {}), does = {
        "message.send": MESSAGES.filter((r, i) => routes.includes(r) || (i ? p.onBeforeMessageEdit : p.onBeforeMessageSend)),
        "activity.hide": p.hidesActivity ? ["activities"] : [],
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
    return { words, on };
}
// Some words are planned, and the clients can't keep their promise everywhere yet (notYet in contract.json). A plugin that
// says one never ships. Tests may load it.
export function mayShip(name, words = []) {
    for (const word of words) if (contract.protects[word].notYet) throw new Error(`${name}: protects "${word}", which can't be promised yet. ${contract.protects[word].notYet}`);
}
// Whether what a plugin protects in messages is only their files, so one without never waits for it.
const onlyFiles = words => words.includes("file names") && !words.includes("message text");

// What Discord's side has to know of them. plugins: runtime()'s info.plugins.
function guardsOf(plugins) {
    const guards = plugins.filter(p => p.protects && !p.leftOut).map(({ name, needs, protects: words, holds }) =>
        ({ name, what: words.join(", "), needs: needs.filter(n => !Array.isArray(n)), on: holds,
            files: onlyFiles(words), names: words.includes("file names"), messages: words.some(w => w === "file names" || w === "message text") }));
    // The runtime says of a route that what protects there runs, not which plugin does.
    for (const feature of ["http.block", "http.request"]) for (const route of guards.flatMap(g => g.on[feature] ?? []))
        if (guards.filter(g => g.on[feature]?.includes(route)).length > 1) throw new Error(`two plugins protect ${route}: let the client know which of them runs (lib/http.js)`);
    return guards;
}
export const reactNative = plugins => bundleFolder("react-native", `import { start } from "./react-native/kernel.js"; import gate from "./react-native/always/gate.js";`,
    `const bridge = globalThis.__cinderHost; delete globalThis.__cinderHost;
     if (bridge) start(bridge, Object.fromEntries(Object.entries(features).filter(([id]) => !(bridge.without || []).includes(id))), ${JSON.stringify(guardsOf(plugins))}, [gate]);`,
    { target: "es2017", supported: { "async-await": false } });

const SELECT = 4, CUSTOM = 7;   // OptionType in js/cinder.js
const ids = new Set([...contract.features, ...contract.closed].map(f => f.id).concat(Object.keys(contract.hooks).map(h => `hook.${h}`)));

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

// only: plugin folders, for tests (also ones that lie somewhere else, relative to plugins/). Everything else is the same.
export async function runtime(only) {
    // First: it can take half a minute, and esbuild ends when nothing answers it for that long.
    const modules = {}, number = only ? "0.0.0" : version();
    modules.host = await bundleFolder("features", `import { createHost } from "./kernel.mjs";`,
        `createHost(globalThis.__link, features, ${JSON.stringify({ features: contract.features.map(({ id, functions }) => ({ id, functions })), hooks: contract.hooks })});`,
        { target: "safari16" });
    modules.cinder = readFileSync(join(root, "js/cinder.js"), "utf8");
    await Promise.all(readdirSync(join(root, "js"), { recursive: true }).map(f => f.replaceAll("\\", "/")).filter(f => f.endsWith(".js") && f !== "cinder.js")
        .map(async f => { modules[f.slice(0, -3)] = await commonjs(readFileSync(join(root, "js", f), "utf8"), f); }));
    modules["cinder/version"] = await commonjs(`export const version = ${JSON.stringify(number)}; export const gitHash = "";`, "cinder/version.js");

    const wanted = only ?? folders, code = {};   // code: what needs.mjs reads
    await Promise.all(wanted.map(async folder => {
        const entry = INDEX.map(f => join(root, "plugins", folder, f)).find(existsSync);
        if (!entry) throw new Error(`no plugin ${folder}`);
        const { outputFiles } = await build({ ...pluginBuildOptions(root, entry, join(root, "out/unused.js")), format: "cjs", target: "safari16", write: false });
        const plain = await transform(outputFiles[0].text, { supported: { "template-literal": false }, charset: "utf8", legalComments: "none" });
        code[folder] = plain.code;
        modules[`plugin:${folder}`] = wrap(outputFiles[0].text);
    }));
    // The modules core/js.cpp imports at startup, before any plugin.
    const boot = [...(/const char\* boot = "(.*)";/.exec(readFileSync(join(root, "core/js.cpp"), "utf8"))?.[1] ?? "").matchAll(/import \\"([^"\\]+)\\"/g)].map(m => m[1]);
    if (!boot.length) throw new Error("could not read the boot imports in core/js.cpp");

    // What the settings show for a plugin comes from the plugin itself, once, here: a phone then
    // reads the list without running any plugin.
    const nothing = () => undefined;
    globalThis.__link = { info: { platform: "ios" }, system: [], send: nothing, log: (level, text) => { if (level === "error") throw new Error(text); }, source: n => modules[n],
        native: { now: Date.now, log: nothing, wake: nothing, settingsGen: () => 0, pluginEnabled: () => false, settingSet: () => true } };
    const phone = start({ boot, plugins: [] });
    const made = wanted.map(folder => {
        const before = phone.C.plugins.length;
        phone.load(`plugin:${folder}`);
        if (phone.C.plugins.length !== before + 1) throw new Error(`${folder} doesn't define one plugin`);
        return phone.C.plugins.at(-1);
    });
    const described = new Map(JSON.parse(phone.C.describe()).map(d => [d.name, d]));
    const { fields, menus, startsItself } = phone.C.host;
    const list = wanted.map((folder, i) => {
        const p = made[i], about = described.get(p.name), wrong = text => { throw new Error(`plugins/${folder}: ${text}`); };
        for (const [key, o] of Object.entries(p.settings?.def ?? {})) if (o.type === SELECT && !o.options?.length) wrong(`the setting "${key}" is a select without options: [{ label, value }]`);
        for (const c of Object.keys(p.choices ?? {})) if (!contract.choices[c]) wrong(`there is no choice "${c}" (docs/host-contract.md, "Choices")`);
        for (const f of p.requires ?? []) if (!ids.has(f)) wrong(`there is no feature "${f}" to require (docs/host-contract.md, "All features")`);
        const cpp = readdirSync(join(root, "plugins", folder)).some(f => f.endsWith(".cpp"));
        const guard = protects(p);
        if (!only) mayShip(p.name, guard?.words);
        // A file gets its name in its upload, whatever message.send does.
        const guarding = Object.keys(guard?.on ?? {}).filter(f => f !== "message.send" || !onlyFiles(guard.words));
        const needs = needsOf(p, code[folder], { fields, menus, startsItself, guarding, ...contract }, cpp, phone.host.insteadOfCpp(p.name));
        // Saves lists or data of its own, which stay when it is switched off. Its page says so.
        const keeps = p.keepsData || code[folder].includes('"@api/DataStore"')
            || Object.values(p.settings?.def ?? {}).some(d => d.type === CUSTOM) || undefined;
        // What is left out isn't shipped.
        const leftOut = isLeftOut(folder);
        if (leftOut) delete modules[`plugin:${folder}`];
        // What is in messages: whoever reads it says so, and the settings show it.
        const reads = p.readsMessages, found = READS.exec(code[folder])?.[1];
        if (reads !== undefined && typeof reads !== "boolean") wrong("readsMessages is true or false");
        if (!leftOut && !needs.needs.includes("cpp") && carries(p).length && reads !== true && !about.reads) wrong(`it changes whole messages (${carries(p)[0]}): add readsMessages: true to its definePlugin({ ... })`);
        if (found && reads === undefined && !about.reads) wrong(`it reads message contents (.${found}): add readsMessages: true to its definePlugin({ ... }), or readsMessages: false if that is something else`);
        return { folder, ...about, ...needs, protects: guard?.words, holds: guard?.on, leftOut, note: decided.notes[folder], keeps };
    });
    // Starts it all on a phone, whose engine has no import of its own.
    const { outputFiles } = await build({ stdin: { contents: `import { start } from "./phone.mjs"; globalThis.__start = start;`, resolveDir: here }, bundle: true, write: false, format: "iife", target: "safari16" });
    modules.start = outputFiles[0].text;
    return { modules, info: { boot, plugins: list, choices: contract.choices, names: Object.fromEntries([...contract.features, ...contract.closed].map(f => [f.id, f.name])),
        features: [...contract.features.map(f => f.id), ...Object.keys(contract.hooks).map(h => `hook.${h}`)] } };
}
