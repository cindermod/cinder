// Node test: GifPaste. The work is native (plugins/gifPaste/native.cpp: the chat pane's handler
// for a picked GIF gets its `insert` flag set, so it takes Phoenix's own Shift+click path, which
// puts the link in the message box, instead of sending it), so this checks the definition is
// Vencord's and that the native side is keyed to the same plugin name and to the symbol the
// patcher finds (patcher/tests/test_gif_paste.py checks the finder on each build).
// Run: node runtime/test/gifpaste_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import path from "node:path";
import { R, bootCinder, bundle, check, done } from "./harness.mjs";

bootCinder({ now: () => 1000, pluginEnabled: () => true });
const { default: Plugin } = await bundle("plugins/gifPaste/index.ts");

check("Vencord's definition", [Plugin.name, Plugin.description, Plugin.authors.map(a => a.name), Plugin.tags],
    ["GifPaste", "Makes picking a gif in the gif picker insert a link into the chatbox instead of instantly sending it", ["Ven"], ["Media", "Chat"]]);
check("no settings (as Vencord's)", Plugin.settings ?? Plugin.options ?? null, null);

const native = fs.readFileSync(path.join(R, "plugins/gifPaste/native.cpp"), "utf8");
check("native side registered and gated under the plugin's name",
    [/static NativePatch reg\{"GifPaste", start, true\}/.test(native), /cinder_plugin_enabled\("GifPaste", false\)/.test(native)],
    [true, true]);
const decls = fs.readFileSync(path.join(R, "../patcher/cinder_symbols.py"), "utf8");
check("gif_picker_chat_pick: looked up by the plugin and declared for the patcher",
    [native.includes(`cinder_symbol_opt("gif_picker_chat_pick")`), /\("gif_picker_chat_pick", "w", ""\)/.test(decls)], [true, true]);
// handler(self, url, _, _, insert, window, cx): the patcher refuses a build where it reads an 8th
// argument; the hook passes all seven on, with insert's low byte set while the plugin is on.
check("hook passes the handler's seven arguments",
    [/using pick_t = u64\(__fastcall\*\)\(u64 self, u64 url, u64 a3, u64 a4, u64 insert, u64 window, u64 cx\);/.test(native),
     /return g_orig\(self, url, a3, a4, insert, window, cx\);/.test(native)],
    [true, true]);
check("sets the flag's low byte only, while on",
    /if \(cinder_plugin_enabled\("GifPaste", false\) && !\(insert & 0xFF\)\) \{\s+insert = \(insert & ~\(u64\)0xFF\) \| 1;/.test(native), true);
const setLow = insert => BigInt.asUintN(64, (insert & ~0xFFn) | 1n);
check("the flag's other bytes are kept", [setLow(0n), setLow(0xABCD00n), setLow(0xFFFFFFFFFFFFFF00n)].map(String),
    [1n, 0xABCD01n, 0xFFFFFFFFFFFFFF01n].map(String));

done();
