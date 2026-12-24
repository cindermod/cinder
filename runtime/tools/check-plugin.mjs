// Checks a plugin without Discord: what it imports, hints about its code, and how it starts on simulated hosts.
//   node runtime/tools/check-plugin.mjs [--json] PATH
// PATH: the plugin's folder, or its file. cinder-plugin.mjs check does this and the types.
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { NATIVE_NAMES } from "./core_facts.mjs";
import { diagnose, missingNotes } from "./check-plugin/diagnostics.mjs";
import { profiles } from "./check-plugin/profiles.mjs";
import { pluginAt, Problem, readPlugin, sourcePlace } from "./plugin_bundle.mjs";

const usage = "Usage: node runtime/tools/check-plugin.mjs [--json] PATH";
const read = name => readFileSync(new URL(name, import.meta.url), "utf8");
const child = read("./check-plugin/child.cjs");
const bootstrap = read("../test/quickjs_env.mjs") + "\n" + read("./check-plugin/probe.js");
const core = read("../js/cinder.js");
const labels = { starts: "Starts", limited: "Starts with less", off: "Stays off", error: "Error", skipped: "Skipped" };
// What a plugin says goes to a terminal: nothing in it may move the cursor or turn the text around.
const clean = (value, most = 400) => typeof value === "string" ? value.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, " ").slice(0, most) : "";
const issues = {
    timeout: "The check timed out. Make startup and message handlers finish promptly.",
    unanswered: "A handler never answered. Resolve or reject its promise on every path.",
    load: "The file threw while loading. Check top-level code and use Cinder APIs.",
    probe: "The host check failed. Verify the plugin definition and its handlers.",
    worker: "The child stopped unexpectedly. Check memory use and run with Node 24 or newer.",
};
function failure(code, words = "") {
    const message = issues[code] + words;
    return { status: "error", reason: message, diagnostics: [{ code, message }] };
}

// The errors in what the plugin said, each as " TypeError: x is not a function (index.ts:12)".
function errorsIn(said, placeOf) {
    if (typeof said !== "string" || !said) return "";
    const found = new Set();
    for (const text of said.split("\n\n")) {
        const first = clean(text.split("\n")[0].replace(/^\[[^\]]*\] /, ""), 240).trim();
        let at;
        for (const [, line, column] of text.matchAll(/plugin\.js:(\d+):(\d+)/g)) {
            at = placeOf(+line, +column);
            if (at) break;
        }
        if (first) found.add(` ${first}${at ? ` (${clean(at)})` : ""}`);
    }
    return [...found].join(";");
}

// How long one simulated host may take. It needs well under a second, but on a slow or busy machine a
// good plugin must not look broken, so there is a lot of room. Once a host has run out of time, the
// plugin has failed: the others get less, or an endless one would take minutes to be reported.
// CINDER_CHECK_MS: another limit, for check_plugin_test.
const LIMIT_MS = Number(process.env.CINDER_CHECK_MS) || 15000;
let limit = LIMIT_MS;

function simulate(bundle, profile, placeOf) {
    const result = spawnSync(process.execPath, [
        "--permission", "--no-addons", "--disable-proto=throw", "--disallow-code-generation-from-strings",
        "--max-old-space-size=64", "--max-semi-space-size=4", "--input-type=commonjs", "-e", child,
    ], {
        input: JSON.stringify({ bootstrap, core, bundle, profile, names: [...NATIVE_NAMES] }),
        encoding: "utf8", timeout: limit, killSignal: "SIGKILL", maxBuffer: 64 * 1024, windowsHide: true,
        env: process.platform === "win32" ? { SystemRoot: process.env.SystemRoot } : {},
    });
    if (result.error?.code === "ETIMEDOUT") {
        limit = LIMIT_MS / 5;
        return failure("timeout");
    }
    if (result.status !== 0 || result.error) return failure("worker");
    try {
        const response = JSON.parse(result.stdout);
        if (typeof response.failure === "string" && Object.hasOwn(issues, response.failure)) return failure(response.failure, errorsIn(response.said, placeOf));
        if (!["starts", "limited", "off", "error"].includes(response.status)) return failure("probe");
        const diagnostics = response.diagnostics.map(({ code, message, said }) => ({ code: clean(code), message: clean(message) + errorsIn(said, placeOf) }));
        return { status: response.status, reason: response.status === "error" ? diagnostics[0].message : clean(response.reason), diagnostics };
    } catch {
        return failure("worker");
    }
}

/**
 * The whole check: { ok, diagnostics: [{ code, message, hosts? }], profiles }. hosts: only those it is about, when
 * that isn't all of them. confine: tools/plugin_bundle.mjs readPlugin().
 */
export async function checkPlugin(plugin, options) {
    const made = await readPlugin(plugin, options);
    if (made.problems.length) return { ok: false, diagnostics: made.problems.map(p => ({ ...p, message: clean(p.message) })), profiles: [] };
    // Settings that the plugin's C++ part reads by their names.
    const native = readdirSync(plugin.root).filter(f => /\.(cpp|h)$/.test(f)).map(f => readFileSync(join(plugin.root, f), "utf8")).join("\n");
    const diagnostics = [...made.notes.map(n => ({ ...n, message: clean(n.message) })), ...diagnose(made.plain, "js", undefined, [...native.matchAll(/"([\w-]+)"/g)].map(m => m[1]))];
    const placeOf = sourcePlace(made.map, plugin.root);
    const profilesRun = profiles.map(({ id, label, info, skip }) => {
        if (skip) return { id, label, status: "skipped", reason: skip, details: [] };
        const result = simulate(made.code, info, placeOf);
        return { id, label, status: result.status, reason: result.reason, details: result.diagnostics };
    });
    const failed = profilesRun.filter(r => r.status === "error"), asked = profilesRun.filter(r => r.status !== "skipped");
    const known = new Map(diagnostics.map(d => [d.code + "\n" + d.message, d]));
    for (const row of failed) for (const d of row.details) {
        const key = d.code + "\n" + d.message;
        if (!known.has(key)) known.set(key, { ...d, hosts: [] });
        known.get(key).hosts?.push(row.label);
    }
    for (const d of known.values()) if (d.hosts?.length === asked.length) delete d.hosts;
    // Static hints cannot see a native settings reader or a working alternative to a patch, so they never fail a plugin.
    const ok = !failed.length && asked.some(r => r.status === "starts" || r.status === "limited");
    return { ok, diagnostics: [...known.values(), ...missingNotes(made.plain, "js")], profiles: profilesRun };
}

/** The result as text: the hosts with the same result in one line. */
export function reportText({ diagnostics, profiles: rows }) {
    const lines = [], same = new Map();
    for (const r of rows) {
        const key = r.status + "\n" + r.reason;
        if (!same.has(key)) same.set(key, { ...r, hosts: [] });
        same.get(key).hosts.push(r.label);
    }
    const width = Math.max(14, ...[...same.values()].map(r => r.hosts.join(", ").length)) + 2;
    if (rows.length) lines.push("Simulated host".padEnd(width) + "Result".padEnd(19) + "Reason");
    for (const r of same.values()) {
        const below = r.status === "error" ? "see below" : r.reason;   // (an error is in the list with its code)
        lines.push(r.hosts.join(", ").padEnd(width) + labels[r.status].padEnd(19) + below);
    }
    for (const d of diagnostics) lines.push(`[${d.code}] ${d.message}${d.hosts ? ` (only on ${d.hosts.join(", ")})` : ""}`);
    return lines.join("\n");
}

function report(json, code, result) {
    console.log(json ? JSON.stringify({ ok: code === 0, diagnostics: result.diagnostics, profiles: result.profiles ?? [] }) : reportText({ profiles: [], ...result }));
    process.exitCode = code;
}

async function main() {
    let args;
    try {
        args = parseArgs({ options: { json: { type: "boolean" }, help: { type: "boolean", short: "h" } }, allowPositionals: true });
    } catch {
        return report(process.argv.includes("--json"), 2, { diagnostics: [{ code: "usage", message: usage }] });
    }
    const { json, help } = args.values;
    if (help) return console.log(usage);
    if (args.positionals.length !== 1) return report(json, 2, { diagnostics: [{ code: "usage", message: usage + " (a plugin's folder, or a .js, .ts, .jsx or .tsx file)" }] });
    if (Number(process.versions.node.split(".")[0]) < 24)
        return report(json, 2, { diagnostics: [{ code: "node", message: `Use Node 24 or newer, for restricted child processes. This is ${process.version}.` }] });
    let plugin;
    try { plugin = pluginAt(args.positionals[0]); } catch (e) {
        if (!(e instanceof Problem)) throw e;
        return report(json, 2, { diagnostics: [{ code: e.code, message: clean(e.message) }] });
    }
    const result = await checkPlugin(plugin, { confine: true });
    report(json, result.ok ? 0 : 1, result);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) await main();
