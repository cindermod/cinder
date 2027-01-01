// node runtime/tools/check-plugin.mjs [--json] PATH
import { spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { extname } from "node:path";
import { parseArgs } from "node:util";
import { NATIVE_NAMES } from "./core_facts.mjs";
import { compile } from "./check-plugin/compile.mjs";
import { diagnose, missingNotes } from "./check-plugin/diagnostics.mjs";
import { profiles } from "./check-plugin/profiles.mjs";
import { lines, reports } from "./check-plugin/report.mjs";

// Linux lacks some features by its patcher's own list. The phones have no folder for people's plugins.
const desktops = profiles.filter(p => ["windows", "linux", "macos"].includes(p.id));
const usage = "Usage: node runtime/tools/check-plugin.mjs [--json] PATH";
const read = name => readFileSync(new URL(name, import.meta.url), "utf8");
const child = read("./check-plugin/child.cjs");
const bootstrap = read("../test/quickjs_env.mjs") + "\n" + read("./check-plugin/probe.js");
const core = read("../js/cinder.js");
const labels = { starts: "Starts", limited: "Starts with less", off: "Stays off", error: "Error", skipped: "Skipped" };
const clean = value => typeof value === "string" ? value.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, " ").slice(0, 240) : "";
const issues = {
    timeout: "The check timed out. Make startup and message handlers finish promptly.",
    unanswered: "A handler never answered. Resolve or reject its promise on every path.",
    load: "The file threw while loading. Check top-level code and use Cinder APIs.",
    probe: "The host check failed. Verify the plugin definition and its handlers.",
    worker: "The child stopped unexpectedly. Check memory use and run with Node 24 or newer.",
};
function failure(code) {
    const message = issues[code];
    return { status: "error", reason: message, diagnostics: [{ code, message }] };
}

// How long one simulated host may take. It needs well under a second, but on a slow or busy machine a
// good plugin must not look broken, so there is a lot of room. Once a host has run out of time, the
// plugin has failed: the others get less, or an endless one would take minutes to be reported.
// CINDER_CHECK_MS: another limit, for check_plugin_test.
const LIMIT_MS = Number(process.env.CINDER_CHECK_MS) || 15000;
let limit = LIMIT_MS;

function simulate(bundle, profile) {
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
        if (typeof response.failure === "string" && Object.hasOwn(issues, response.failure)) return failure(response.failure);
        if (!["starts", "limited", "off", "error"].includes(response.status)) return failure("probe");
        return { status: response.status, reason: clean(response.reason),
            diagnostics: response.diagnostics.map(({ code, message }) => ({ code: clean(code), message: clean(message) })) };
    } catch {
        return failure("worker");
    }
}

function report(json, code, diagnostics, rows = [], needs = null) {
    const seen = new Set();
    diagnostics = diagnostics.filter(d => {
        const key = d.code + "\n" + d.message;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
    if (json) {
        console.log(JSON.stringify({ ok: code === 0, diagnostics, profiles: rows, needs }));
    } else {
        if (rows.length) {
            console.log("Simulated host".padEnd(21) + "Result".padEnd(19) + "Reason");
            for (const r of rows) console.log(r.label.padEnd(21) + labels[r.status].padEnd(19) + r.reason);
        }
        for (const d of diagnostics) console.log(`[${d.code}] ${d.message}`);
        if (needs) console.log(["", "What it needs that Cinder doesn't have (read, not run)", ...lines(needs, desktops)].join("\n"));
    }
    process.exitCode = code;
}

async function main() {
    let args;
    try {
        args = parseArgs({ options: { json: { type: "boolean" }, help: { type: "boolean", short: "h" } }, allowPositionals: true });
    } catch {
        return report(process.argv.includes("--json"), 2, [{ code: "usage", message: usage }]);
    }
    const { json, help } = args.values;
    if (help) return console.log(usage);
    const path = args.positionals[0];
    const loader = extname(path ?? "").slice(1).toLowerCase();
    if (args.positionals.length !== 1 || !["js", "ts", "jsx", "tsx"].includes(loader)) {
        return report(json, 2, [{ code: "usage", message: usage + " (.js, .ts, .jsx or .tsx)" }]);
    }
    if (Number(process.versions.node.split(".")[0]) < 24) {
        return report(json, 2, [{ code: "node", message: "Use Node 24 or newer for restricted child processes." }]);
    }
    let source;
    try {
        const info = statSync(path);
        if (!info.isFile() || info.size > 256 * 1024) throw Error();
        source = readFileSync(path, "utf8");
    } catch {
        return report(json, 2, [{ code: "input", message: "Choose a readable plugin file of at most 256 KiB." }]);
    }
    const { needs, gone } = await reports(path, desktops);
    let bundle, diagnostics;
    try {
        bundle = await compile(source, loader, gone);
        const lacks = Object.entries(gone).map(([spec, { there, names }]) => ({ code: "missing-part", message: there
            ? `${spec} has no ${names.join(", ")} in Cinder. The plugin loads, and what uses ${names.length > 1 ? "them" : "it"} is refused. Use a name listed in docs/writing-plugins.md.`
            : `Cinder has no ${spec}. The plugin loads, and what uses something of it is refused.` }));
        diagnostics = [...lacks, ...diagnose(source, loader), ...missingNotes(source, loader)];
    } catch (e) {
        const error = e.errors?.[0];
        const text = clean(error?.text);
        const missing = /Unsupported import|No matching export/.test(text);
        const hint = text.startsWith("Unsupported import") ? text
            : missing ? text + ". Use an export listed in docs/writing-plugins.md."
            : "Fix the plugin syntax" + (error?.location ? " at line " + error.location.line : "") + ". " + text;
        return report(json, 1, [{ code: missing ? "import" : "compile", message: hint.trim() }], [], needs);
    }
    const rows = profiles.map(({ id, label, info, skip }) => {
        if (skip) return { id, label, status: "skipped", reason: skip, details: [] };
        const result = simulate(bundle, info);
        if (result.status === "error") diagnostics.push(...result.diagnostics);
        return { id, label, status: result.status, reason: result.reason, details: result.diagnostics };
    });
    const good = rows.some(r => r.status === "starts" || r.status === "limited");
    // Static hints cannot see a native settings reader or a working alternative to a patch.
    const failed = !good || rows.some(r => r.status === "error");
    report(json, failed ? 1 : 0, diagnostics, rows, needs);
}

await main();
