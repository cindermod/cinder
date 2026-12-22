// Node test: plugin <img> elements (js/cinder/ui.js) become image markers that core/inline_icons.cpp
// draws with Phoenix's paint_image, from an Arc<RenderImage> Cinder builds itself. That struct
// follows the build's layout (field render_image_shift from the patcher: 8 on 2.0.101989, where
// RenderImage starts with an Arc) and RenderImage::new's other fields; patcher/tests/
// test_render_image.py checks the patcher side.
// Run: node runtime/test/renderimage_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import path from "node:path";
import { R, bootCinder, bundle, check, done } from "./harness.mjs";

const marks = [];
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => true,
    imageMarker: (src, w, h, r) => { marks.push([src, w, h, r]); return `[img:${src}]`; },
});
const [{ describe }] = await bundle(["cinder/ui"]);
const h = C.h;
const d = describe(h("div", null,
    h("img", { src: "https://cdn.discordapp.com/avatars/1/a.png?size=32", width: 20, height: 20, style: { borderRadius: "50%" } }),
    h("span", null, "author")));
const text = t => !t ? "" : t.t === "text" ? t.s : (t.c ?? []).map(text).join("");
check("<img>: a box of its size holding the native marker, round corners from 50%",
    [marks.at(-1), text(d).includes("[img:https://cdn.discordapp.com/avatars/1/a.png?size=32]")],
    [["https://cdn.discordapp.com/avatars/1/a.png?size=32", 20, 20, 10], true]);

const src = fs.readFileSync(path.join(R, "core/inline_icons.cpp"), "utf8");
check("inline_icons: the shift from the symbol map, only 0 or 8",
    [/g_ri_shift = cinder_field_opt\("render_image_shift", -1\);/.test(src),
     /g_ri_shift != -1 && g_ri_shift != 0 && g_ri_shift != 8\) \{[\s\S]{0,200}pi = nullptr;/.test(src)], [true, true]);
check("inline_icons: no shift in the map means the first layout, only on the builds it is right for",
    /if \(pi && g_ri_shift == -1 && !cinder_is_baseline\(\) && strcmp\(cinder_build\(\), "phoenix-2\.0\.101652"\) != 0\) \{[\s\S]{0,200}pi = nullptr;[\s\S]{0,40}g_paint_image = /.test(src), true);
check("inline_icons: fields placed with the shift, an Arc first when shifted",
    [/HEAP_ZERO_MEMORY, 0x150 \+ sh\)/.test(src), /\*\(uint64_t\*\*\)d = unit;/.test(src),
     /\*\(uint64_t\*\)\(d \+ 0xf0 \+ sh\) = id;/.test(src), /\*\(uint64_t\*\)\(d \+ 0xf8 \+ sh\) = 1;/.test(src),
     /uint8_t\* fm = d \+ 0x100 \+ sh;/.test(src)], [true, true, true, true, true]);
check("inline_icons: RenderImage::new's other fields when the patcher read it",
    /if \(g_ri_shift >= 0\) \{[\s\S]{0,120}\(d \+ 0x50 \+ sh\) = 2;[\s\S]{0,80}\(d \+ 0xe4 \+ sh\) = 0xffffffffu;[\s\S]{0,80}\(d \+ 0x138 \+ sh\) = 1\.0f;/.test(src), true);
done();
