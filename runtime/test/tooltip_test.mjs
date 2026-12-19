// Node test: hover tooltips for icons drawn in text (ui/tooltip.cpp). An icon inside Discord's
// Tooltip in a member list decorator carries its text (data-cinder-tip in its props) to the native
// side (iconMarker's 5th argument), so PlatformIndicators' member list icons say which platform
// they are; an icon outside one, in a Tooltip that is not shown, or in a message decoration (those
// keep theirs in the time's tooltip) carries none. The native side is checked by its source: hosted
// by the account panel, a listener holding no Cinder state, a redraw only when the hovered icon
// changes and at most every 50 ms, a bubble only once the icon has been drawn again and gone when a
// later full redraw misses it, tooltip icon slots capped, off (logged, no toast) when what it reads
// is not where expected, a no-op off Windows.
// Run: node runtime/test/tooltip_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import path from "node:path";
import { R, bootCinder, bundle, check, done } from "./harness.mjs";

const marks = [];
const stored = new Map();
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => true, log: () => { },
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    iconMarker: (p, svg, rgba, size, tip) => { marks.push(tip); return `[${tip ?? ""}]`; },
});
const [PI, Common] = await bundle(["plugins/platformIndicators/index.tsx", "js/@webpack/common.js"]);
C.sync();

C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id: "1", username: "me" }, users: [{ id: "2", username: "alice" }], sessions: [] } }));
C.flux("PRESENCE_UPDATE", JSON.stringify({ op: 0, t: "PRESENCE_UPDATE", d: { user: { id: "2" }, status: "online", client_status: { desktop: "online", web: "idle" } } }));

marks.length = 0;
const text = C.memberDecoration("100000000000000000", "2", "0");
check("member list: each platform icon carries its tooltip", marks, ["Desktop", "Web"]);
check("member list: the markers are in the row's text", text.includes("[Desktop]") && text.includes("[Web]"), true);

// Any decorator: an icon in a Tooltip carries its text; outside one, or not shown, none.
const h = C.h;
C.memberListDecorators.set("t", { render: () => h("span", null,
    h(Common.Tooltip, { text: "Hi" }, p => h("svg", { ...p, width: 16, height: 16 }, h("path", { d: "M0 0" }))),
    h("svg", { width: 16, height: 16 }, h("path", { d: "M0 0" })),
    h(Common.Tooltip, { text: "Hidden", shouldShow: false }, p => h("svg", { ...p, width: 16 }, h("path", { d: "M1 1" }))),
    h(Common.Tooltip, { text: "Elem" }, h("svg", { width: 16 }, h("path", { d: "M2 2" }))),
) });
PI.default.stop();
marks.length = 0;
C.memberDecoration("100000000000000000", "2", "0");
check("in a Tooltip / outside / not shown / given as an element", marks, ["Hi", "", "", "Elem"]);

// Elsewhere (messages keep theirs in the time's tooltip): no tip.
C.decorationsFactories.set("t", () => h(Common.Tooltip, { text: "Msg" }, p => h("svg", { ...p, width: 16 }, h("path", { d: "M3 3" }))));
marks.length = 0;
const md = C.messageDecoration(JSON.stringify({ id: "9", channel_id: "8", author: { id: "2" } }));
check("message decorations: no hover tip (the time's tooltip has it)", [md.endsWith("\x1eMsg"), marks], [true, [""]]);
C.decorationsFactories.delete("t");
C.memberListDecorators.delete("t");

const cpp = fs.readFileSync(path.join(R, "ui/tooltip.cpp"), "utf8");
const js = fs.readFileSync(path.join(R, "core/js.cpp"), "utf8");
const icons = fs.readFileSync(path.join(R, "core/inline_icons.cpp"), "utf8");
const inject = fs.readFileSync(path.join(R, "ui/ui_inject.cpp"), "utf8");
const clicks = fs.readFileSync(path.join(R, "ui/click_actions.cpp"), "utf8");
check("iconMarker takes the tip (5 arguments)", [/\{"iconMarker", n_icon_marker, 5\}/.test(js), js.includes("inline_icon_marker_tip(")], [true, true]);
check("icons with a tip register their region when drawn", /if \(!err && !s->tip\.empty\(\)\) cinder_tooltip_region\(draws\[i\]\.b, s->tip, window, app\);/.test(icons), true);
check("the tip is part of the icon slot's key", /std::to_string\(\(int\)\(size \* 4\)\) \+ '\\n' \+ tip;/.test(icons), true);
check("hosted by the account panel", [/\{"account_panel", [^}]*64\.f, true\}/.test(inject), /if \(kSites\[I\]\.tip_host[^\n]*tooltip_host\(sret, kSites\[I\]\.context_height\);/.test(inject)], [true, true]);
check("the listener holds no Cinder state (constant data)", /g_push\(inter \+ g_mouse_move_list, \(void\*\)\(uintptr_t\)1, kTipMoveVtable\);/.test(clicks), true);
check("tooltip slots are capped, then icons go without", [/g_tip_slots >= kTipSlots \|\| n >= kSlots - kPlainReserve/.test(icons), /if \(tipless\) return inline_icon_marker_tip\(path, svg, rgba, size, std::string\(\)\);/.test(icons)], [true, true]);
check("a shown bubble whose icon was not drawn again goes", [/bool stale = checked && g_target\.seen < g_verify_at;/.test(cpp), /t - g_verify_at >= kVerifyMs/.test(cpp)], [true, true]);
check("no WindowFromPoint (it would call back into gpui)", /WindowFromPoint/.test(cpp), false);
check("redraws at most every 50 ms", [/kMinGapMs = 50/.test(cpp), /t - g_last_refresh >= kMinGapMs/.test(cpp)], [true, true]);
check("a redraw only when the target changes", /if \(!changed\) return false;/.test(cpp) && /if \(!target_changed\(pos, hb, hovered, window\)\) return;\s*\}\s*refresh\(app, true\);/.test(cpp), true);
check("shown only once drawn again since chosen", [/g_confirmed = false;   \/\/ shown once it is drawn again/.test(cpp), /if \(!g_confirmed\) confirmed = g_confirmed = true;/.test(cpp), /if \(!g_target_set \|\| !g_confirmed/.test(cpp)], [true, true, true]);
check("checks what it reads, then turns off with a log line only",
    [/std::fabs\(hb\[3\] - g_host_h\) <= 0\.5f/.test(cpp), /hovered != 1 \|\| inside\(hb, pos, 1\)/.test(cpp), /turn_off\("the hitbox or the mouse position/.test(cpp), /toast/.test(cpp.replace(/^\/\/.*$/gm, ""))],
    [true, true, true, false]);
check("hidden on wheels and when Phoenix is not in front or the mouse left it", [/WM_MOUSEWHEEL/.test(cpp), /hide_locked\(true\)/.test(cpp), /HWND h = GetForegroundWindow\(\);/.test(cpp) && /PtInRect\(&r, p\)/.test(cpp)], [true, true, true]);
check("a no-op off Windows", /#else\nvoid cinder_tooltip_region\(const float\*, const std::string&, const void\*, void\*\) \{\}\nbool tooltip_host\(void\*, float\) \{ return false; \}\n#endif/.test(cpp.replace(/\r/g, "")), true);

done();
