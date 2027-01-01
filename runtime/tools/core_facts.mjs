// What the C++ core says about itself, read from its sources: for the test harness (test/harness.mjs) and
// for tools. A tool takes it from here and never from the harness, which keeps whoever loads it in a
// folder of its own (test/keep_in_folder.mjs).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// The names in install_native's fns[] table.
const table = fs.readFileSync(path.join(R, "core/js.cpp"), "utf8").match(/void install_native\(\) \{[\s\S]*?\n\}/)?.[0] ?? "";
export const NATIVE_NAMES = new Set([...table.matchAll(/\{"(\w+)", (?:cinder_)?n_\w+, \d+\}/g)].map(m => m[1]));
if (NATIVE_NAMES.size < 10) throw new Error("core_facts: could not read install_native's table in core/js.cpp");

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
if (!BOOT_IMPORTS.length) throw new Error("core_facts: could not read the boot imports in core/js.cpp");

// The modules that the user's own plugins get more of than Cinder's (core/user_plugins.h for_plugins()): { "@webpack/common":
// "cinder/commonForPlugins", ... }.
export const FOR_PLUGINS = Object.fromEntries([...(fs.readFileSync(path.join(R, "core/user_plugins.h"), "utf8").match(/^inline std::string for_plugins\([\s\S]*?^\}/m)?.[0] ?? "")
    .matchAll(/module == "js\/([^"]+)\.js"\) return "js\/([^"]+)\.js"/g)].map(m => [m[1], m[2]]));
if (!FOR_PLUGINS["@webpack/common"]) throw new Error("core_facts: could not read for_plugins() in core/user_plugins.h");
