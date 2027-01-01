// Node test: hover tooltips for icons drawn in text (ui/tooltip.cpp). An icon inside Discord's
// Tooltip in a member list decorator carries its text (data-cinder-tip in its props) to the native
// side (iconMarker's 5th argument), so PlatformIndicators' member list icons say which platform
// they are. Message platform icons on Windows keep their own labels when possible. Other
// decorations keep theirs under the time. The native side is checked by its source: hosted
// by the server list's Home button (a small fixed marker, the button left in the flow), a listener holding no Cinder state, a redraw only when the hovered icon
// changes and at most every 50 ms, a bubble only once the icon has been drawn again and gone when a
// later full redraw misses it, tooltip icon slots capped, off (logged, no toast) when what it reads
// is not where expected, a no-op on macOS. On Linux test/tooltip_native_test.cpp runs the native side.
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

const h = C.h;
// On a message, the time already has a tooltip. Only the platform icons opt in to a separate one.
const header = (hover = "1") => C.messageDecoration(JSON.stringify({ id: "9", channel_id: "8", author: { id: "2" } }), hover);
const platform = C.decorationsFactories.get("platform-indicator");
check("the registered decoration belongs to the plugin", C.ownerOf(platform), "PlatformIndicators");
const original = __native.iconMarker;
const bare = "\u2003\u{e0100}\u200c";
const plain = bare + "\u2009";
const withTip = bare + "\u{e01ef}\u2009";
const room = "\u2002";   // what a device icon in the time's small text gets besides: its size and a gap (core/inline_icons.cpp, wide_marker)
let missing = "", wide = false;
__native.iconMarker = (_p, _svg, _rgba, _size, tip) => {
    marks.push(tip);
    return (tip && tip !== missing ? withTip : plain) + (wide ? "\u2002" : "");
};
marks.length = 0;
const both = header();
check("a message sends each platform its own label", marks, ["Desktop", "Web"]);
check("no extra date lines for accepted labels", both, (withTip + room).repeat(2));
check("until the hover host responds, the time retains the labels", header(""), (withTip + room).repeat(2) + "\x1eDesktop\nWeb");
check("a disabled host retains the time fallback", header("0"), (withTip + room).repeat(2) + "\x1eDesktop\nWeb");
const host = __native.hostInfo;
for (const platform of ["linux", "macos", "unknown"]) {
    __native.hostInfo = () => JSON.stringify({ platform });
    C.hostReread();
    marks.length = 0;
    check(platform + " keeps platforms under the date", [header(), marks], [plain + plain + "\x1eDesktop\nWeb", ["", ""]]);
}
__native.hostInfo = host;
C.hostReread();
missing = "Web";
check("only a label that did not fit stays under the time", header(), withTip + room + plain + room + "\x1eWeb");
wide = true;
check("a marker that is wide already gets no more room, and still falls back only for the missing label", header(), withTip + "\u2002" + plain + "\u2002\x1eWeb");
missing = "";
check("a wider platform marker still has an individual label", header(), (withTip + "\u2002").repeat(2));
wide = false;
missing = "Web";
const another = () => h(Common.Tooltip, { text: "Desktop" }, () => "Other");
C.decorationsFactories.delete("platform-indicator");
C.decorationsFactories.set("other", another);
C.decorationsFactories.set("platform-indicator", platform);
check("a matching label from an earlier decoration survives", header().split("\x1e")[1], "Desktop\nWeb");
missing = "";
check("the platform cannot remove another decoration's text", header().split("\x1e")[1], "Desktop");
C.decorationsFactories.delete("other");
C.decorationsFactories.set("platform-indicator", () => h(Common.Tooltip, { text: "Ordinary" }, p => h("svg", { ...p, width: 16 })));
marks.length = 0;
check("a reused id does not opt another factory in", [header(), marks], [plain + "\x1eOrdinary", [""]]);
C.decorationsFactories.set("platform-indicator", platform);
__native.iconMarker = () => "";
check("no inline icons still gives the platform labels", header().split("\x1e")[1], "Desktop\nWeb");
__native.iconMarker = original;
check("the tooltip sink is cleared after the header", C.tipSink, null);

// Any decorator: an icon in a Tooltip carries its text; outside one, or not shown, none.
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

// Other message decorations still use the time's tooltip.
C.decorationsFactories.set("t", () => h(Common.Tooltip, { text: "Msg" }, p => h("svg", { ...p, width: 16 }, h("path", { d: "M3 3" }))));
marks.length = 0;
const md = C.messageDecoration(JSON.stringify({ id: "9", channel_id: "8", author: { id: "2" } }));
check("message decorations: no hover tip (the time's tooltip has it)", [md.endsWith("\x1eMsg"), marks], [true, [""]]);
C.decorationsFactories.delete("t");
C.memberListDecorators.delete("t");

const cpp = fs.readFileSync(path.join(R, "ui/tooltip.cpp"), "utf8");
const js = fs.readFileSync(path.join(R, "core/js.cpp"), "utf8");
const icons = fs.readFileSync(path.join(R, "core/inline_icons.cpp"), "utf8");
const timeSource = fs.readFileSync(path.join(R, "ui/message_header.cpp"), "utf8").replace(/\r/g, "");
const renderer = fs.readFileSync(path.join(R, "js/cinder.js"), "utf8");
const nativeTime = timeSource.slice(timeSource.indexOf("std::string decoration_for("), timeSource.indexOf("// The visible time"));
const onExpiry = cpp.slice(cpp.indexOf("ULONGLONG at = g_expire_at"), cpp.indexOf("g_expire_at = 0;", cpp.indexOf("ULONGLONG at = g_expire_at")));
check("a settled redraw with icons and no host restores the time fallback",
    [/g_host_at < at/.test(onExpiry), /g_host_known\.exchange\(false/.test(onExpiry), /hide = true/.test(onExpiry)], [true, true, true]);
check("only a valid move makes a missing host available again", /g_host_known = true;/.test(cpp) && /g_host_at = std::max/.test(cpp), true);
check("the first valid move requests a refresh even away from an icon",
    /const bool ready = g_host_known\.load[^]*?target_changed\(pos, hb, hovered, window\);[^]*?if \(!ready && g_host_known\.load[^;]+r = Redraw::NOW;/.test(cpp), true);
check("an uncached first read joins the same bounded retry when busy",
    !/if \(it == g_cache\.end\(\)\) return/.test(nativeTime) && /if \(it != g_cache\.end\(\) && it->second\.gen == gen/.test(nativeTime), true);
check("a busy script cannot reuse the previous toggle or hover mode",
    /if \(!asked\)[^]*?it->second\.gen == gen && it->second\.hover == hover/.test(nativeTime), true);
check("a busy repaint requests at most one retry per generation and hover state",
    [/retry_gen == gen && retry_hover == hover/.test(nativeTime), /native_page_request_redraw\(\)/.test(nativeTime)], [true, true]);
check("icon sizing cannot return before the tip is assigned",
    /return\s+marker\b/.test(renderer.slice(renderer.indexOf("function iconOf(node)"), renderer.indexOf("sink.splice(at, 1)"))), false);
const inject = fs.readFileSync(path.join(R, "ui/ui_inject.cpp"), "utf8");
const clicks = fs.readFileSync(path.join(R, "ui/click_actions.cpp"), "utf8");
check("iconMarker takes the tip and the theme's name (6 arguments)", [/\{"iconMarker", n_icon_marker, 6\}/.test(js), js.includes("inline_icon_marker_tip(")], [true, true]);
check("icons with a tip register their region when drawn",
    /if \(!err && tip >= 0 && tip < g_tip_count\.load\(std::memory_order_acquire\)\) cinder_tooltip_region\(draws\[i\]\.b, \*g_tips\[tip\], window, app\);/.test(icons), true);
// M5: tooltip texts have a pool of their own (a second selector), so they never take icon slots.
check("tooltip texts: their own pool, not part of the icon's key",
    [/std::to_string\(\(int\)\(size \* 4\)\) \+ '\\n' \+ theme;\n/.test(icons.replace(/\r/g, "")), /std::string\* g_tips\[kSlots\];/.test(icons),
     /if \(tip_slot >= 0\) selector\(m, tip_slot\);/.test(icons), /\*tip = \*img \? -1 : selector_at\(t \+ e, n - e\);/.test(icons), /g_tip_slots|kPlainReserve/.test(icons)],
    [true, true, true, true, false]);
// The host is the server list's Home button (left in the flow, a fixed small marker over it), not
// the account panel (an absolutely placed frame region on 2.0.101989, which a wrap moves).
check("hosted by the Home button, not the account panel",
    [/\{"rail_item", nullptr, "serverlist-above", &rail_home, nullptr, 0\.f, true\}/.test(inject), /\{"account_panel", [^}]*64\.f\}/.test(inject),
     /if \(kSites\[I\]\.tip_host\) \{\s*if \(here && [^\n]*tooltip_host\(sret\);\s*else if \(!here\) tooltip_host_skipped\(\);/.test(inject), /bool here = !kSites\[I\]\.only \|\| kSites\[I\]\.only\(a1, a2\);/.test(inject)],
    [true, true, true, true]);
// Its site is asked of ui_inject: the symbol map's head no longer matches a hooked function.
check("the host is known from ui_inject, not the hooked symbol",
    [/!ui_inject_tip_host\(\)/.test(cpp), /cinder_symbol_opt\("ui_site_/.test(cpp), /return g_hooked\[i\];/.test(inject), /if \(st == MH_OK\) \{ on\+\+; g_hooked\[i\] = true; \}/.test(inject)], [true, false, true, true]);
check("the marker is small and fixed in size, and checked both ways",
    [/constexpr float kHostSize = 4;/.test(cpp), /g_host_h = kHostSize;/.test(cpp), /std::fabs\(hb\[2\] - kHostSize\) <= 0\.5f/.test(cpp)], [true, true, true]);
// Live on 2.0.101989: no move reached the host over the DM list. The capture phase reaches every
// listener; in the bubble phase an element drawn after the host can stop the move first.
check("the host listens in the capture phase", [/if \(!g_tip_move \|\| phase != kPhaseCapture \|\| !ev \|\| !hitbox\) return;/.test(clicks), /kPhaseCapture = 1;/.test(clicks)], [true, true]);
check("the listener holds no Cinder state (constant data)", /g_push\(inter \+ g_mouse_move_list, \(void\*\)\(uintptr_t\)1, kTipMoveVtable\);/.test(clicks), true);
// M1: nothing redraws on a timer to check a shown bubble.
check("no periodic redraw while one shows", [/kVerifyMs/.test(cpp), /Never redraws to check\./.test(cpp)], [false, true]);
check("a shown bubble whose icon its redraw did not draw goes", /t - g_asked_at >= kSettleMs && g_target\.seen < g_asked_at/.test(cpp), true);
// M2: one redraw per show and per hide; a sweep costs nothing; leave + enter share one.
check("the first show waits for the mouse to rest", [/kDwellMs = 250/.test(cpp), /g_state = State::WAIT;\s*g_dwell_timer = start_timer\(kDwellMs, &dwell_timer\)/.test(cpp)], [true, true]);
check("leaving an unshown target redraws nothing; leaving a shown one redraws a little later",
    /if \(!hit\) return was_shown \? Redraw::LATER : Redraw::NONE;/.test(cpp), true);
check("a redraw already waiting covers the next", [/if \(!g_refresh_timer\) \{\s*ULONGLONG wait = std::max<ULONGLONG>\(delay/.test(cpp), /refresh\(app, r == Redraw::NOW \? 0 : kLeaveMs\)/.test(cpp)], [true, true]);
check("drawn after the last input: shown with its first redraw, else checked first",
    [/g_state = g_target\.seen > std::max\(g_dirty_at, g_changed_at\) \? State::SHOWN : State::CHECK;/.test(cpp), /m == WM_LBUTTONUP/.test(cpp)], [true, true]);
// integ19 live (2.0.101989): app_refresh_windows does not paint the DM rows again, so a check never
// saw its icon and the regions expired after every redraw.
check("a redraw that drew no icon expires nothing and hides nothing",
    [/g_last_region_at < g_expire_at\) g_expire_at = 0;/.test(cpp), /g_target\.seen < g_asked_at && g_row_other;/.test(cpp), /g_last_region_at = r\.seen;/.test(cpp)],
    [true, true, true]);
check("a click or key hides a shown bubble", /bool moved = g_dirty_at > g_asked_at;/.test(cpp), true);
check("warm only after a bubble the mouse rested for", [/if \(shown && g_rested\) g_warm_until/.test(cpp), /start_show\(true\)/.test(cpp), /start_show\(false\)/.test(cpp)], [true, true, true]);
// M3: what a full redraw did not draw expires.
check("regions a full redraw did not draw expire", [/g_expire_at = t;/.test(cpp), /return r\.seen < at; \}/.test(cpp), /if \(g_target_set && g_state == State::CHECK && t - g_asked_at >= kSettleMs\) \{[^}]*g_state = State::IDLE;\s*\}/.test(cpp)], [true, true, true]);
// M4: menus.
check("a hover that shows nothing logs where it stopped (the first steps)",
    [/kLogSteps = 16/.test(cpp), (cpp.match(/TIP_STEP\(/g) ?? []).length >= 7], [true, true]);
check("no bubble while a context menu is open",
    [/if \(g_menu_open\.load\(std::memory_order_relaxed\)\) \{\s*TIP_STEP\([^;]*\);\s*g_state = State::IDLE;\s*return false;\s*\}/.test(cpp),
     /if \(menu\) tooltip_note_menu\(\);/.test(fs.readFileSync(path.join(R, "ui/nav_menus.cpp"), "utf8"))],
    [true, true]);
// L2: the account panel's wrap is SEH-guarded, with no lock or JSON built inside it.
{
    // The marker wrap: the element stays in a plain column (in the flow); the marker is absolute,
    // inset top/left 0, kHostSize square; `any` is not taken when the marker cannot be styled.
    const np = fs.readFileSync(path.join(R, "ui/native_page.cpp"), "utf8").replace(/\r/g, "");
    const m = /int native_page_wrap_marker\(.*\) \{\n([\s\S]*?)\n\}/.exec(np);
    const body = m ? m[1] : "";
    check("the marker takes no place and leaves the element in the flow",
        [!!m, /S\[kPosition\] = 1;/.test(body), /len\(kWidth, size\);/.test(body) && /len\(kHeight, size\);/.test(body),
         body.indexOf("if (!S) return -1;") >= 0 && body.indexOf("if (!S) return -1;") < body.indexOf("F_CHILD_ANY"), /column\(d, 0\);/.test(body)],
        [true, true, true, true, true]);
}
check("the host's wrap is fault-guarded", [/return native_page_wrap_marker\(sret, kHostSize, &host_decorate, \(void\*\)node\);/.test(cpp), /if \(w == -2\) turn_off\("wrapping the server list's Home button faulted"\);/.test(cpp)], [true, true]);
// The review's L2: a marker that can't be styled turns them off (it would leak a Div every render).
check("a marker that can't be styled turns them off", /else if \(w == -1\) turn_off\(/.test(cpp), true);
// M2: the bubble hangs off the marker inside the server list; only a layer (deferred) escapes its clip.
check("no layers on the build: off, not clipped", [/if \(!native_page_layers\(\)\) \{/.test(cpp), /bool native_page_layers\(\) \{ return g_ready && g_fn\[F_DEFERRED_ANY\] != nullptr; \}/.test(fs.readFileSync(path.join(R, "ui/native_page.cpp"), "utf8"))], [true, true]);
// Live: the first regions, host renders and moves are logged (a few lines), and icons drawn while
// the last full redraw did not build Home (M1: scrolled out of a list that builds what is visible).
check("the first regions, hosts and moves are logged, a few each",
    [/if \(g_log_regions < kLogFirst\)/.test(cpp), /if \(g_log_hosts < kLogFirst && w != 0\)/.test(cpp), /if \(g_log_moves < kLogFirst\)/.test(cpp), /constexpr int kLogFirst = 2;/.test(cpp)], [true, true, true, true]);
check("icons drawn while the last full redraw did not build the host: logged at most once a minute",
    [/if \(g_last_refresh > g_host_at && r\.seen - g_last_refresh >= kSettleMs && r\.seen - g_no_host_logged_at >= kNoHostLogMs\)/.test(cpp), /kNoHostLogMs = 60000/.test(cpp), /if \(w > 0\) g_host_at = GetTickCount64\(\);/.test(cpp)], [true, true, true]);
check("no WindowFromPoint (it would call back into gpui)", /WindowFromPoint/.test(cpp), false);
check("redraws at most every 50 ms", /kMinGapMs = 50/.test(cpp), true);
check("checks what it reads, then turns off with a log line only",
    [/std::fabs\(hb\[3\] - g_host_h\) <= 0\.5f/.test(cpp), /hovered != 1 \|\| inside\(hb, pos, 1\)/.test(cpp), /turn_off\("the hitbox or the mouse position/.test(cpp), /toast/.test(cpp.replace(/^\/\/.*$/gm, ""))],
    [true, true, true, false]);
check("hidden on wheels and when Phoenix is not in front or the mouse left it", [/WM_MOUSEWHEEL/.test(cpp), /g_regions\.clear\(\);\s*if \(g_target_set\) hide = drop_target\(\);/.test(cpp), /HWND h = GetForegroundWindow\(\);/.test(cpp) && /PtInRect\(&r, p\)/.test(cpp)], [true, true, true]);
// Linux: no message hook and no thread timers. The frame hook runs the timers, and looks at one number while there are none.
check("Linux: the timers run from the frame hook, before the redraws",
    [/if \(!g_timers_on\.load\(std::memory_order_relaxed\)\) return;/.test(cpp),
     /tooltip_tick\(\);[^\n]*\n\s*if \(RedrawFrame f = g_redraw\.next\(\)/.test(fs.readFileSync(path.join(R, "ui/modal.cpp"), "utf8"))], [true, true]);
check("a no-op on macOS", /#else\nvoid cinder_tooltip_region\(const float\*, const std::string&, const void\*, void\*\) \{\}\nbool tooltip_host\(void\*\) \{ return false; \}\nvoid tooltip_host_skipped\(\) \{\}\nvoid tooltip_note_menu\(\) \{\}\n#endif/.test(cpp.replace(/\r/g, "")), true);

done();
