// What the C++ core says about itself, read from its sources: for the test harness (test/harness.mjs) and
// for tools. A tool takes it from here and never from the harness, which keeps whoever loads it in a
// folder of its own (test/keep_in_folder.mjs).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// In the npm package (tools/pack_cli.mjs) there are no C++ sources, but what was read from them.
const packed = path.join(R, "core_facts.json");
export const PACKED = fs.existsSync(packed) ? JSON.parse(fs.readFileSync(packed, "utf8")) : undefined;
const facts = PACKED ?? fromSources();

function fromSources() {
    const core = fs.readFileSync(path.join(R, "core/js.cpp"), "utf8");
    const table = core.match(/void install_native\(\) \{[\s\S]*?\n\}/)?.[0] ?? "";
    const names = [...table.matchAll(/\{"(\w+)", n_\w+, \d+\}/g)].map(m => m[1]);
    if (names.length < 10) throw new Error("core_facts: could not read install_native's table in core/js.cpp");
    const helpers = {};
    for (const d of fs.readdirSync(path.join(R, "plugins"))) {
        const dir = path.join(R, "plugins", d);
        for (const f of fs.readdirSync(dir).filter(f => f.endsWith(".cpp"))) {
            for (const m of fs.readFileSync(path.join(dir, f), "utf8").matchAll(/NativeHelper \w+\{"(\w+)", "(\w+)"/g)) (helpers[m[1]] ??= []).push(m[2]);
        }
    }
    const boot = [...(core.match(/const char\* boot = "(.*)";/)?.[1] ?? "").matchAll(/import \\"([^"\\]+)\\"/g)].map(m => m[1]);
    if (!boot.length) throw new Error("core_facts: could not read the boot imports in core/js.cpp");
    return { names, helpers, boot };
}

// The names in install_native's fns[] table.
export const NATIVE_NAMES = new Set(facts.names);
// The helpers plugins' C++ files register (static NativeHelper h{"Plugin", "name", ...}), as
// __native.nativeHelpers(plugin) lists them: { Plugin: ["name", ...] }.
export const NATIVE_HELPERS = facts.helpers;
// The modules core/js.cpp imports at startup, before any plugin.
export const BOOT_IMPORTS = facts.boot;
