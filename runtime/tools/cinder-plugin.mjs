#!/usr/bin/env node
// For whoever writes a plugin of their own, in any folder: TypeScript or JavaScript, in as many files as they like.
//   node runtime/tools/cinder-plugin.mjs new <Name> [--dir FOLDER] [--author NAME]   start one
//   node runtime/tools/cinder-plugin.mjs dev [FOLDER]                                 build it into Discord at each save
//   node runtime/tools/cinder-plugin.mjs check [FOLDER]                               types, imports, simulated hosts
//   node runtime/tools/cinder-plugin.mjs build [FOLDER] [--out FILE]                  one file to give to others
// `npm link` in runtime/tools makes it the command cinder-plugin. tools/pack_cli.mjs makes an npm package of it.
import { spawn } from "node:child_process";
import { chmodSync, closeSync, existsSync, fstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const USAGE = `Usage: cinder-plugin <command>
  new <Name> [--dir FOLDER] [--author NAME]   make a folder with a plugin that works
  dev [FOLDER] [--data FOLDER] [--force]      build it into Discord each time you save, and show its errors
  check [FOLDER] [--json] [--no-types]        check types and imports, and start it on simulated hosts
  build [FOLDER] [--out FILE]                 make one file of it (dist/<name>.js) to give to others
FOLDER is where the plugin's index.ts, .tsx, .js or .jsx is; without it, the folder you are in.`;

const major = Number(process.versions.node.split(".")[0]);
if (major < 24) {
    process.stderr.write(`cinder-plugin needs Node 24 or newer (26 is best). This is ${process.version}.\n`);
    process.exit(2);
}
// (after the check: an older Node would fail in there with something harder to read)
const { build, context } = await import("esbuild");
const { checkPlugin, reportText } = await import("./check-plugin.mjs");
const { R } = await import("./core_facts.mjs");
const { pluginAt, Problem, readPlugin, sourcePlace } = await import("./plugin_bundle.mjs");
const { pluginBuildOptions } = await import("./plugin_syntax.mjs");

const say = text => process.stdout.write(text + "\n");
const json = value => JSON.stringify(value, null, 4) + "\n";
const camel = name => name[0].toLowerCase() + name.slice(1);
// A path as somebody would type it.
const short = path => { const r = relative(process.cwd(), path); return !r ? "." : r.startsWith("..") ? path : r; };
const quote = path => /^[\w./:\\~-]+$/.test(path) ? path : JSON.stringify(path);

// ---- types ------------------------------------------------------------------------------------------
// The plugin's tsconfig.json extends .cinder/tsconfig.json, which leads to Cinder's declarations on this
// computer. Every command writes it again, so the plugin's own files have no path of anybody's in them.
const TYPES = join(R, "types", "tsconfig.json").replaceAll("\\", "/");
const TSCONFIG = { extends: "./.cinder/tsconfig.json", include: ["**/*.ts", "**/*.tsx"], exclude: ["dist", "node_modules"] };

function linkTypes(root) {
    const dir = join(root, ".cinder"), file = join(dir, "tsconfig.json"), text = json({ extends: TYPES });
    try { if (readFileSync(file, "utf8") === text) return; } catch { }
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, ".gitignore"), "*\n");
    writeFileSync(file, text);
}
const ownConfig = root => { try { return readFileSync(join(root, "tsconfig.json"), "utf8").includes(".cinder/tsconfig.json"); } catch { return false; } };

// Runs tsc: resolves to its lines, [] when all is well, or null when there is nothing to check.
function typeErrors(plugin, signal) {
    const { root, entry } = plugin;
    if (!/\.tsx?$/.test(entry)) return Promise.resolve(null);
    let project = join(root, "tsconfig.json"), made;
    if (ownConfig(root)) linkTypes(root);
    else {
        // A plugin without one, or with one that knows nothing of Cinder: checked with Cinder's, and nothing is written there.
        made = mkdtempSync(join(tmpdir(), "cinder-plugin-"));
        project = join(made, "tsconfig.json");
        writeFileSync(project, json({ extends: TYPES, files: [join(R, "types", "globals.d.ts"), entry] }));
    }
    const require = createRequire(import.meta.url);
    const tsc = join(dirname(require.resolve("typescript/package.json")), "bin", "tsc");
    return new Promise((done, fail) => {
        const child = spawn(process.execPath, [tsc, "--noEmit", "--pretty", "false", "-p", project], { cwd: root, stdio: ["ignore", "pipe", "pipe"], signal });
        let out = "";
        child.stdout.on("data", d => { out += d; });
        child.stderr.on("data", d => { out += d; });
        child.on("error", fail);
        // (native.ts never runs here: readPlugin says so, and what Node lacks in it helps nobody)
        child.on("close", code => done(code === 0 ? [] : without(out.trim().split(/\r?\n/), first => /^native[/.]/.test(first))));
    }).finally(() => { if (made) rmSync(made, { recursive: true, force: true }); });
}
// tsc's lines without the errors (each with its indented lines) that `drop` says yes to.
function without(lines, drop) {
    let dropped = false;
    return lines.filter(l => !(dropped = /^\s/.test(l) ? dropped : drop(l)));
}
// Whether [import] says it already, there with what to use instead.
const saidBetter = problems => first => {
    const [, module, name] = /error TS(?:2307|2305|2724): (?:Cannot find module '([^']+)'|.*? has no exported member(?: named)? '([^']+)')/.exec(first) ?? [];
    return problems.some(p => p.code === "import" && (module ? p.message.includes(`module "${module}"`) : name && p.message.includes(` has no ${name}.`)));
};
const errorCount = lines => { const n = lines.filter(l => /^\S.*error TS\d+/.test(l)).length || 1; return `${n} type error${n === 1 ? "" : "s"}`; };

// ---- new --------------------------------------------------------------------------------------------
const starter = (name, author) => `import { definePluginSettings } from "@api/Settings";
import definePlugin, { OptionType } from "@utils/types";
import { showToast, Toasts } from "@webpack/common";

const settings = definePluginSettings({
    greeting: {
        type: OptionType.STRING,
        description: "What it says when it starts",
        default: "Hello from ${name}!",
    },
});

export default definePlugin({
    name: "${name}",
    description: "Says hello when it starts.",
    authors: [{ name: ${JSON.stringify(author)}, id: 0n }],
    // What it sends where, keeps or shows, and what weakens a protection: a sentence each, shown on its page.
    privacy: [],
    security: [],
    requires: ["toast"],   // what it can't do without: where a system has no toasts, Cinder says so on its page
    settings,

    start() {
        showToast(settings.store.greeting, Toasts.Type.SUCCESS);
    },

    // Whatever start() adds, take it away here. Cinder does it for timers and for the fields of definePlugin.
    stop() { },
});
`;

function newPlugin([name, ...more], { dir, author = "You" }) {
    if (!name || more.length || !/^[A-Z][A-Za-z0-9]*$/.test(name))
        throw new Problem("usage", "Give the plugin a name in PascalCase, letters and digits: cinder-plugin new ShowMeTheTime");
    const root = resolve(dir ?? camel(name));
    if (existsSync(root) && readdirSync(root).length) throw new Problem("input", `${short(root)} exists already and is not empty.`);
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "index.tsx"), starter(name, author));
    writeFileSync(join(root, "tsconfig.json"), json(TSCONFIG));
    writeFileSync(join(root, ".gitignore"), "dist/\nnode_modules/\n");
    linkTypes(root);
    say(`Made ${short(root)}/index.tsx. Next:
  ${command()} dev ${quote(short(root))}
and leave it running. It says how to start Discord.`);
}
const command = () => basename(process.argv[1] ?? "") === "cinder-plugin.mjs" ? `node ${quote(short(process.argv[1]))}` : "cinder-plugin";

// ---- build ------------------------------------------------------------------------------------------
const MARK = "// Made by cinder-plugin from its source: change that, not this file.";
const options = (plugin, outfile) => ({
    ...pluginBuildOptions(R, plugin.entry, outfile), absWorkingDir: plugin.root, banner: { js: MARK }, legalComments: "eof", logLevel: "silent",
});
const list = problems => problems.map(p => "  " + p.message).join("\n");

// In one step, so that Discord never reads half a file.
function writeWhole(file, text) {
    const temp = `${file}.${process.pid}.tmp`;
    try {
        writeFileSync(temp, text, { mode: 0o600 });
        renameSync(temp, file);
    } catch (e) { rmSync(temp, { force: true }); throw e; }
}

async function buildPlugin(plugin, { out }) {
    const file = out ? resolve(out) : join(plugin.root, "dist", `${plugin.name}.js`);
    if (existsSync(file) && realpathSync(file) === plugin.entry) throw new Problem("input", `${short(file)} is the plugin's source. Choose another --out.`);
    const { problems, notes } = await readPlugin(plugin);
    if (problems.length) throw new Problem("build", `${short(plugin.entry)} can't be built:\n${list(problems)}`);
    const { outputFiles } = await build({ ...options(plugin, file), write: false });
    mkdirSync(dirname(file), { recursive: true });
    writeWhole(file, outputFiles[0].contents);
    chmodSync(file, 0o644);   // (to give away: unlike the one that dev writes)
    say(`Made ${short(file)} (${(outputFiles[0].contents.length / 1024).toFixed(1)} KiB).`);
    if (notes.length) say(list(notes));
    if (existsSync(join(plugin.root, "native.cpp"))) say("native.cpp is not in it: only a plugin that is built into Cinder can have C++.");
}

// ---- check ------------------------------------------------------------------------------------------
async function check(plugin, { json: asJson, "no-types": noTypes }) {
    const all = noTypes ? null : await typeErrors(plugin);
    const result = await checkPlugin(plugin);
    const types = all && without(all, saidBetter(result.diagnostics));
    const ok = result.ok && !types?.length;
    if (asJson) say(JSON.stringify({ ok, types: types ?? [], diagnostics: result.diagnostics, profiles: result.profiles }));
    else {
        say(!types ? "Types: not checked." : types.length ? `${errorCount(types)}:\n${types.map(l => "  " + l).join("\n")}\n` : all.length ? "Types: only the imports below." : "Types: no errors.");
        say(reportText(result));
        say(ok ? "\nOK" : "\nNot OK yet: see above.");
    }
    process.exitCode = ok ? 0 : 1;
}

// ---- dev --------------------------------------------------------------------------------------------
/** Cinder's data folder, as the core finds it (platform/<system>/platform_*: data_dir). */
export function dataFolder(env = process.env, platform = process.platform, home = homedir()) {
    if (env.CINDER_DATA_DIR) return env.CINDER_DATA_DIR;
    if (platform === "win32") return join(env.LOCALAPPDATA || join(home, "AppData", "Local"), "Cinder");
    if (platform === "darwin") return join(home, "Library", "Application Support", "Cinder");
    return join(env.XDG_DATA_HOME || join(home, ".local", "share"), "cinder");
}

/**
 * Reads plugin-dev.log (core/js.cpp dev_log) as it grows and gives on what is about one plugin.
 * key: its file as the core names it, "<folder>/index.js"; tell(text, isError).
 */
export function devLog({ file, key, name, placeOf, tell }) {
    let at = 0, inode, rest = Buffer.alloc(0), number, names = new Set(name ? [name] : []), ours = false, started = false;
    const cut = text => text.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, " ");
    // "user plugin 3 of 5:12:7" -> "index.tsx:4"
    const inSource = text => !number ? text : text.split(number + ":").map((part, i) => {
        const m = i && /^(\d+)(?::(\d+))?/.exec(part);
        if (!m) return i ? `${key}:${part}` : part;
        const place = placeOf()?.(+m[1], +(m[2] ?? 1));
        return (place ?? `${key}:${m[0]}`) + part.slice(m[0].length);
    }).join("").replaceAll(number, name ?? key);
    // An async function is built as a generator with a few helpers (tools/plugin_syntax.mjs): nobody wrote those.
    const helper = line => {
        const at = /^\s+at (?:next|apply|fulfilled|rejected|step|Promise|__async|<anonymous>) \((.*)\)$/.exec(line)?.[1];
        return at === "native" || at?.startsWith(number + ":") && placeOf() && !placeOf()(...at.slice(number.length + 1).split(":").map(Number));
    };
    // Below the plugin's own code a stack only has Cinder's.
    const ownStack = text => {
        const lines = text.split("\n").filter(l => !number || !helper(l));
        while (lines.length > 1 && /^\s+at /.test(lines.at(-1)) && !lines.at(-1).includes(number)) lines.pop();
        return lines.join("\n");
    };
    const mine = text => number && new RegExp(`${number}(?!\\d)`).test(text) || [...names].some(n => text.startsWith(`[${n}] `));

    function entry(text, old) {
        const [, level, words] = /^(\S+) ([^]*)$/.exec(text) ?? [];
        if (!level) return;
        if (level === "load") {
            const [, n, k] = /^(user plugin \d+ of \d+) is ([^]*)$/.exec(words) ?? [];
            if (n === number && k !== key) number = undefined;   // (a file was added or removed: they count anew)
            ours = k === key;
            if (ours) number = n;
            return;
        }
        if (level === "reloaded") {
            const n = words.replace(/ \(its settings changed[^]*$/, "");
            if (ours) names.add(n);
            if (names.has(n) && !old) tell(`Discord runs the new version.${words.length > n.length ? " Its settings changed: restart Discord to see them on its page." : ""}`);
            ours = false;
            return;
        }
        if (level === "failed") {
            if (words === number && !old) tell("Discord could not load it.", true);
            return;
        }
        const [, starting] = /^plugin (.*) started$/.exec(words) ?? [];
        if (starting !== undefined) { if (names.has(starting) && !old) tell("It started in Discord."); return; }
        if (!old && mine(words)) tell(`${level === "log" ? "" : level + ": "}${inSource(ownStack(words))}`, level === "error");
    }

    /** Reads what is new. True when there was something. */
    return function poll() {
        let fd;
        try { fd = openSync(file, "r"); } catch { started = true; return false; }
        try {
            const { size, ino } = fstatSync(fd), old = !started;   // what was there before `dev` only says which number it has
            started = true;
            if (ino !== inode || size < at) { at = 0; rest = Buffer.alloc(0); inode = ino; number = undefined; ours = false; }
            if (size === at) return false;
            const more = Buffer.alloc(size - at);
            const n = readSync(fd, more, 0, more.length, at);
            at += n;
            rest = Buffer.concat([rest, more.subarray(0, n)]);
            // An entry ends where a line starts without a space; the last one ends with the file's last newline.
            const end = rest.lastIndexOf(10) + 1;
            const text = rest.subarray(0, end).toString("utf8");
            rest = rest.subarray(end);
            for (const e of text.split(/\n(?! )/)) if (e) entry(cut(e.trimEnd()), old);
            return n > 0;
        } finally { closeSync(fd); }
    };
}

function devFile(plugin, { data, force }) {
    const folder = resolve(data ?? dataFolder());
    if (!existsSync(folder)) throw new Problem("input", `There is no ${folder}, where Cinder keeps its files. Start Discord with Cinder once, or give the folder with --data.`);
    const name = plugin.name.replace(/[^\w.-]/g, "_").replace(/^\./, "_");
    const file = join(folder, "userplugins", name, "index.js");
    if (existsSync(file)) {
        if (realpathSync(file) === plugin.entry) throw new Problem("input", `${file} is the plugin's source. Move the folder out of userplugins first.`);
        if (!force && !readFileSync(file, "utf8").startsWith(MARK)) throw new Problem("input", `${file} is there already and cinder-plugin didn't make it. --force replaces it.`);
    }
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    return { file, folder, key: `${name}/index.js` };
}

async function dev(plugin, flags) {
    const { file, folder, key } = devFile(plugin, flags);
    if (/\.tsx?$/.test(plugin.entry)) {
        if (!existsSync(join(plugin.root, "tsconfig.json"))) {
            writeFileSync(join(plugin.root, "tsconfig.json"), json(TSCONFIG));
            say("Made tsconfig.json, so that your editor knows Cinder's modules.");
        }
        if (ownConfig(plugin.root)) linkTypes(plugin.root);
    }
    const now = () => new Date().toTimeString().slice(0, 8);
    const tell = text => say(`${now()} ${text}`);
    const name = /\bdefinePlugin\b[^(]*\([^]*?\bname:\s*(["'`])([^"'`\n]+)\1/.exec(readFileSync(plugin.entry, "utf8"))?.[2];
    let placeOf, written = false, types;
    const poll = devLog({ file: join(folder, "plugin-dev.log"), key, name, placeOf: () => placeOf, tell });

    async function checkTypes() {
        types?.abort();
        const mine = types = new AbortController();
        try {
            const errors = await typeErrors(plugin, mine.signal);
            if (!mine.signal.aborted && errors?.length) tell(`${errorCount(errors)} (it runs all the same):\n${errors.map(l => "  " + l).join("\n")}`);
        } catch (e) { if (e.name !== "AbortError") tell(`The types could not be checked: ${e.message}`); }
    }
    async function built({ errors, outputFiles }) {
        // esbuild leaves Cinder's modules to Discord, so whether they have what is imported is asked here.
        const { problems, notes } = await readPlugin(plugin);
        if (problems.length || errors.length) return tell(`Not built${written ? ", so Discord keeps the last version" : ""}:\n${problems.length ? list(problems) : errors.map(e => "  " + e.text).join("\n")}`);
        const code = outputFiles.find(f => f.path.endsWith(".js")), map = outputFiles.find(f => f.path.endsWith(".map"));
        let same = false;
        try { same = readFileSync(file, "utf8") === code.text; } catch { }
        if (!same) writeWhole(file, code.contents);
        placeOf = sourcePlace(map.text, plugin.root, dirname(file));
        tell((same && !written ? "Built. Discord's copy was up to date." : "Built.") + (notes.length && !written ? "\n" + list(notes) : ""));
        written = true;
        void checkTypes();
    }
    say(`Building ${short(plugin.root)} into ${file} each time you save. Ctrl+C ends it.
For Discord to take changes while it runs, quit it and start it with
  ${process.platform === "win32" ? "set CINDER_PLUGIN_DEV=1 and then Cinder from the same window" : "CINDER_PLUGIN_DEV=1 cinder"}
The first time, allow the plugin when Cinder asks. If it is off then, switch it on in Cinder's list of plugins.\n`);
    poll();
    const made = options(plugin, file);
    const watching = await context({
        ...made, write: false, sourcemap: "external",
        plugins: [...made.plugins, { name: "cinder-plugin-dev", setup(b) { b.onEnd(r => built(r).catch(e => tell(`Not built: ${e.message}`))); } }],
    });
    await watching.watch();
    const timer = setInterval(poll, 250);
    const end = async () => {
        clearInterval(timer);
        types?.abort();
        await watching.dispose();
        say(`\nThe plugin stays in Discord. To take it out, delete ${dirname(file)}`);
        process.exit(0);
    };
    process.on("SIGINT", end);
    process.on("SIGTERM", end);
}

// ---- the command line -------------------------------------------------------------------------------
const COMMANDS = {
    new: { flags: { dir: { type: "string" }, author: { type: "string" } }, run: newPlugin },
    dev: { flags: { data: { type: "string" }, force: { type: "boolean" } }, run: dev },
    check: { flags: { json: { type: "boolean" }, "no-types": { type: "boolean" } }, run: check },
    build: { flags: { out: { type: "string" } }, run: buildPlugin },
};

async function main([name, ...args]) {
    if (!name || ["help", "-h", "--help"].includes(name) || args.includes("--help")) return say(USAGE);
    const wanted = Object.hasOwn(COMMANDS, name) && COMMANDS[name];
    if (!wanted) throw new Problem("usage", `There is no command "${name}".\n${USAGE}`);
    let read;
    try { read = parseArgs({ args, options: wanted.flags, allowPositionals: true }); } catch (e) { throw new Problem("usage", `${e.message}\n${USAGE}`); }
    if (name === "new") return newPlugin(read.positionals, read.values);
    if (read.positionals.length > 1) throw new Problem("usage", USAGE);
    await wanted.run(pluginAt(read.positionals[0] ?? "."), read.values);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
    try { await main(process.argv.slice(2)); } catch (e) {
        if (!(e instanceof Problem)) throw e;
        process.stderr.write(e.message + "\n");
        process.exitCode = e.code === "build" ? 1 : 2;
    }
}
