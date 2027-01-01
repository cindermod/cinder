// Message context menu patches. See context_menu.h for the API.
//
// How Phoenix builds the menu (2.0.101321):
//   message_menu_next(out, iter) is Iterator::next over (kind: u8, flag: u8) pairs; for each it calls
//   message_menu_item(out, ctx = *(iter + 0x20), kind, flag) (through a `mov rdx, [rdx]` thunk), which
//   writes one item (or tag -1, none).
//   An item is 0x210 bytes:
//     +0x000 u64 tag (2 = plain item, 1 = row/submenu, -1 = none)
//     +0x010 Rc<dyn Fn(click)>  data pointer, +0x018 its vtable {drop, size, align, call_once, call_mut, call}
//     +0x0b0 SmolStr label (tag byte 24 = &'static str at +0xb8/+0xc0)
//     +0x0c8 SmolStr id    (inline: tag byte = length, bytes follow), e.g. "reply"
//     +0x1e8 u16 icon (index into the icon enum, see phoenix_icon)
//     +0x1f2 u8  disabled (1 = greyed out, no click; Phoenix sets it on "Mark As Read" with nothing
//                unread: setter 0x135e2e8 stores !enabled at content +0x1d2, content = item +0x20)
//     +0x1fd u8  variant (2 = danger, as on "Report Message")
//   ctx + 0x38 points at the message, whose first field is its id.
//
// Hiding: the builder hook answers "none" for hidden kinds without building them.
// Adding: when the iterator runs out, the hook builds a donor item (a stock item such as reply) and
// turns it into ours: new label/id/icon, and the click closure keeps its allocation but gets our
// vtable, whose call slots dispatch to the plugin. Drop/size/align stay the donor's, so Phoenix frees
// the closure exactly as before.
// 2.0.101652 has no message_menu_next: the loop is inlined into message_menu_collect(out_vec, iter),
// which gathers one group into a Vec. There the hook gives the iterator a longer list of pairs, with
// reserved kinds (kExtraKind + n) at the end that the builder hook answers with our items; Phoenix
// grows its own Vec. The builder takes &ctx there (one more pointer), and an item is 0x218 bytes;
// its disabled flag is at +0x1fb (the user menu's "Mark As Read", inlined at 0x179d610), variant at
// +0x206: on both builds disabled = variant - 0xb.
// 2.0.101989 keeps message_menu_collect but its list holds 16-byte entries (kind at +0, flag at +1,
// a payload at +8 that only copy-project-id reads), and the builder (message_menu_entry_item) takes
// a pointer to one: (out, &ctx, &entry). The hooks then pass entries instead of pairs: Phoenix's own
// as they are, ours (and the donors') as {kind, flag, 0...}. Items are 0x220 bytes; the kinds moved
// (0 is add-reaction there), so kKindTable is disproved by the first ids learned and stays off.
// 2.0.102221 on Linux, canary 2.0.102307 on Windows: the builder takes the context itself again,
// (out, ctx, &entry), and items are 0x270 bytes with every part moved and a second icon, which stock items
// show with the first; the fields menu_item_* say where the parts are (core/menu_layout.h). In such a map
// message_menu_collect has another name, message_menu_collect_direct: an older Cinder would read every
// message id from the wrong place, so it finds no function and leaves its entries out.
// The id/label layout is checked on every item before use and the icon/danger offsets against the
// stock items' own icons (core/menu_item_style.h); anything that does not match turns that part off.
#include "core/context_menu.h"
#include "core/menu_item_style.h"
#include "core/menu_layout.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "core/hook_batch.h"
#include "core/symbols.h"
#include "core/utf8_text.h"
#ifdef __APPLE__
// macOS (arm64): the builder and collector return through x8; their hooks keep the Windows shape
// through the entry/call thunks of platform/mac/native_page_mac.cpp. Reads of Phoenix memory use
// mac_safe_read instead of SEH_TRY. See docs/mac-ui-abi.md.
#include "platform/mac/native_page_mac.h"
#include <mach-o/loader.h>
#include <time.h>
using ULONGLONG = unsigned long long;
static ULONGLONG GetTickCount64() { return clock_gettime_nsec_np(CLOCK_UPTIME_RAW) / 1000000; }
#else
// Windows, and Linux through platform/linux/include/windows.h (SEH_TRY guards faults on both).
#include <windows.h>
#include "core/seh.h"
#endif
#include <atomic>
#include <cstring>
#include <map>
#include <memory>
#include <mutex>
#include <set>

#include "core/log.h"
#include "core/log_clean.h"
void click_actions_note_menu(uint8_t* ctx);   // ui/click_actions.cpp

namespace {

using build_t = uint8_t*(__fastcall*)(uint8_t* out, uint8_t* ctx, uint8_t kind, uint32_t flag);
using build_ref_t = uint8_t*(__fastcall*)(uint8_t* out, uint8_t* ctx, const uint8_t* entry);
using next_t = uint8_t*(__fastcall*)(uint8_t* out, uint8_t* iter);

constexpr uint64_t kNone = ~0ull;
constexpr size_t kData = 0x10, kVtable = 0x18;
// Item layout and context offsets: the 2.0.101321 values on that build; on any other build the
// item fields are learned from the first built items (discover) and the context offsets come from
// the patcher (cinder_field). 0 = not known yet.
size_t kLabel = 0, kId = 0, kIcon = 0, kVariant = 0;
size_t kIcon2 = 0;   // the icon 2.0.102221 added, always known with the others; 0 = none on this build
size_t kCtxMessage = 0;
// Both fixed by the patcher's finders for message_menu_next and message_menu_collect.
constexpr size_t kIterPtr = 0x8, kIterEnd = 0x18, kIterCtx = 0x20;
constexpr uint8_t kExtraKind = 0xc0;   // Phoenix's kinds stay below kKinds
constexpr size_t kMaxExtra = 0x100 - kExtraKind;
bool g_ctx_indirect = false;           // the builder gets &ctx instead of ctx
constexpr size_t kEntryMax = 16;
size_t g_entry = 2;                    // bytes per menu entry: (kind, flag) pairs, or 16 (by reference)
constexpr size_t kScan = 0x210;   // bytes of a built item searched for its fields
constexpr uint8_t kSmolStatic = 24, kSmolInlineMax = 23;
constexpr int kKinds = 64;
const char* const kDonors[] = {"reply", "copy-text", "copy-link", "tts", "copy-id", "report"};

build_t g_build_orig = nullptr;
build_ref_t g_build_ref_orig = nullptr;   // 2.0.101989: the builder takes &entry

// Phoenix's builder for one kind, in whichever form this build has.
uint8_t* call_build(uint8_t* out, uint8_t* arg, uint8_t kind, uint32_t flag) {
    if (!g_build_ref_orig) return g_build_orig(out, arg, kind, flag);
    alignas(16) uint8_t entry[kEntryMax] = {};
    entry[0] = kind;
    entry[1] = (uint8_t)flag;
    return g_build_ref_orig(out, arg, entry);
}
next_t g_next_orig = nullptr;
next_t g_collect_orig = nullptr;   // same signature, `out` is a Vec

struct Patch { std::string plugin; std::string source; MessageMenuPatch fn; };
std::mutex g_patches_mu;
std::vector<Patch> g_patches;

// kind = position in Phoenix's item-id list + 1 (kind 0 is the quick reaction row). Used for kinds whose
// items cannot be read (submenus such as reminder/apps); trusted only while every id learned from a
// built item agrees with it, and on a build other than the baseline only once kTableProof ids did.
// "" = not known (7 and 9: the guild-official items are in there).
const char* const kKindTable[] = {"", "add-reaction", "edit", "reply", "forward", "thread", "copy-text", "",
    "pin", "", "publish", "bookmark", "reminder", "apps", "resend", "mark-unread",
    "configure", "copy-link", "share-link", "tts", "end-poll-early", "view-interaction-info", "remove-emoji-reactions",
    "remove-reactions", "delete", "report", "staff-test-message-report", "report-to-mod", "copy-id"};
constexpr int kKindTableSize = sizeof(kKindTable) / sizeof(kKindTable[0]);
std::atomic<bool> g_table_ok{false};
bool g_table_bad = false;
int g_table_agreed = 0;
constexpr int kTableProof = 5;
// Our items go at the end of the section holding these (Phoenix's main group).
const char* const kMainSection[] = {"copy-text", "copy-link", "share-link", "tts", "mark-unread", "bookmark"};

// Learned from built items: kind -> stock id, last flag seen per kind.
std::string g_kind_id[kKinds];
uint32_t g_kind_flag[kKinds];
bool g_kind_seen[kKinds];
std::atomic<bool> g_layout_ok{false};   // set once kLabel and kId are known
int g_icons = 0;     // 0 unchecked, 1 ok, -1 off
int g_danger = 0;    // same
bool g_style_fixed = false;   // the baseline's checked offsets, or the map's (kVariant trusted before learning)
bool g_layout_fields = false; // the map gave every offset (menu_item_*)

// Phoenix's disabled flag: by the item size nav_menus.cpp learned (checked on 2.0.101321 and
// 2.0.101652, where it is also the variant offset - 0xb; a variant that disagrees turns it off).
// 0 = not known (no size, e.g. on macOS): a disabled item then only loses its click.
std::atomic<size_t> g_disabled_by_size{0};
size_t disabled_offset() {
    constexpr size_t kFromVariant = 0xb;
    size_t by_size = g_disabled_by_size.load();
    if (g_layout_fields) return by_size;   // the finder read both, each from its own code
    size_t by_variant = kVariant && (g_danger == 1 || g_style_fixed) ? kVariant - kFromVariant : 0;
    if (by_size && by_variant && by_size != by_variant) {
        static std::atomic<bool> told{false};
        if (!told.exchange(true)) vp_log("menu: disabled flag at +%#zx by size but +%#zx by variant, disabled style off", by_size, by_variant);
        return 0;
    }
    return by_size;
}

// ---- icons
std::vector<std::string> g_icon_names;   // index = enum value
std::once_flag g_icon_once;

void load_icon_names() {
    const uint8_t* p = cinder_symbol("icon_names");
    if (!p) return;
    g_icon_names.push_back("A");   // variant 0, just before the list
    std::string cur;
    for (size_t i = 0; i < 64 * 1024; i++) {
        uint8_t c = p[i];
        if (c == ' ' || c < 0x20 || c > 0x7e) {
            if (!cur.empty()) g_icon_names.push_back(cur);
            cur.clear();
            if (c != ' ') break;
        } else cur += (char)c;
    }
    vp_log("menu: %zu icon names", g_icon_names.size());
}

// ---- click dispatch
struct Click {
    const uint8_t* data = nullptr;
    const uint64_t* orig_vt = nullptr;
    std::shared_ptr<std::function<void(uint64_t)>> fn;
    uint64_t message = 0;
    std::string id;
};
std::mutex g_clicks_mu;
Click g_clicks[256];
unsigned g_click_next = 0;
std::map<const uint64_t*, uint64_t*> g_vtables;   // donor vtable -> ours (never freed)

bool find_click(const uint8_t* self, Click& out) {
    std::lock_guard<std::mutex> lk(g_clicks_mu);
    for (unsigned k = 0; k < 256; k++) {
        const Click& c = g_clicks[(g_click_next + 255 - k) % 256];
        if (c.data && (c.data == self || c.data + 0x10 == self)) { out = c; return true; }
    }
    return false;
}

void run_click(const Click& c) {
    vp_log("menu: click %s on message %llu", c.id.c_str(), (unsigned long long)c.message);
    try { if (c.fn && *c.fn) (*c.fn)(c.message); }
    catch (const std::exception& e) { vp_log("menu: %s threw: %s", c.id.c_str(), cinder_error_kind(e).c_str()); }
    catch (...) {
#ifdef __linux__
        cinder_exception_stopped(__builtin_return_address(0));   // a panic of Phoenix's: the action may call it (a profile)
#endif
        vp_log("menu: %s threw", c.id.c_str());
    }
}

thread_local void* t_click[3] = {};

void* __fastcall thunk_call(uint8_t* self, void* a, void* b, void* d) {
    Click c;
    void* saved[3] = {t_click[0], t_click[1], t_click[2]};
    t_click[0] = a;   // the closure's arguments, for actions that call into Phoenix
    t_click[1] = b;
    t_click[2] = d;
    if (find_click(self, c)) run_click(c);
    else vp_log("menu: click on an unknown closure %p", (void*)self);
    memcpy(t_click, saved, sizeof saved);
    return nullptr;
}

void* __fastcall thunk_call_once(uint8_t* self, void* a, void* b, void* d) {
    Click c;
    bool known = find_click(self, c);
    thunk_call(self, a, b, d);
    // drop_in_place, as the original. Rust leaves the slot NULL for a closure without drop glue (the
    // user and channel menus' closures), and skips it then.
    if (known && c.orig_vt && c.orig_vt[0]) ((void(__fastcall*)(void*))c.orig_vt[0])(self);
    return nullptr;
}

uint64_t* vtable_for(const uint64_t* donor) {
    std::lock_guard<std::mutex> lk(g_clicks_mu);
    auto it = g_vtables.find(donor);
    if (it != g_vtables.end()) return it->second;
    uint64_t* vt = new uint64_t[6]{donor[0], donor[1], donor[2], (uint64_t)&thunk_call_once, (uint64_t)&thunk_call,
                                   (uint64_t)&thunk_call};
    g_vtables[donor] = vt;
    return vt;
}

// ---- reading Phoenix memory (no C++ objects in SEH_TRY functions)
#ifndef __APPLE__
uint8_t* read_iter_ctx(const uint8_t* iter) {
    SEH_TRY { return *(uint8_t* const*)(iter + kIterCtx); } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return nullptr; }
}

uint64_t read_message_id(const uint8_t* ctx) {
    SEH_TRY {
        const uint64_t* m = *(const uint64_t* const*)(ctx + kCtxMessage);
        return m ? *m : 0;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return 0; }
}

// Inline SmolStr -> chars; false if not inline.
bool read_inline_id(const uint8_t* item, char* buf /*24*/) {
    SEH_TRY {
        uint8_t n = item[kId];
        if (n > kSmolInlineMax) return false;
        for (uint8_t i = 0; i < n; i++) {
            char c = (char)item[kId + 1 + i];
            if (c < 0x20 || c > 0x7e) return false;
            buf[i] = c;
        }
        buf[n] = 0;
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}
#else
uint8_t* read_iter_ctx(const uint8_t* iter) {
    uint8_t* p = nullptr;
    return mac_safe_read(&p, iter + kIterCtx, sizeof p) ? p : nullptr;
}

uint64_t read_message_id(const uint8_t* ctx) {
    const uint64_t* m = nullptr;
    uint64_t id = 0;
    if (!mac_safe_read(&m, ctx + kCtxMessage, sizeof m) || !m) return 0;
    return mac_safe_read(&id, m, sizeof id) ? id : 0;
}

bool read_inline_id(const uint8_t* item, char* buf /*24*/) {
    uint8_t s[24];
    if (!mac_safe_read(s, item + kId, sizeof s)) return false;
    uint8_t n = s[0];
    if (n > kSmolInlineMax) return false;
    for (uint8_t i = 0; i < n; i++) {
        char c = (char)s[1 + i];
        if (c < 0x20 || c > 0x7e) return false;
        buf[i] = c;
    }
    buf[n] = 0;
    return true;
}
#endif

// ---- per-menu patch results (the menu rebuilds every frame while open)
struct MenuCache { uint64_t message = 0; ULONGLONG at = 0; MessageMenu menu; std::set<std::string> hide; };
thread_local MenuCache t_menu;

const MenuCache& menu_for(uint64_t message) {
    ULONGLONG now = GetTickCount64();
    if (t_menu.message == message && now - t_menu.at < 250) return t_menu;
    t_menu = MenuCache{};
    t_menu.message = message;
    t_menu.at = now;
    t_menu.menu.message_id = message;
    std::vector<Patch> patches;
    { std::lock_guard<std::mutex> lk(g_patches_mu); patches = g_patches; }
    for (const Patch& p : patches) {
        // Without a saved choice the plugin's own default counts (cinder_settings_know, before any plugin's patch is
        // added): on for the required ones, which have no switch. "debug" is the Mac debug channel's test item, no plugin;
        // "js" is every JS plugin's (core/js.cpp), which looks at each one itself.
        if (p.source != "debug" && p.source != "js" && !cinder_plugin_enabled(p.plugin.c_str(), false)) continue;
        try { p.fn(t_menu.menu); }
        catch (...) {
#ifdef __linux__
            cinder_exception_stopped(__builtin_return_address(0));   // a panic of Phoenix's
#endif
            vp_log("menu: patch of %s threw", p.plugin.c_str());
        }
    }
    t_menu.hide.insert(t_menu.menu.hide.begin(), t_menu.menu.hide.end());
    return t_menu;
}

}  // namespace
std::vector<MenuItem> context_menu_message_items(uint64_t message_id) { return menu_for(message_id).menu.add; }
namespace {

bool hidden(uint8_t* ctx, const std::string& id) {
    if (id.empty() || !g_layout_ok) return false;
    uint64_t m = read_message_id(ctx);
    return m && menu_for(m).hide.count(id);
}

// ---- learning the item layout on a build other than the baseline
// An item's id is an inline SmolStr ("reply": length byte, then the text, rest zero) and its
// label a static SmolStr (tag 24, then &str pointer and length); both sit at 8-aligned offsets.
// Offsets that hold such values in every item seen so far, with different ids, are the fields.
std::set<size_t> g_id_cand, g_label_cand;
int g_items_seen = 0;
std::string g_first_id;
MenuStyleLearner g_style;   // the icon and danger offsets
uint8_t* g_exe_lo_cm = nullptr; uint8_t* g_exe_hi_cm = nullptr;

#ifndef __APPLE__
bool copy_item(const uint8_t* out, uint8_t* buf) {
    SEH_TRY { memcpy(buf, out, kScan); return true; } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}
#else
bool copy_item(const uint8_t* out, uint8_t* buf) { return mac_safe_read(buf, out, kScan); }
#endif

bool id_at(const uint8_t* it, size_t o, std::string* id) {
    uint8_t n = it[o];
    if (n < 3 || n > kSmolInlineMax) return false;
    for (uint8_t i = 0; i < n; i++) {
        char c = (char)it[o + 1 + i];
        if (!((c >= 'a' && c <= 'z') || c == '-')) return false;
    }
    for (size_t i = n + 1; i < 24; i++) if (it[o + i]) return false;
    if (id) id->assign((const char*)it + o + 1, n);
    return true;
}

bool label_at(const uint8_t* it, size_t o) {
    if (it[o] != kSmolStatic) return false;
    uint8_t* p = *(uint8_t* const*)(it + o + 8);
    uint64_t n = *(const uint64_t*)(it + o + 16);
    return p >= g_exe_lo_cm && p + n <= g_exe_hi_cm && n >= 1 && n <= 64;
}

void discover(const uint8_t* out, uint8_t kind) {
    uint8_t it[kScan];
    if (!copy_item(out, it)) return;
    std::set<size_t> ids, labels;
    std::string id;
    for (size_t o = 0x20; o + 24 <= kScan; o += 8) {
        if (id_at(it, o, nullptr)) ids.insert(o);
        if (label_at(it, o)) labels.insert(o);
    }
    if (g_items_seen++ == 0) { g_id_cand = ids; g_label_cand = labels; }
    else {
        std::set<size_t> a, b;
        for (size_t o : g_id_cand) if (ids.count(o)) a.insert(o);
        for (size_t o : g_label_cand) if (labels.count(o)) b.insert(o);
        g_id_cand = a; g_label_cand = b;
    }
    if (g_id_cand.size() == 1 && g_items_seen == 1) id_at(it, *g_id_cand.begin(), &g_first_id);
    if (g_id_cand.empty() || g_label_cand.empty()) {
        vp_log("menu: item layout not recognised (kind %u), menu patches off", kind);
        g_items_seen = -1000000;   // stop trying
        return;
    }
    if (g_id_cand.size() == 1 && g_label_cand.size() == 1 && g_items_seen >= 2) {
        std::string cur;
        id_at(it, *g_id_cand.begin(), &cur);
        if (cur == g_first_id) return;   // the same id twice proves nothing; wait for another
        kId = *g_id_cand.begin();
        kLabel = *g_label_cand.begin();
        g_layout_ok = true;
        vp_log("menu: item layout learned: label +%#zx, id +%#zx", kLabel, kId);
    }
}

// Icon and danger variant (core/menu_item_style.h): from the stock items whose icon is known. An
// offset ui/nav_menus.cpp took from a fresh item is checked by the same items.
void learn_style(const uint8_t* out, const char* id) {
    const char* name = menu_stock_icon(id);
    uint8_t it[kScan];
    if (!name || (g_style.icon() && g_style.variant()) || !copy_item(out, it)) return;
    bool had_icon = g_style.icon(), had_variant = g_style.variant();
    g_style.see(id, phoenix_icon(name), it, kId + 24, kScan);
    if (!had_icon && g_style.icon()) {
        if (kIcon && kIcon != g_style.icon())
            vp_log("menu: icon at +%#zx, not +%#zx as taken from a fresh item", g_style.icon(), kIcon);
        kIcon = g_style.icon();
        g_icons = 1;
        vp_log("menu: icon +%#zx, learned from %s and the items before it", kIcon, id);
    }
    if (!had_variant && g_style.variant()) {
        kVariant = g_style.variant();
        g_danger = 1;
        vp_log("menu: danger variant +%#zx, learned from %s", kVariant, id);
    }
}

// The baseline's fixed offsets and the map's, checked on the first reply and red item.
void check_style(const uint8_t* out, const char* id) {
    const bool red = menu_danger_id(id);
    if (!red && strcmp(id, "reply")) return;
    uint16_t icon = menu_u16(out + kIcon);
    int want = phoenix_icon(menu_stock_icon(id));
    if (g_icons >= 0) {
        g_icons = (want >= 0 && icon == want) ? 1 : -1;
        if (g_icons < 0) vp_log("menu: %s icon %u != %d, custom icons off", id, icon, want);
    }
    if (g_danger < 0) return;
    uint8_t variant = out[kVariant];
    if (variant != (red ? 2 : 0)) { g_danger = -1; vp_log("menu: %s variant byte %u unexpected, danger style off", id, variant); }
    else if (red) g_danger = 1;
}

// Called after the stock builder produced an item: learn its id, check the layout.
void learn(uint8_t* out, uint8_t kind) {
    if (*(uint64_t*)out != 2) return;
    if (!g_layout_ok) {
        if (g_items_seen >= 0) discover(out, kind);
        if (!g_layout_ok) return;
    }
    char id[24];
    // Off for good: without g_items_seen < 0 the next item would run discover() again and could
    // turn the patches back on with a layout this item just disproved.
    if (!read_inline_id(out, id)) {
        g_items_seen = -1000000;
        if (g_layout_ok.exchange(false)) vp_log("menu: item id of kind %u is not an inline SmolStr, menu patches off", kind);
        return;
    }
    if (out[kLabel] != kSmolStatic) {
        g_items_seen = -1000000;
        if (g_layout_ok.exchange(false)) vp_log("menu: label of kind %u (%s) is not a static SmolStr, menu patches off", kind, id);
        return;
    }
    if (!g_kind_seen[kind]) {
        g_kind_seen[kind] = true;
        g_kind_id[kind] = id;
        vp_log("menu: kind %u = %s", kind, id);
        const char* expected = kind < kKindTableSize ? kKindTable[kind] : "";
        if (!*expected) {   // the table makes no claim about this one
        } else if (strcmp(expected, id)) {
            g_table_ok = false;
            if (!g_table_bad) vp_log("menu: kind table disagrees (%u is %s, not %s), only learned ids are used", kind, id, expected);
            g_table_bad = true;
        } else if (!g_table_bad && ++g_table_agreed >= kTableProof) g_table_ok = true;
    }
    if (g_style_fixed) check_style(out, id);
    else learn_style(out, id);
}

const char* kind_id(uint8_t kind) {
    if (kind >= kKinds) return "";
    if (g_kind_seen[kind]) return g_kind_id[kind].c_str();
    return g_table_ok && kind < kKindTableSize ? kKindTable[kind] : "";
}

thread_local uint8_t t_last_kind = 0xff;   // kind of the last item the builder produced

bool build_extra(uint8_t* out, uint8_t* arg, size_t n);

// The context `arg` points to; null on a fault. A function of its own so that ctx_of's `arg`,
// which it also returns as is, does not live across the guard (core/seh.h).
uint8_t* read_ctx_ptr(uint8_t* arg) {
#ifndef __APPLE__
    SEH_TRY { return *(uint8_t**)arg; } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return nullptr; }
#else
    uint8_t* p = nullptr;
    return mac_safe_read(&p, arg, sizeof p) ? p : nullptr;
#endif
}

// `arg` is what Phoenix passes the builder: the menu context, or a pointer to it (g_ctx_indirect).
uint8_t* ctx_of(uint8_t* arg) { return g_ctx_indirect ? read_ctx_ptr(arg) : arg; }

// `entry`: Phoenix's own entry when the builder takes one (passed on as it is), else null.
uint8_t* build_common(uint8_t* out, uint8_t* arg, uint8_t kind, uint32_t flag, const uint8_t* entry) {
    auto orig = [&] { return entry ? g_build_ref_orig(out, arg, entry) : call_build(out, arg, kind, flag); };
    if (kind >= kExtraKind) {   // ours (collect_hook); Phoenix's jump table has no such kind
        if (!build_extra(out, arg, kind - kExtraKind)) *(uint64_t*)out = kNone;
        return out;
    }
    uint8_t* ctx = ctx_of(arg);
    if (!ctx) return orig();
#ifndef __APPLE__
    click_actions_note_menu(ctx);
#endif
    if (kind < kKinds) {
        g_kind_flag[kind] = flag;
        if (hidden(ctx, kind_id(kind))) {
            *(uint64_t*)out = kNone;
            return out;
        }
    }
    uint8_t* r = orig();
    if (*(uint64_t*)out != kNone) t_last_kind = kind;
    if (kind < kKinds && !g_kind_seen[kind]) {
        learn(out, kind);
        // first sighting of a hidden kind: it was built already, drop it from the menu (one Rc leaks, once)
        if (g_kind_seen[kind] && hidden(ctx, g_kind_id[kind])) *(uint64_t*)out = kNone;
    } else if (kind < kKinds && (g_icons == 0 || g_danger == 0)) {
        learn(out, kind);
    }
    return r;
}

uint8_t* __fastcall build_hook(uint8_t* out, uint8_t* arg, uint8_t kind, uint32_t flag) {
    return build_common(out, arg, kind, flag, nullptr);
}

[[maybe_unused]] uint8_t* __fastcall build_hook_ref(uint8_t* out, uint8_t* arg, const uint8_t* entry) {
    return build_common(out, arg, entry[0], entry[1], entry);
}

// Turn a freshly built donor item into `item`.
void convert(uint8_t* out, const MenuItem& item, uint64_t message, bool layout_known = false) {
    static std::mutex intern_mu;
    static std::set<std::string> interned;   // labels must outlive every menu
    const std::string* label;
    { std::lock_guard<std::mutex> lk(intern_mu); label = &*interned.insert(item.label).first; }
    out[kLabel] = kSmolStatic;
    *(const char**)(out + kLabel + 8) = label->data();
    *(uint64_t*)(out + kLabel + 16) = label->size();

    size_t n = utf8_cut(item.id, kSmolInlineMax).size();
    memset(out + kId, 0, 24);
    out[kId] = (uint8_t)n;
    memcpy(out + kId + 1, item.id.data(), n);

    // Without an icon of its own (or with a name this build lacks) an item shows none, not the donor's.
    if (kIcon && (g_icons == 1 || layout_known)) {
        int icon = item.icon.empty() ? -1 : phoenix_icon(item.icon);
        *(uint16_t*)(out + kIcon) = icon >= 0 ? (uint16_t)icon : kMenuIconNone;
        if (kIcon2) *(uint16_t*)(out + kIcon2) = *(uint16_t*)(out + kIcon);
    }
    if (kVariant && (g_danger == 1 || layout_known)) out[kVariant] = item.danger ? 2 : 0;
    // Always written where known: a donor item may have been disabled itself.
    if (size_t kd = disabled_offset()) out[kd] = item.disabled ? 1 : 0;

    const uint64_t* donor_vt = *(const uint64_t**)(out + kVtable);
    uint8_t* data = *(uint8_t**)(out + kData);
    *(uint64_t**)(out + kVtable) = vtable_for(donor_vt);
    std::lock_guard<std::mutex> lk(g_clicks_mu);
    Click& c = g_clicks[g_click_next++ % 256];
    // A disabled item's action never runs, flag or not.
    auto fn = item.disabled ? std::function<void(uint64_t)>() : item.action;
    c = Click{data, donor_vt, std::make_shared<std::function<void(uint64_t)>>(std::move(fn)), message, item.id};
}

// A donor's click closure as convert() takes it over: Rc data at +0x10 and its vtable at +0x18
// {drop, size, align, call_once, call_mut, call}, the vtable and its calls inside Phoenix's image.
// Checked once, on the first donor (Windows' offsets, also those of the Linux builds' item
// constructor: `mov [item + 0x10], rc; lea rax, [rip + vtable]; mov [item + 0x18], rax`); anything
// else turns plugin items off rather than swap a pointer that is not a vtable.
int g_donor_ok = 0;   // 0 unchecked, 1 ok, -1 off
bool in_image(uint64_t p) { return p >= (uint64_t)g_exe_lo_cm && p < (uint64_t)g_exe_hi_cm; }
#ifndef __APPLE__
bool read_vtable(const uint64_t* vt, uint64_t* buf /*6*/) {
    SEH_TRY { memcpy(buf, vt, 6 * sizeof(uint64_t)); return true; } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}
#else
bool read_vtable(const uint64_t* vt, uint64_t* buf /*6*/) { return mac_safe_read(buf, vt, 6 * sizeof(uint64_t)); }
#endif
bool donor_ok(const uint8_t* out) {
    if (g_donor_ok) return g_donor_ok > 0;
    uint64_t data = *(const uint64_t*)(out + kData), vt = *(const uint64_t*)(out + kVtable), v[6];
    bool ok = data > 0x10000 && in_image(vt) && read_vtable((const uint64_t*)vt, v) && (!v[0] || in_image(v[0])) &&
              v[1] < 0x10000 && v[2] && v[2] <= 64 && !(v[2] & (v[2] - 1)) && in_image(v[3]) && in_image(v[4]) &&
              in_image(v[5]);
    g_donor_ok = ok ? 1 : -1;
    if (!ok) vp_log("menu: a stock item's click is not an Rc<dyn Fn> at +%#zx/+%#zx, plugin menu items off", kData, kVtable);
    return ok;
}

bool build_donor(uint8_t* out, uint8_t* arg) {
    if (g_donor_ok < 0) return false;
    for (const char* id : kDonors) {
        int k = 0;
        while (k < kKinds && !(g_kind_seen[k] && g_kind_id[k] == id)) k++;
        if (k == kKinds) continue;
        call_build(out, arg, (uint8_t)k, g_kind_flag[k]);
        if (*(uint64_t*)out == 2) {
            if (donor_ok(out)) return true;
            *(uint64_t*)out = kNone;   // the item leaks once
            return false;
        }
        // tag 1 (row/submenu) items are not donors; leave none and try the next kind
        *(uint64_t*)out = kNone;
    }
    return false;
}

// Each menu section has its own iterator; they are interleaved. Per iterator: whether it is the main
// section and how many of our items it has appended.
// Phoenix builds the message menu with an outer iterator that yields each group's first item and
// an inner one per group for the rest. Plugin items go at the end of the main group's inner
// iterator. The outer one also yields one main-section item (the main group's first, copy-text) and
// returns None for a group whose first item a plugin hid, so an iterator counts as the main group's
// only after two main-section items.
struct IterState { uint8_t* iter; uint8_t mains; bool main; size_t added; };
thread_local IterState t_iters[16];

IterState* iter_state(uint8_t* iter, bool create) {
    for (IterState& s : t_iters) if (s.iter == iter) return &s;
    if (!create) return nullptr;
    for (IterState& s : t_iters) if (!s.iter) { s = {iter, 0, false, 0}; return &s; }
    t_iters[0] = {iter, 0, false, 0};
    return &t_iters[0];
}

bool is_main_kind(uint8_t kind) {
    const char* id = kind_id(kind);
    for (const char* m : kMainSection) if (!strcmp(id, m)) return true;
    return false;
}

uint8_t* __fastcall next_hook(uint8_t* out, uint8_t* iter) {
    t_last_kind = 0xff;
    uint8_t* r = g_next_orig(out, iter);
    if (*(uint64_t*)out != kNone) {
        IterState* st = iter_state(iter, true);
        if (st->added) *st = {iter, 0, false, 0};   // address reused by a new menu build
        if (t_last_kind != 0xff && is_main_kind(t_last_kind) && ++st->mains >= 2) st->main = true;
        return r;
    }
    IterState* st = iter_state(iter, false);
    if (!st) return r;
    if (st->main && g_layout_ok) {
        uint8_t* ctx = read_iter_ctx(iter);
        uint64_t message = ctx ? read_message_id(ctx) : 0;
        if (message) {
            const MenuCache& mc = menu_for(message);
            if (st->added < mc.menu.add.size()) {
                const MenuItem& item = mc.menu.add[st->added++];
                if (build_donor(out, ctx)) { convert(out, item, message); return r; }
                vp_log("menu: no donor item for %s", item.id.c_str());
            }
        }
    }
    *(uint64_t*)out = kNone;
    st->iter = nullptr;   // exhausted: forget it
    return r;
}

// ---- message_menu_collect: one call gathers one group, so the group is known from its kinds.
struct Extra { uint64_t message = 0; size_t count = 0; };
thread_local Extra t_extra;

bool build_extra(uint8_t* out, uint8_t* arg, size_t n) {
    if (!t_extra.message || n >= t_extra.count) return false;
    const MenuCache& mc = menu_for(t_extra.message);
    if (n >= mc.menu.add.size()) return false;
    const MenuItem& item = mc.menu.add[n];
    if (!build_donor(out, arg)) { vp_log("menu: no donor item for %s", item.id.c_str()); return false; }
    convert(out, item, t_extra.message);
    return true;
}

constexpr size_t kMaxPairs = kKinds;

// Copies the iterator's entries (g_entry bytes each); returns their number, 0 if they are not as
// expected.
#ifndef __APPLE__
size_t read_pairs(const uint8_t* iter, uint8_t* buf /*g_entry * kMaxPairs*/) {
    const size_t E = g_entry;
    SEH_TRY {
        const uint8_t* p = *(const uint8_t* const*)(iter + kIterPtr);
        const uint8_t* e = *(const uint8_t* const*)(iter + kIterEnd);
        if (!p || e <= p || (e - p) % E || (size_t)(e - p) > E * kMaxPairs) return 0;
        size_t n = (e - p) / E;
        memcpy(buf, p, E * n);
        for (size_t i = 0; i < n; i++) if (buf[E * i] >= kKinds) return 0;
        return n;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return 0; }
}
#else
size_t read_pairs(const uint8_t* iter, uint8_t* buf /*g_entry * kMaxPairs*/) {
    const size_t E = g_entry;
    const uint8_t* pe[3];   // iter+8: cur, iter+0x10, iter+0x18: end
    if (!mac_safe_read(pe, iter + kIterPtr, sizeof pe)) return 0;
    const uint8_t* p = pe[0];
    const uint8_t* e = pe[(kIterEnd - kIterPtr) / 8];
    if (!p || e <= p || (e - p) % E || (size_t)(e - p) > E * kMaxPairs) return 0;
    size_t n = (e - p) / E;
    if (!mac_safe_read(buf, p, E * n)) return 0;
    for (size_t i = 0; i < n; i++) if (buf[E * i] >= kKinds) return 0;
    return n;
}
#endif

uint8_t* __fastcall collect_hook(uint8_t* vec, uint8_t* iter) {
    // Must live until the original returns. The iterator frees its own buffer (start and capacity,
    // which stay as they are), not the range it walks.
    const size_t E = g_entry;
    alignas(16) uint8_t pairs[kEntryMax * kMaxPairs];
    size_t n = read_pairs(iter, pairs);
    int mains = 0;
    for (size_t i = 0; i < n; i++) mains += is_main_kind(pairs[E * i]);
    uint8_t* ctx = mains >= 2 && g_layout_ok ? read_iter_ctx(iter) : nullptr;
    uint64_t message = ctx ? read_message_id(ctx) : 0;
    size_t extra = message ? menu_for(message).menu.add.size() : 0;
    if (mains >= 2) {
        // Once per message (the menu is rebuilt every frame while open): what the hook saw.
        static uint64_t last;
        if (message != last) {
            last = message;
            size_t np;
            { std::lock_guard<std::mutex> lk(g_patches_mu); np = g_patches.size(); }
            vp_log("menu: collect pairs=%zu mains=%d layout=%d ctx=%p message=%llu patches=%zu extra=%zu",
                   n, mains, (int)g_layout_ok, ctx, (unsigned long long)message, np, extra);
        }
    }
    if (!extra) return g_collect_orig(vec, iter);
    if (extra > kMaxExtra) extra = kMaxExtra;
    // Each plugin item goes right after the stock item it follows in the plugin's tree (MenuItem::after:
    // Translate after copy-text, as Vencord splices it); one whose anchor is not in this group (or
    // hidden) goes at the end, as before.
    // Phoenix's entries are copied whole (a 16-byte entry may carry a payload); ours are {kind, 0...}.
    alignas(16) uint8_t ordered[kEntryMax * (kMaxPairs + kMaxExtra)];
    bool placed[kMaxExtra] = {};
    const std::vector<MenuItem>& add = menu_for(message).menu.add;
    size_t m = 0;
    auto put = [&](size_t i) {
        memset(ordered + E * m, 0, E);
        ordered[E * m] = (uint8_t)(kExtraKind + i);
        m++;
        placed[i] = true;
    };
    for (size_t k = 0; k < n; k++) {
        memcpy(ordered + E * m, pairs + E * k, E);
        m++;
        const char* id = kind_id(pairs[E * k]);
        if (*id) for (size_t i = 0; i < extra && i < add.size(); i++) if (!placed[i] && add[i].after == id) put(i);
    }
    for (size_t i = 0; i < extra; i++) if (!placed[i]) put(i);
    *(uint8_t**)(iter + kIterPtr) = ordered;
    *(uint8_t**)(iter + kIterEnd) = ordered + E * m;
    Extra saved = t_extra;
    t_extra = Extra{message, extra};
    uint8_t* r = g_collect_orig(vec, iter);
    t_extra = saved;
    return r;
}

} // namespace

int phoenix_icon(const std::string& icon) {
    std::call_once(g_icon_once, load_icon_names);
    for (size_t i = 0; i < g_icon_names.size(); i++)
        if (g_icon_names[i] == icon) return (int)i;
    if (!g_icon_names.empty()) {   // a plugin's mistake, or an icon this build no longer has: say so once
        static std::mutex mu;
        static std::set<std::string> told;
        std::lock_guard<std::mutex> lk(mu);
        if (told.size() < 50 && told.insert(icon).second) vp_log("menu: this build has no icon named %s", icon.c_str());
    }
    return -1;
}

bool context_menu_click_args(void* args[3]) {
    memcpy(args, t_click, sizeof t_click);
    return t_click[0] && t_click[1];
}

void context_menu_convert_item(uint8_t* out, const MenuItem& item) {
    if (!kLabel || !kId) return;   // layout not known on this build yet
    convert(out, item, 0, true);
}

bool context_menu_layout_known() { return kLabel && kId; }

void context_menu_note_item_layout(const MenuItemLayout& l) {
    g_disabled_by_size = l.disabled;
    // (A layout learned already that differs stays: context_menu_adopt_layout then turns nav_menus.cpp's items off.)
    if (!l.from_fields || (g_layout_ok && (kLabel != l.label || kId != l.id))) return;
    kLabel = l.label; kId = l.id; kIcon = l.icon; kIcon2 = l.icon_2; kVariant = l.danger;
    g_layout_fields = g_style_fixed = true;
    g_icons = g_danger = 1;   // until a stock item says otherwise (check_style)
    g_layout_ok = true;
    vp_log("menu: item layout from the map: label +%#zx, id +%#zx, icon +%#zx and +%#zx, danger +%#zx, disabled +%#zx",
           kLabel, kId, kIcon, kIcon2, kVariant, l.disabled);
}

// ui/nav_menus.cpp proved where a fresh item of its own keeps its label and id (on a build where it
// calls the item constructor without the baseline's wrapper): use that if the message menu has not
// learned the layout yet; false if what it learned differs. The icon's offset comes with it where
// the item size tells it, so plugin items have their icons before a message menu was ever open.
bool context_menu_adopt_layout(size_t label, size_t id, const uint8_t* fresh, size_t size) {
    size_t icon = menu_icon_by_size(size);
    if (!kIcon && menu_fresh_has_no_icon(fresh, icon)) {
        kIcon = icon;
        g_icons = 1;
        vp_log("menu: icon +%#zx from a nav menu item of %#zx bytes", kIcon, size);
    }
    if (kLabel && kId) return kLabel == label && kId == id;
    kLabel = label;
    kId = id;
    g_layout_ok = true;
    vp_log("menu: item layout from a nav menu item: label +%#zx, id +%#zx", kLabel, kId);
    return true;
}

void context_menu_add_message_patch(const char* plugin, MessageMenuPatch patch, const char* source) {
    std::lock_guard<std::mutex> lk(g_patches_mu);
    // A plugin registers from start(), which runs again each time it is re-enabled: keep one per
    // plugin and source (its JS side and its native.cpp are separate patches).
    for (auto& e : g_patches)
        if (e.plugin == plugin && e.source == source) { e.fn = std::move(patch); return; }
    g_patches.push_back({plugin, source, std::move(patch)});
}

#ifdef __APPLE__
namespace {
// Phoenix (Rust) does not zero-extend narrow arguments (the builder masks w1 itself); clang
// assumes the caller did. The hook entry takes full registers and narrows them here.
uint8_t* build_hook_mac(uint8_t* out, uint8_t* arg, uint64_t kind, uint64_t flag) {
    return build_hook(out, arg, (uint8_t)kind, (uint32_t)flag);
}

// Phoenix's image range (every segment after __PAGEZERO), for label_at.
void image_range(uint8_t* exe) {
    const auto* h = (const mach_header_64*)exe;
    const uint8_t* lc = (const uint8_t*)(h + 1);
    uint64_t text = 0, end = 0;
    for (uint32_t i = 0; i < h->ncmds; i++, lc += ((const load_command*)lc)->cmdsize) {
        const auto* seg = (const segment_command_64*)lc;
        if (seg->cmd != LC_SEGMENT_64 || !strcmp(seg->segname, "__PAGEZERO")) continue;
        if (!strcmp(seg->segname, "__TEXT")) text = seg->vmaddr;
        if (seg->vmaddr + seg->vmsize > end) end = seg->vmaddr + seg->vmsize;
    }
    g_exe_lo_cm = exe;
    g_exe_hi_cm = end > text ? exe + (end - text) : exe;
}

// A hook on a function that returns through x8: Phoenix enters through an entry thunk (x8 -> first
// argument), the original is called through a call thunk (first argument -> x8).
template <class T>
bool hook_sret(const char* name, void* c_fn, T* orig_call) {
    void* entry = mac_sret_entry(c_fn);
    void* tramp = nullptr;
    if (!entry || !cinder_hook(name, entry, &tramp)) return false;
    *orig_call = (T)mac_sret_thunk(tramp);
    return *orig_call != nullptr;
}
}  // namespace

// macOS: message_menu_item(x8 = out, x0 = &ctx, w1 = kind, w2 = flag) and
// message_menu_collect(x8 = out Vec, x0 = iter) (docs/mac-ui-abi.md); there is no
// message_menu_next. The item layout is learned from built items (this is never the baseline).
bool context_menu_install() {
    image_range(cinder_exe_base());
    int64_t cm = cinder_field("menu_ctx_message", 0x38);
    if (cm == kNoField) { vp_log("menu: message offset unknown on this build, plugin menu items off"); return false; }
    kCtxMessage = (size_t)cm;
    if (!cinder_symbol_opt("message_menu_item") || !cinder_symbol_opt("message_menu_collect")) {
        vp_log("menu: message_menu_item/collect not in the symbol map, plugin menu items off");
        return false;
    }
    g_ctx_indirect = true;
    bool ok = hook_sret("message_menu_item", (void*)&build_hook_mac, &g_build_orig) &&
              hook_sret("message_menu_collect", (void*)&collect_hook, &g_collect_orig);
    if (!ok) vp_log("menu: message context menu hooks missing, plugin menu items off");
    return ok;
}
#else
bool context_menu_install() {
    {
        g_exe_lo_cm = cinder_exe_base(); g_exe_hi_cm = cinder_exe_end();
    }
    int64_t cm = cinder_field("menu_ctx_message", 0x38);
    if (cm == kNoField) { vp_log("menu: message offset unknown on this build, plugin menu items off"); return false; }
    kCtxMessage = (size_t)cm;
    if (cinder_is_baseline()) {
        // checked on this build; learning would find the same (and logs if it does not)
        kLabel = 0xb0; kId = 0xc8; kIcon = 0x1e8; kVariant = 0x1fd;
        g_style_fixed = true;
        g_layout_ok = true;
        g_table_ok = true;
    }
    if (!cinder_symbol_opt("message_menu_item") && cinder_symbol_opt("message_menu_entry_item")) {
        // 2.0.101989: 16-byte entries, passed by reference; only message_menu_collect walks them.
        const bool direct = cinder_symbol_opt("message_menu_collect_direct") != nullptr;
        if (!direct && !cinder_symbol_opt("message_menu_collect")) {
            vp_log("menu: message_menu_entry_item without message_menu_collect, plugin menu items off");
            return false;
        }
        g_entry = 16;
        g_ctx_indirect = !direct;
        HookUnit unit;   // both or neither
        bool ok = cinder_hook("message_menu_entry_item", (void*)&build_hook_ref, (void**)&g_build_ref_orig) &&
                  (direct ? cinder_hook("message_menu_collect_direct", (void*)&collect_hook, (void**)&g_collect_orig)
                          : cinder_hook("message_menu_collect", (void*)&collect_hook, (void**)&g_collect_orig));
        vp_log(ok ? "menu: message menu entries are 16 bytes, passed by reference: hooks on"
                  : "menu: message context menu hooks missing, plugin menu items off");
        if (ok && !g_ctx_indirect) vp_log("menu: the builder takes the context itself");
        return ok;
    }
    const bool collect = !cinder_symbol_opt("message_menu_next") && cinder_symbol_opt("message_menu_collect");
    g_ctx_indirect = collect;
    HookUnit unit;   // both or neither
    bool a = cinder_hook("message_menu_item", (void*)&build_hook, (void**)&g_build_orig);
    bool b = a && (collect ? cinder_hook("message_menu_collect", (void*)&collect_hook, (void**)&g_collect_orig)
                           : cinder_hook("message_menu_next", (void*)&next_hook, (void**)&g_next_orig));
    if (!b) vp_log("menu: message context menu hooks missing, plugin menu items off");
    return b;
}
#endif
