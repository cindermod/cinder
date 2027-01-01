// Node test: plugin <img> elements (js/cinder/ui.js) become image markers that core/inline_icons.cpp
// draws with Phoenix's paint_image, from an Arc<RenderImage> Cinder builds itself. That struct
// follows the build's layout (field render_image_shift from the patcher: 8 on 2.0.101989 and on
// Linux, where RenderImage starts with an Arc) and RenderImage::new's other fields; patcher/tests/
// test_render_image.py and scanner/src/finders/pictures.rs check where it is read from, and
// inline_images_test.cpp what is built.
// Run: node runtime/test/renderimage_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import path from "node:path";
import { R, bootCinder, bundle, check, done } from "./harness.mjs";

const marks = [], sets = [];
let full = false;   // every slot is busy: the native side answers ""
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => true,
    imageMarker: (src, w, h, r) => { marks.push([src, w, h, r]); return full ? "" : `[img:${src}]`; },
    uiSet: (name, json) => { sets.push([name, json]); },
});
const [{ describe, addSlotRenderer, renderAll }] = await bundle(["cinder/ui"]);
const h = C.h;
const d = describe(h("div", null,
    h("img", { src: "https://cdn.discordapp.com/avatars/1/a.png?size=32", width: 20, height: 20, style: { borderRadius: "50%" } }),
    h("span", null, "author")));
const text = t => !t ? "" : t.t === "text" ? t.s : (t.c ?? []).map(text).join("");
check("<img>: a box of its size holding the native marker, round corners from 50%",
    [marks.at(-1), text(d).includes("[img:https://cdn.discordapp.com/avatars/1/a.png?size=32]")],
    [["https://cdn.discordapp.com/avatars/1/a.png?size=32", 20, 20, 10], true]);

// A row drawn while every slot was busy has no marker, so no repaint can fill it. ui.js renders each
// slot again every second: once there is a slot the tree is new and goes to the native side, once.
full = true;
addSlotRenderer("setting:Test:pictures", () => h("img", { src: "https://cdn.discordapp.com/embed/avatars/0.png" }));
renderAll(); renderAll(); renderAll();
check("no slot free: the row is sent without a picture, once",
    sets.filter(s => s[0] === "setting:Test:pictures").map(s => s[1].includes("[img:")), [false]);
full = false;
renderAll(); renderAll(); renderAll();
check("a slot free again: the next render sends the picture, once",
    sets.filter(s => s[0] === "setting:Test:pictures").map(s => s[1].includes("[img:")), [false, true]);

const ui = fs.readFileSync(path.join(R, "ui/ui_inject.cpp"), "utf8"), modal = fs.readFileSync(path.join(R, "ui/modal.cpp"), "utf8");
check("a component's new tree refreshes the open modal it is drawn in, others don't",
    /if \(\(name\.starts_with\("setting:"\) \|\| name\.starts_with\("modal:"\) \|\| name\.starts_with\("credit:"\)\) && modal_refresh_soon\(\)\) return;/.test(ui), true);
check("a posted refresh checks for closed windows before requesting a frame",
    /if \(m == kMsgRefresh\) \{\s*(?:\/\/[^\n]*\n\s*)?poll\(\);\s*refresh_open_modal\(hwnd\);/.test(modal), true);
check("the refresh does nothing with no modal open",
    /void refresh_open_modal\(HWND hwnd\) \{\s*if \(!g_modal_open\.load\(std::memory_order_relaxed\)\) \{ g_refresh_gate\.drop\(\); return; \}/.test(modal), true);

const src = fs.readFileSync(path.join(R, "core/inline_icons.cpp"), "utf8");
check("every picture download goes through the limit: one place starts them, after Downloads::start",
    [(src.match(/cinder_fetch/g) ?? []).length, /if \(!g_downloads\.start\(\)\) \{[\s\S]*?cinder_fetch_no_redirect\(/.test(src)], [1, true]);
check("inline_icons: the shift from the symbol map, only 0 or 8",
    [/g_ri_shift = cinder_field_opt\("render_image_shift", -1\);/.test(src),
     /g_ri_shift != -1 && g_ri_shift != 0 && g_ri_shift != 8\) \{[\s\S]{0,200}pi = nullptr;/.test(src)], [true, true]);
check("inline_icons: no shift in the map means the first layout, only on the Windows builds it is right for",
    [/#ifdef _WIN32\s+const bool first_layout = cinder_is_baseline\(\) \|\| strcmp\(cinder_build\(\), "phoenix-2\.0\.101652"\) == 0;\s+#else\s+const bool first_layout = false;/.test(src),
     /if \(pi && g_ri_shift == -1 && !first_layout\) \{[\s\S]{0,200}pi = nullptr;[\s\S]{0,40}g_paint_image = /.test(src)], [true, true]);
check("inline_icons: fields placed with the shift, an Arc first when shifted",
    [/HEAP_ZERO_MEMORY, 0x150 \+ sh\)/.test(src), /\*\(uint64_t\*\*\)d = alive;/.test(src),
     /\*\(uint64_t\*\)\(d \+ 0xf0 \+ sh\) = \+\+ids;/.test(src), /\*\(uint64_t\*\)\(d \+ 0xf8 \+ sh\) = 1;/.test(src),
     /uint8_t\* fm = d \+ 0x100 \+ sh;/.test(src)], [true, true, true, true, true]);
check("inline_icons: RenderImage::new's other fields when the patcher read it",
    /if \(g_ri_shift >= 0\) \{[\s\S]{0,120}\(d \+ 0x50 \+ sh\) = 2;[\s\S]{0,80}\(d \+ 0xe4 \+ sh\) = 0xffffffffu;[\s\S]{0,80}\(d \+ 0x138 \+ sh\) = 1\.0f;/.test(src), true);
done();
