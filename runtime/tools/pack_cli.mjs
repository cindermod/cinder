// Puts tools/cinder-plugin.mjs and what it needs of this checkout into a folder as an npm package:
//   node runtime/tools/pack_cli.mjs FOLDER
// Nothing is published. `npm install FOLDER` tries it, `npm pack FOLDER` makes the file npm would get
// ("private" in its package.json is there until somebody decides to publish it).
// test/cinder_plugin_npm_test.sh installs it elsewhere and tests that.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { symbolPlatforms } from "./check-plugin/linux.mjs";
import { BOOT_IMPORTS, NATIVE_HELPERS, NATIVE_NAMES, R } from "./core_facts.mjs";

const fail = text => { process.stderr.write(text + "\n"); process.exit(2); };
if (process.argv.length !== 3) fail("Usage: node runtime/tools/pack_cli.mjs FOLDER");
const to = resolve(process.argv[2]);
if (existsSync(to) && readdirSync(to).length) fail(`${to} is not empty`);
mkdirSync(to, { recursive: true });

// (the same places as here: the tools find js/ and types/ beside their own folder)
for (const path of ["js", "types", "test/quickjs_env.mjs", "tools/check-plugin", ...["cinder-plugin", "check-plugin", "core_facts", "plugin_bundle", "plugin_notes", "plugin_syntax"].map(f => `tools/${f}.mjs`)])
    cpSync(join(R, path), join(to, path), { recursive: true });
cpSync(join(R, "..", "LICENSE"), join(to, "LICENSE"));
writeFileSync(join(to, "core_facts.json"), JSON.stringify({ names: [...NATIVE_NAMES], helpers: NATIVE_HELPERS, boot: BOOT_IMPORTS, symbols: [...symbolPlatforms()] }));

const { devDependencies: { esbuild, typescript } } = JSON.parse(readFileSync(join(R, "tools", "package.json"), "utf8"));
writeFileSync(join(to, "package.json"), JSON.stringify({
    name: "cinder-plugin",
    version: "0.0.0",
    private: true,
    description: "Write, check and try plugins for Cinder",
    license: "GPL-3.0-or-later",
    type: "module",
    bin: { "cinder-plugin": "tools/cinder-plugin.mjs" },
    engines: { node: ">=24" },
    dependencies: { esbuild, typescript },
}, null, 2) + "\n");
