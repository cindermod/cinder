// A plugin's source for the tools that check and build it (check-plugin.mjs, cinder-plugin.mjs): where it
// starts, what it imports that Cinder doesn't have (all of it at once, each with what to do instead), and
// the module in one piece. Nothing of the plugin runs here.
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { builtinModules, SourceMap } from "node:module";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { build, transform } from "esbuild";
import { BOOT_IMPORTS, R } from "./core_facts.mjs";
import { pluginBuildOptions, vencordImports } from "./plugin_syntax.mjs";

// Where a Vencord plugin has its Node side.
const NATIVE_TS = ["native.ts", "native/index.ts"];
export const INDEX = ["index.tsx", "index.ts", "index.jsx", "index.js"];
const LOADERS = { ".ts": "ts", ".mts": "ts", ".cts": "ts", ".tsx": "tsx", ".js": "js", ".mjs": "js", ".cjs": "js", ".jsx": "jsx" };
const MAX_FILE = 256 * 1024, MAX_ALL = 4 * 1024 * 1024;

/** A mistake of whoever calls a tool or wrote the plugin: `message` is for them. */
export class Problem extends Error {
    constructor(code, message) { super(message); this.code = code; }
}

/** The plugin at a path, a folder with an index file or one file: { entry, root, name }. */
export function pluginAt(path) {
    let at, info;
    try { at = realpathSync(resolve(path)); info = statSync(at); } catch { throw new Problem("input", `There is no ${path}.`); }
    if (info.isDirectory()) {
        const index = INDEX.find(f => { try { return statSync(join(at, f)).isFile(); } catch { return false; } });
        if (!index) throw new Problem("input", `${path} has no index.ts, index.tsx, index.js or index.jsx, so there is no plugin in it.`);
        return { entry: join(at, index), root: at, name: basename(at) };
    }
    if (!info.isFile() || !Object.hasOwn(LOADERS, extname(at).toLowerCase())) throw new Problem("input", `${path} is no .ts, .tsx, .js or .jsx file, nor a folder with a plugin.`);
    const file = basename(at, extname(at));
    return { entry: at, root: dirname(at), name: file === "index" ? basename(dirname(at)) : file };
}

// ---- what Cinder has --------------------------------------------------------------------------------
const js = join(R, "js");
/** Cinder's modules, by the name a plugin imports them under. */
export const apiModules = new Map();
for (const name of readdirSync(js, { recursive: true })) {
    const id = name.replaceAll("\\", "/").replace(/\.js$/, "");
    if (name.endsWith(".js") && (id.startsWith("@") || id.startsWith("cinder/"))) apiModules.set(id, join(js, name));
}
const VERSION = 'export const version = "0.0.0-test", gitHash = "";';   // (tools/embed_js.py makes the real one)

let exportsMade;
/** What each of them exports: Map<module, string[]>. */
export function apiExports() {
    return exportsMade ??= (async () => {
        const { metafile } = await build({ absWorkingDir: js, entryPoints: [...apiModules.values()], outbase: js, outdir: "out", write: false, metafile: true, format: "esm", logLevel: "silent" });
        return new Map(Object.entries(metafile.outputs).map(([f, o]) => [f.replaceAll("\\", "/").replace(/^out\//, "").slice(0, -3), o.exports]));
    })();
}

// ---- what to use instead ----------------------------------------------------------------------------
// Of what Vencord plugins import and Cinder doesn't have. A line here is used only while that is so. The
// porting guide (docs/writing-plugins.md) has the longer answers.
const NO_CSS = "Phoenix has no CSS: give the elements a style prop";
const NO_WEB = "Phoenix has no webpack modules: use a store or a field of definePlugin instead";
const INSTEAD = {
    "@api/Themes": NO_CSS,
    "@api/MessagePopover": "add the button to the message's menu, with contextMenus: { message() {} } in definePlugin",
    "@api/HeaderBar": "Cinder has no buttons there. chatBarButton in definePlugin puts one next to the message box",
    "@api/NicknameIcons": "use renderMemberListDecorator or renderMessageDecoration in definePlugin",
    "@webpack/patcher": NO_WEB, "@webpack/types": NO_WEB,
    "@utils/dependencies": "nothing is downloaded at run time: npm install it, and it is bundled",
    "@vencord/types": "types come from @utils/types and @vencord/discord-types",
    "electron": "Phoenix is not Electron: openUrl from @utils/misc opens links, copyToClipboard from @utils/clipboard copies",
    "react": "hooks are in @webpack/common. Only types come from react (import type)", "react-dom": "Phoenix has no DOM",
    "@webpack/common/ReactDOM": "Phoenix has no DOM",
    "@webpack/common/Alerts": "ask with confirmAction from @utils/discord",
    "@components/PluginSettings/components": "import makeRange from @utils/types",
    "@webpack/common/useContext": "hand the value on as a prop", "@webpack/common/createContext": "hand the value on as a prop",
};
// Here and undefined, so a plugin loads and stops at the first use.
const EMPTY = { moment: 'run npm install moment in the plugin\'s folder and import it from "moment", or use DateUtils or Timestamp from @webpack/common' };
const NODE = "Plugins don't run in Node: use fetch, DataStore from @api/DataStore and the other modules of Cinder";

function instead(id) {
    if (Object.hasOwn(INSTEAD, id)) return INSTEAD[id];
    if (id.startsWith("node:") || builtinModules.includes(id)) return NODE;
    if (/^@?plugins(\/|$)|^\.\.\/_/.test(id)) return "only files of plugins that come with Cinder are there: plugins.<Name> from @api/PluginManager is that plugin's object";
    return undefined;
}

// Two names that are one slip apart.
function near(a, b) {
    a = a.toLowerCase(); b = b.toLowerCase();
    if (Math.abs(a.length - b.length) > 2 || Math.min(a.length, b.length) < 4) return false;
    let row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
        const next = [i];
        for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] !== b[j - 1]));
        row = next;
    }
    return row.at(-1) <= 2;
}
const sentence = s => s[0].toUpperCase() + s.slice(1) + ".";

function missingModule(id) {
    const words = instead(id);
    if (!/^@(api|utils|shared|components|webpack|vencord)(\/|$)|^cinder\//.test(id))
        return `There is no module "${id}".` + (words ? ` ${sentence(words)}` : /^[.\/]/.test(id) ? "" : " If it is from npm, install it in the plugin's folder.");
    const like = [...apiModules.keys()].find(m => near(m, id));
    return `Cinder has no module "${id}".` + (words ? ` ${sentence(words)}` : like ? ` Did you mean "${like}"?` : "");
}
async function missingExport(id, name) {
    const all = await apiExports();
    const words = INSTEAD[`${id}/${name}`];
    const from = [...all].filter(([m, names]) => m !== id && names.includes(name) && name !== "default").map(([m]) => m)
        .sort((a, b) => a.startsWith("cinder/") - b.startsWith("cinder/"))[0];
    const like = (all.get(id) ?? []).find(n => near(n, name));
    return `"${id}" has no ${name}.` + (words ? ` ${sentence(words)}` : from ? ` Import it from "${from}".` : like ? ` Did you mean ${like}?` : "");
}

// ---- the bundle -------------------------------------------------------------------------------------
const place = (root, l) => l?.file ? `${relative(root, resolve(root, l.file.replace(/^[\w-]+:/, ""))).replaceAll("\\", "/")}:${l.line}: ` : "";

/**
 * Reads the whole plugin and finds what is wrong with its imports and its syntax, every one of them:
 * { problems: [{ code, message }], notes, files, code, map, plain }. notes: like problems, but about what does nothing
 * here and stops nothing. code: one script with Cinder's modules in it, for the simulated hosts; plain: the plugin's own files as one module, for the hints.
 * confine: files may come only from the plugin's own folder (somebody else's plugin is checked, and it
 * must not get hold of other files here).
 */
export async function readPlugin({ entry, root }, { confine = false } = {}) {
    const P = pluginBuildOptions(R, "", "");
    const { jsx, jsxFactory, jsxFragment, supported, target, tsconfigRaw, mainFields, define } = P;
    const problems = new Map(), notes = new Map(), files = new Set();
    let bytes = 0;
    const problem = (code, message) => problems.set(message, { code, message });
    const within = file => [root, join(R, "plugins"), join(R, "tools", "node_modules")].some(d => { const r = relative(d, file); return r && !r.startsWith(".." + sep) && r !== ".." && !isAbsolute(r); });
    // esbuild tells a resolver which file imports, not in which line.
    const where = (path, file) => {
        const line = readFileSync(file, "utf8").split("\n").findIndex(l => l.includes(`"${path}"`) || l.includes(`'${path}'`));
        return place(root, { file, line: line + 1 });
    };
    const missing = (path, importer) => { problem("import", where(path, importer) + missingModule(path)); return { path, namespace: "missing" }; };
    const outside = (path, importer) => { problem("import", `${where(path, importer)}"${path}" is outside the plugin's folder.`); return { path, namespace: "missing" }; };
    const real = path => { try { return realpathSync(path); } catch { return path; } };
    // What the build makes itself (tools/plugin_syntax.mjs vencordImports, which comes next), looked at first.
    const generated = {
        name: "cinder-plugin-generated",
        setup(b) {
            b.onResolve({ filter: /\.css(\?.*)?$/ }, ({ path, importer }) => {
                const message = `${where(path, importer)}"${path}" is left out. ${NO_CSS}.`;
                notes.set(message, { code: "css", message });
                return undefined;
            });
            b.onResolve({ filter: /^file:\/\// }, ({ path, importer }) => {
                const file = real(resolve(dirname(importer), path.slice("file://".length).split("?")[0]));
                if (confine && !within(file)) return outside(path, importer);
                try { if (statSync(file).isFile()) return undefined; } catch { }
                return missing(path, importer);
            });
            b.onResolve({ filter: /^@plugins\// }, async ({ path, importer, kind }) => {
                const found = await b.resolve("./" + path.slice("@plugins/".length), { resolveDir: join(R, "plugins"), kind, pluginData: "asked" });
                return found.errors.length ? missing(path, importer) : within(found.path) ? { path: found.path } : outside(path, importer);
            });
        },
    };
    const pluginFiles = (embed, lower) => ({
        name: "cinder-plugin-files",
        setup(b) {
            b.onResolve({ filter: /.*/ }, async ({ path, importer, namespace, kind, resolveDir, pluginData }) => {
                if (kind === "entry-point" || pluginData === "asked") return undefined;
                const id = path.replace(/\.js$/, "");
                if (namespace === "api" || apiModules.has(id) || id === "cinder/version") return embed ? { path: id, namespace: "api" } : { path: id, external: true };
                if (path === entry) return { path: entry };
                if (instead(path) || path.startsWith("~")) return missing(path, importer);
                const found = await b.resolve(path, { importer, namespace, kind, resolveDir, pluginData: "asked" });
                if (found.errors.length || found.external) return missing(path, importer);
                return confine && !within(real(found.path)) ? outside(path, importer) : found;
            });
            b.onLoad({ filter: /.*/, namespace: "missing" }, () => ({ contents: "module.exports = {};", loader: "js" }));
            b.onLoad({ filter: /.*/, namespace: "api" }, ({ path }) => ({ contents: path === "cinder/version" ? VERSION : readFileSync(apiModules.get(path), "utf8") }));
            b.onLoad({ filter: /\.([cm]?[jt]s|[jt]sx|json)$/, namespace: "file" }, async ({ path }) => {
                const contents = readFileSync(path, "utf8"), own = !path.split(sep).includes("node_modules");
                files.add(path);
                if ((bytes += contents.length) > MAX_ALL || own && contents.length > MAX_FILE) throw new Problem("input", "The plugin is too big to check: at most 256 KiB for a file and 4 MiB for all.");
                const loader = LOADERS[extname(path).toLowerCase()];
                if (!lower || !loader) return { contents, loader: loader ?? "json" };
                // esbuild's `supported` is for a whole bundle, and Cinder's own modules keep their async (tools/plugin_syntax.mjs).
                const made = await transform(contents, { loader, jsx, jsxFactory, jsxFragment, supported, target, tsconfigRaw, define, legalComments: "none", sourcefile: path, sourcemap: "inline", logLevel: "silent" })
                    .catch(e => ({ errors: e.errors }));
                return made.errors ? { errors: made.errors } : { contents: made.code, loader: "js" };
            });
        },
    });
    const plugins = (embed, lower) => [generated, vencordImports(R, entry), pluginFiles(embed, lower)];
    const common = { bundle: true, write: false, absWorkingDir: root, platform: "neutral", mainFields, target, tsconfigRaw, nodePaths: [join(R, "tools", "node_modules")], outfile: join(root, "plugin.js"), logLevel: "silent", logLimit: 0 };
    async function run(options) {
        try { return (await build({ ...common, ...options })).outputFiles; }
        catch (e) {
            if (!Array.isArray(e.errors)) throw e;
            for (const { text, location, detail } of e.errors) {
                const [, id, name] = /^No matching export in "api:(.+?)" for import "(.+?)"/.exec(text) ?? [];
                if (id) problem("import", place(root, location) + await missingExport(id, name));
                else if (detail instanceof Problem) problem(detail.code, detail.message);
                else problem("compile", place(root, location) + text);
            }
            return [];
        }
    }
    const [map, code] = await run({
        stdin: { contents: [...BOOT_IMPORTS, entry].map(m => `import ${JSON.stringify(m)};`).join("\n"), resolveDir: root },
        format: "iife", sourcemap: "external", plugins: plugins(true, true),
    });
    // Without problems only: the hints are about a plugin that can run.
    const [plain] = problems.size ? [] : await run({ entryPoints: [entry], format: "esm", target: "esnext", jsx, jsxFactory, jsxFragment, define, plugins: plugins(false, false) });
    const taken = [...(plain?.text ?? "").matchAll(/^import \{([^}]*)\} from "@webpack\/common";/gm)].flatMap(m => m[1].split(",").map(n => n.trim().split(" ")[0]));
    for (const name of new Set(taken)) if (Object.hasOwn(EMPTY, name)) notes.set(name, { code: "undefined-export", message: `"@webpack/common" has no ${name}: it is undefined. ${sentence(EMPTY[name])}` });
    if (INDEX.includes(basename(entry)) && NATIVE_TS.some(f => existsSync(join(root, f)))) notes.set("native", { code: "native", message: `native.ts is left out, and its functions are undefined. ${NODE}.` });
    const line = m => +/^\S+?:(\d+): /.exec(m)?.[1] || 0, file = m => /^(\S+?):\d+: /.exec(m)?.[1] ?? "";
    const inOrder = [...problems.values()].sort(({ message: a }, { message: b }) => file(a) < file(b) ? -1 : file(a) > file(b) ? 1 : line(a) - line(b));
    return { problems: inOrder, notes: [...notes.values()], files: [...files], code: code?.text, map: map?.text, plain: plain?.text };
}

/** Where a line and column of a bundle are in the plugin's source: "index.tsx:12", or undefined for Cinder's own code. from: the bundle's folder. */
export function sourcePlace(map, root, from = root) {
    const read = new SourceMap(typeof map === "string" ? JSON.parse(map) : map);
    return (line, column) => {
        const at = read.findOrigin(line, column);
        if (!at?.fileName || /^\w[\w-]+:/.test(at.fileName)) return undefined;
        const file = relative(root, resolve(from, at.fileName)).replaceAll("\\", "/");
        return file.startsWith("..") || file.includes("node_modules/") ? undefined : `${file}:${at.lineNumber}`;
    };
}
