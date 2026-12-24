// Creates a new built-in plugin with Vencord's layout, and a test for it:
//   node runtime/tools/new-plugin.mjs <Name> [--author <Name>] [--author-id <Discord id>]
// Name is the plugin's name as users see it, in Vencord's style (PascalCase: "ShowMeTheTime").
// Creates runtime/plugins/<name>/index.ts (folder in camelCase, like Vencord's) and
// runtime/test/<name>_test.mjs. The plugin works as made: an example setting and a message
// listener, with a test that passes. Change both from there.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const runtime = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const authorAt = args.indexOf("--author");
let author = authorAt !== -1 ? args.splice(authorAt, 2)[1] : null;
const idAt = args.indexOf("--author-id");
const authorId = idAt !== -1 ? args.splice(idAt, 2)[1] ?? "" : null;
const name = args[0];

const fail = msg => { process.stderr.write(msg + "\n"); process.exit(1); };
if (!name || !/^[A-Z][A-Za-z0-9]*$/.test(name))
    fail("usage: node runtime/tools/new-plugin.mjs <Name> [--author <Name>] [--author-id <Discord id>]\n  Name in PascalCase, letters and digits, e.g. ShowMeTheTime");

// As js/cinder.js reads it. It ends up in the plugin's source, where everybody can see it, so it is never asked for.
if (authorId !== null && !(/^[1-9]\d{16,19}$/.test(authorId) && BigInt(authorId) < 1n << 64n))
    fail("--author-id: a Discord id has 17 to 20 digits. In Discord: User Settings, Advanced, Developer Mode, then right-click yourself, Copy User ID.\n  It is optional, and everybody who has the plugin can see it.");

// Devs.<Name> works for any name in Cinder (js/@utils/constants.js), but has no id; default: your git user name.
if (!author) try { author = execFileSync("git", ["config", "user.name"], { encoding: "utf8" }).trim(); } catch { }
author = (author ?? "").replace(/[^A-Za-z0-9_]/g, "");
if (!/^[A-Za-z_]/.test(author)) author = "YourName";

const credit = authorId ? `{ name: "${author}", id: ${authorId}n }` : `Devs.${author}`;

const folder = name[0].toLowerCase() + name.slice(1);
const pluginDir = path.join(runtime, "plugins", folder);
const testFile = path.join(runtime, "test", `${folder}_test.mjs`);
if (fs.existsSync(pluginDir)) fail(`runtime/plugins/${folder} already exists`);
if (fs.existsSync(testFile)) fail(`runtime/test/${folder}_test.mjs already exists`);

const plugin = `/*
 * ${name}: TODO, what it does in a line or two (and, for a port, where from and what differs).
 */

import { definePluginSettings } from "@api/Settings";
${authorId ? "" : `import { Devs } from "@utils/constants";
`}import definePlugin, { OptionType } from "@utils/types";

const settings = definePluginSettings({
    signature: {
        type: OptionType.STRING,
        description: "Text added to the end of every message you send (empty: nothing)",
        default: "",
    },
});

export default definePlugin({
    name: "${name}",
    description: "TODO: what it does, in one sentence",
    authors: [${credit}],
    // What it sends where, keeps or shows, and what weakens a protection: a sentence each, shown on the Plugins page.
    // Empty says that there is nothing to say (docs/writing-plugins.md, "Privacy and security notes").
    privacy: [],
    security: [],
    tags: [],
    settings,

    // Runs on every message you send (Vencord's MessageEvents); change msg.content to change it.
    onBeforeMessageSend(_channelId, msg) {
        if (settings.store.signature) msg.content += " " + settings.store.signature;
    },

    start() { },
    stop() { },
});
`;

const test = `// Node test: ${name} through the real cinder.js, with the native side faked. Run:
// node runtime/test/${folder}_test.mjs, or all tests: node runtime/test/run_all.mjs
// (needs npm install in runtime/tools).
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

// The native side (test/harness.mjs): settings in a Map, other native functions do nothing, an
// error logged fails the test. Add what the plugin uses (toast, rest, notify, dataLoad/dataSave,
// now: see the other tests in this folder).
const stored = new Map();
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => true,
    settingGet: (p, k) => stored.get(\`\${p}.\${k}\`), settingSet: (p, k, v) => stored.set(\`\${p}.\${k}\`, v),
});
// The plugin bundled with Cinder's own js/ modules ("@webpack/common", "@api/...", ...), after the
// modules Cinder loads at startup (core/js.cpp's boot list): they wire up plugin fields such as
// onBeforeMessageSend.
const { default: Plugin } = await bundle("plugins/${folder}/index.ts", { imports: BOOT_IMPORTS });
C.sync();   // starts enabled plugins

// Sending a message as Phoenix does: the REST body goes through the plugins' hooks.
const send = content => {
    const r = C.http("req:POST /channels/:id/messages", "/channels/123/messages", 0, JSON.stringify({ content }));
    return r ? JSON.parse(r).content : content;
};

check("no signature: unchanged", send("hello"), "hello");
Plugin.settings.store.signature = "~ sent with Cinder";
check("signature: added at the end", send("hello"), "hello ~ sent with Cinder");

done();   // prints "n/m passed"; fails the test if a check failed or an error was logged
`;

fs.mkdirSync(pluginDir);
fs.writeFileSync(path.join(pluginDir, "index.ts"), plugin);
fs.writeFileSync(testFile, test);
process.stdout.write(`created runtime/plugins/${folder}/index.ts and runtime/test/${folder}_test.mjs
next:
  node runtime/test/${folder}_test.mjs      run its test
  node runtime/tools/build_plugins.mjs      bundle the plugins (runtime/build.sh or build.cmd builds Cinder with them)
see docs/writing-plugins.md
`);
