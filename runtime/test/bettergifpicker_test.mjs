// Node test: BetterGifPicker. The work is native (plugins/betterGifPicker/native.cpp: after
// GifPicker::new returns, a picker left on the front page is switched to the Favorites view, as
// the Favorites tile does), so this checks the definition is Vencord's and that the native side is
// keyed to the same plugin name and to the symbols the patcher finds (patcher/tests/
// test_gif_picker.py checks the finder on each build).
// Run: node runtime/test/bettergifpicker_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import path from "node:path";
import { R, bootCinder, bundle, check, done } from "./harness.mjs";

bootCinder({ now: () => 1000, pluginEnabled: () => true });
const { default: Plugin } = await bundle("plugins/betterGifPicker/index.ts");

check("Vencord's definition", [Plugin.name, Plugin.description, Plugin.authors.map(a => a.name), Plugin.tags],
    ["BetterGifPicker", "Makes the gif picker open the favourite category by default", ["Samwich"], ["Emotes", "Customisation"]]);
check("no settings (as Vencord's)", Plugin.settings ?? Plugin.options ?? null, null);

const native = fs.readFileSync(path.join(R, "plugins/betterGifPicker/native.cpp"), "utf8");
check("native side registered and gated under the plugin's name",
    [/static NativePatch reg\{"BetterGifPicker", start, true\}/.test(native), /cinder_plugin_enabled\("BetterGifPicker", false\)/.test(native)],
    [true, true]);
const decls = fs.readFileSync(path.join(R, "../patcher/cinder_symbols.py"), "utf8");
for (const sym of ["gif_picker_new", "gif_picker_view_store"])
    check(`${sym}: looked up by the plugin and declared for the patcher`,
        [native.includes(`cinder_symbol_opt("${sym}")`), new RegExp(`\\("${sym}", "w", ""\\)`).test(decls)], [true, true]);
// The original runs first; only a picker it left on the front page (0) becomes Favorites (4, 1),
// the two bytes the Favorites tile sets.
check("original first, then the view",
    /u64 r = g_orig\(out, a2, init, window, cx\);\s+bool on = cinder_plugin_enabled\("BetterGifPicker", false\);[\s\S]*?bool set = read && on && open_favorites\(\(uint8_t\*\)out\);/.test(native), true);
// The first pickers of a session are logged: caller, plugin state, view bytes before and after.
check("first pickers logged", /if \(logged < 4\) \{[\s\S]*?picker built \(call from \+%#llx, plugin %s\): view %u\/%u -> %u\/%u/.test(native), true);
// 2.0.101989's expression picker: GifTab, its own view byte (front page 0xff, Favorites 1), read
// from the tile's `mov byte ptr [reg + disp32], al`; switched after its new() returns, and the
// favourites loaded as the tile loads them (new()'s own load, query None, leaves the grid empty).
for (const sym of ["gif_tab_new", "gif_tab_new_cx6", "gif_tab_view_store", "gif_tab_load_favorites"])
    check(`${sym}: looked up by the plugin and declared for the patcher`,
        [native.includes(`cinder_symbol_opt("${sym}")`), new RegExp(`\\("${sym}", "w", ""\\)`).test(decls)], [true, true]);
check("GIF tab: original first, front page only",
    [/u64 r = g_tab_orig\(out, a2, a3, a4, a5, a6\);\s+bool on = cinder_plugin_enabled\("BetterGifPicker", false\);/.test(native),
     /kTabFrontPage = 0xff, kTabFavorites = 1/.test(native),
     /if \(tab\[g_tab_view\] != kTabFrontPage\) return false;\s+tab\[g_tab_view\] = kTabFavorites;/.test(native),
     /GIF tab built \(plugin %s\): view %#x%s/.test(native)],
    [true, true, true, true]);
check("GIF tab: the tile's load, Some((\"\", track = false)), with new()'s cx, after the view is set",
    [/struct TabQuery \{ uint64_t cap, ptr, len; uint8_t track; uint8_t pad\[7\]; \};/.test(native),
     /TabQuery q\{0, 1, 0, 0, \{\}\};\s+SEH_TRY \{\s+g_tab_load\(tab, &q, cx\);/.test(native),
     /const u64 cx = g_tab_cx6 \? a6 : a4;\s+bool set = on && out && cx && tab_open_favorites\(\(uint8_t\*\)out\);\s+bool loaded = set && tab_load_favorites\(out, cx\);/.test(native) && /g_tab_cx6 = cx6 != nullptr;/.test(native)],
    [true, true, true]);
check("GIF tab view read from the store instruction",
    /if \(p\[0\] != 0x88 \|\| \(p\[1\] & 0xF8\) != 0x80 \|\| \(p\[1\] & 7\) == 4\) return false;/.test(native), true);
check("only from the front page", /if \(picker\[g_view\] != kFrontPage\) return false;/.test(native), true);
check("Favorites as the tile sets it",
    [/kFrontPage = 0, kFavorites = 4, kFavoritesSub = 1/.test(native),
     /picker\[g_view\] = kFavorites;\s+picker\[g_view \+ 1\] = kFavoritesSub;/.test(native)],
    [true, true]);
check("the writes are guarded", /SEH_TRY \{\s+if \(picker\[g_view\]/.test(native), true);
// The view's offset comes from the tile handler's `mov byte ptr [reg + disp32], 4`.
check("view read from the store instruction",
    [/p\[0\] != 0xC6 \|\| \(p\[1\] & 0xF8\) != 0x80 \|\| \(p\[1\] & 7\) == 4 \|\| p\[6\] != kFavorites/.test(native),
     /if \(!read_view\(store, &g_view\)\)/.test(native)],
    [true, true]);
// new(out, _, init, window, cx): the patcher refuses a build where it reads a 6th argument.
check("hook passes new's five arguments", /using new_t = u64\(__fastcall\*\)\(u64 out, u64 a2, u64 init, u64 window, u64 cx\);/.test(native), true);

// The same bytes as the decoder above, on the three builds' stores (C6 87 <disp32> 04).
function decode(bytes) {
    let p = 0;
    if (bytes[p] === 0x41) ++p;
    if (bytes[p] !== 0xC6 || (bytes[p + 1] & 0xF8) !== 0x80 || (bytes[p + 1] & 7) === 4 || bytes[p + 6] !== 4) return null;
    const d = bytes[p + 2] | bytes[p + 3] << 8 | bytes[p + 4] << 16 | bytes[p + 5] << 24;
    return d >= 0x100 && d <= 0x2000 ? d : null;
}
check("decodes the stores on 2.0.101321/652 and 989",
    [decode([0xC6, 0x87, 0x8E, 0x04, 0, 0, 4]), decode([0xC6, 0x87, 0xD7, 0x04, 0, 0, 4]), decode([0x41, 0xC6, 0x86, 0xD7, 0x04, 0, 0, 4])],
    [0x48e, 0x4d7, 0x4d7]);
check("refuses other instructions",
    [decode([0xC6, 0x84, 0x24, 0xD7, 0x04, 0, 0, 4]), decode([0xC6, 0x87, 0xD7, 0x04, 0, 0, 3]), decode([0x88, 0x87, 0xD7, 0x04, 0, 0, 4])],
    [null, null, null]);

done();
