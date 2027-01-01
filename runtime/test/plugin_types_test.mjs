// The types in types/ and the modules in js/ have the same names: what a module exports has a type, and nothing has a type
// that no module exports. Enums also have the same values. What the types say about them is checked by the type check
// (tools/lint.py: every plugin, and test/types/).
import fs from "node:fs";
import path from "node:path";
import { BOOT_IMPORTS, FOR_PLUGINS, R, bootCinder, bundle, check, done, ok } from "./harness.mjs";

// Cinder's own inner parts, which are nothing for a plugin: they have no types on purpose.
const WITHOUT = new Set(`
cinder/collate cinder/commonComponents cinder/commonForPlugins cinder/commonHelpers cinder/credits cinder/fallbackNames cinder/localActivity cinder/lookups cinder/moreStores cinder/offNotice cinder/proto cinder/safeMode cinder/styleSheet cinder/url cinder/userplugins cinder/vencordGlobals cinder/vencordImport cinder/webpackForPlugins cinder/welcome
`.trim().split(/\s+/));
// Types without a module in js/: the build makes cinder/version, and @vencord/discord-types is the enums and the shapes of
// Discord's objects, which are no code.
const ONLY_TYPES = new Set(["cinder/version", "@vencord/discord-types", "@vencord/discord-types/fluxEvents"]);

const names = (folder, ending) => fs.readdirSync(path.join(R, folder), { recursive: true }).map(f => f.replaceAll("\\", "/"))
    .filter(f => f.endsWith(ending) && f.includes("/") || f === `@webpack${ending}`).map(f => f.slice(0, -ending.length)).sort();
const modules = names("js", ".js");
const typed = names("types", ".d.ts").map(n => modules.includes(n) ? n : n.replace(/\/index$/, ""));

// What a .d.ts exports, by reading our own way of writing it. A line that begins with "export" and isn't understood is an error.
function exportsOf(file) {
    const values = new Map(), strange = [], written = fs.readFileSync(file, "utf8").replaceAll("\r\n", "\n");
    const text = written.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    const parts = text.split(/^(?=export\b)/m).filter(part => part.startsWith("export"));
    for (const part of parts) {
        const line = part.split("\n")[0];
        let m;
        // "export type { … }" and "export namespace" (the parts of a component, like TabBar.Item) add no name of their own
        if (/^export (type|interface|namespace) /.test(part) || /^export \* from "\.\/(enums|fluxEvents)";/.test(part)) continue;
        if ((m = /^export \* from "\.\/([\w/]+)";/.exec(part))) for (const [n, v] of exportsOf(path.join(path.dirname(file), `${m[1]}.d.ts`)).values) { if (n !== "default") values.set(n, v); }
        else if ((m = /^export \* as (\w+) from "[^"]+";/.exec(part))) values.set(m[1], null);
        else if (/^export default\b/.test(part)) values.set("default", null);
        else if ((m = /^export (?:declare )?enum (\w+) \{([^}]*)\}/.exec(part)))
            values.set(m[1], Object.fromEntries([...m[2].matchAll(/^\s*(?:(\w+)|"([^"]+)") = ("[^"]*"|-?\d+),?/gm), ...m[2].matchAll(/(?<=[{,] )(\w+)() = ("[^"]*"|-?\d+)/g)].map(e => [e[1] ?? e[2], JSON.parse(e[3])])));
        else if ((m = /^export (?:declare )?(?:const|let|function|class) (\w+)/.exec(part))) values.set(m[1], null);
        else if ((m = /^export \{([^}]*)\}(?: from "[^"]+")?;/.exec(part))) for (const n of m[1].split(",")) { if (n.trim()) values.set(n.trim().split(/ as /).pop(), null); }
        else strange.push(line);
    }
    // What only Vencord has: a line that tells people so.
    const gone = [...written.matchAll(/^\/\*\* @deprecated Not on Cinder\.[^*]*\*\/\nexport const (\w+): never;/gm)].map(m => m[1]);
    for (const n of gone) values.delete(n);
    return { values, strange, gone };
}

const missing = modules.filter(m => !typed.includes(m));
check("modules without types: all of them are on the list", missing.filter(m => !WITHOUT.has(m)), []);
check("the list of modules without types is up to date (it only gets shorter)", [...WITHOUT].filter(m => !missing.includes(m)), []);
check("types of modules that are not there", typed.filter(t => !modules.includes(t) && !ONLY_TYPES.has(t)), []);

bootCinder();
const features = /export type HostFeature = ([^;]*);/.exec(fs.readFileSync(path.join(R, "types/@utils/types.d.ts"), "utf8"))[1];
check("HostFeature names what js/cinder.js has", [...features.matchAll(/"([^"]+)"/g)].map(m => m[1]).sort(), globalThis.__cinder.host.features().sort());
const both = modules.filter(m => typed.includes(m));
// (the types are the same for everybody, so they have what the user's own plugins get)
const real = await bundle(both.map(m => `js/${FOR_PLUGINS[m] ?? m}.js`), { imports: BOOT_IMPORTS });
ok("there is something to compare", both.length > 20);
for (const [i, name] of both.entries()) {
    const { values, strange, gone } = exportsOf(path.join(R, "types", `${name}.d.ts`));
    check(`${name}: every export is understood`, strange, []);
    const there = Object.keys(real[i]).sort(), said = [...values.keys()].sort();
    check(`${name}: "Not on Cinder" stands at nothing that is there`, gone.filter(n => there.includes(n)), []);
    check(`${name}: exported, but without a type`, there.filter(n => !said.includes(n)), []);
    check(`${name}: has a type, but isn't exported`, said.filter(n => !there.includes(n)), []);
    for (const [n, want] of values) {
        if (!want) continue;
        const entries = Object.entries(real[i][n] ?? {}).filter(([k]) => !/^-?\d+$/.test(k)).sort();
        check(`${name}: ${n} has the same values`, Object.entries(want).sort(), entries);
    }
}

done();
