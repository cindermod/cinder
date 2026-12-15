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
//     +0x1fd u8  variant (2 = danger, as on "Report Message")
//   ctx + 0x38 points at the message, whose first field is its id.
//
// Hiding: the builder hook answers "none" for hidden kinds without building them.
// Adding: when the iterator runs out, the hook builds a donor item (a stock item such as reply) and
// turns it into ours: new label/id/icon, and the click closure keeps its allocation but gets our
// vtable, whose call slots dispatch to the plugin. Drop/size/align stay the donor's, so Phoenix frees
// the closure exactly as before.
// The id/label layout is checked on every item before use and the icon/danger offsets against the
// stock reply and report items; anything that does not match turns that part off.
#include "core/context_menu.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "core/symbols.h"
#include <windows.h>
#include <atomic>
#include <cstring>
#include <map>
#include <memory>
#include <mutex>
#include <set>

extern void vp_log(const char* fmt, ...);
void click_actions_note_menu(uint8_t* ctx);   // ui/click_actions.cpp

namespace {

using build_t = uint8_t*(__fastcall*)(uint8_t* out, uint8_t* ctx, uint8_t kind, uint32_t flag);
using next_t = uint8_t*(__fastcall*)(uint8_t* out, uint8_t* iter);

constexpr uint64_t kNone = ~0ull;
constexpr size_t kData = 0x10, kVtable = 0x18, kLabel = 0xb0, kId = 0xc8, kIcon = 0x1e8, kVariant = 0x1fd;
constexpr size_t kIterCtx = 0x20, kCtxMessage = 0x38;
constexpr uint8_t kSmolStatic = 24, kSmolInlineMax = 23;
constexpr int kKinds = 64;
const uint8_t kDonors[] = {3, 6, 17, 19, 28, 25};   // reply, copy-text, copy-link, tts, copy-id, report

build_t g_build_orig = nullptr;
next_t g_next_orig = nullptr;

struct Patch { std::string plugin; std::string source; MessageMenuPatch fn; };
std::mutex g_patches_mu;
std::vector<Patch> g_patches;

// kind = position in Phoenix's item-id list + 1 (kind 0 is the quick reaction row). Used for kinds whose
// items cannot be read (submenus such as reminder/apps); trusted only while every id learned from a
// built item agrees with it.
const char* const kKindTable[] = {"", "add-reaction", "edit", "reply", "forward", "thread", "copy-text", "pin",
    "guild-official-set", "guild-official-unset", "publish", "bookmark", "reminder", "apps", "resend", "mark-unread",
    "configure", "copy-link", "share-link", "tts", "end-poll-early", "view-interaction-info", "remove-emoji-reactions",
    "remove-reactions", "delete", "report", "staff-test-message-report", "report-to-mod", "copy-id"};
constexpr int kKindTableSize = sizeof(kKindTable) / sizeof(kKindTable[0]);
std::atomic<bool> g_table_ok{true};
// Our items go at the end of the section holding these (Phoenix's main group).
const char* const kMainSection[] = {"copy-text", "copy-link", "share-link", "tts", "mark-unread", "bookmark"};

// Learned from built items: kind -> stock id, last flag seen per kind.
std::string g_kind_id[kKinds];
uint32_t g_kind_flag[kKinds];
bool g_kind_seen[kKinds];
std::atomic<bool> g_layout_ok{true};
int g_icons = 0;     // 0 unchecked, 1 ok, -1 off
int g_danger = 0;    // same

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
    catch (const std::exception& e) { vp_log("menu: %s threw: %s", c.id.c_str(), e.what()); }
    catch (...) { vp_log("menu: %s threw", c.id.c_str()); }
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

// ---- reading Phoenix memory (no C++ objects in __try functions)
uint8_t* read_iter_ctx(const uint8_t* iter) {
    __try { return *(uint8_t* const*)(iter + kIterCtx); } __except (EXCEPTION_EXECUTE_HANDLER) { return nullptr; }
}

uint64_t read_message_id(const uint8_t* ctx) {
    __try {
        const uint64_t* m = *(const uint64_t* const*)(ctx + kCtxMessage);
        return m ? *m : 0;
    } __except (EXCEPTION_EXECUTE_HANDLER) { return 0; }
}

// Inline SmolStr -> chars; false if not inline.
bool read_inline_id(const uint8_t* item, char* buf /*24*/) {
    __try {
        uint8_t n = item[kId];
        if (n > kSmolInlineMax) return false;
        for (uint8_t i = 0; i < n; i++) {
            char c = (char)item[kId + 1 + i];
            if (c < 0x20 || c > 0x7e) return false;
            buf[i] = c;
        }
        buf[n] = 0;
        return true;
    } __except (EXCEPTION_EXECUTE_HANDLER) { return false; }
}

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
        if (!cinder_plugin_enabled(p.plugin.c_str(), true)) continue;
        try { p.fn(t_menu.menu); }
        catch (...) { vp_log("menu: patch of %s threw", p.plugin.c_str()); }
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

// Called after the stock builder produced an item: learn its id, check the layout.
void learn(uint8_t* out, uint8_t kind) {
    if (*(uint64_t*)out != 2) return;
    char id[24];
    if (!read_inline_id(out, id)) {
        if (g_layout_ok.exchange(false)) vp_log("menu: item id of kind %u is not an inline SmolStr, menu patches off", kind);
        return;
    }
    if (out[kLabel] != kSmolStatic) {
        if (g_layout_ok.exchange(false)) vp_log("menu: label of kind %u (%s) is not a static SmolStr, menu patches off", kind, id);
        return;
    }
    if (!g_kind_seen[kind]) {
        g_kind_seen[kind] = true;
        g_kind_id[kind] = id;
        vp_log("menu: kind %u = %s", kind, id);
        if (kind < kKindTableSize && strcmp(kKindTable[kind], id) && g_table_ok.exchange(false))
            vp_log("menu: kind table disagrees (%u is %s, not %s), only learned ids are used", kind, id, kKindTable[kind]);
    }
    uint16_t icon = *(uint16_t*)(out + kIcon);
    if (!strcmp(id, "reply") || !strcmp(id, "report")) {
        std::call_once(g_icon_once, load_icon_names);
        int want = phoenix_icon(!strcmp(id, "reply") ? "ArrowAngleLeftUp" : "Flag");
        if (g_icons >= 0) {
            g_icons = (want >= 0 && icon == want) ? 1 : -1;
            if (g_icons < 0) vp_log("menu: %s icon %u != %d, custom icons off", id, icon, want);
        }
        uint8_t variant = out[kVariant];
        if (g_danger >= 0) {
            bool okv = !strcmp(id, "reply") ? variant == 0 : variant == 2;
            if (!okv) { g_danger = -1; vp_log("menu: %s variant byte %u unexpected, danger style off", id, variant); }
            else if (!strcmp(id, "report")) g_danger = 1;
        }
    }
}

const char* kind_id(uint8_t kind) {
    if (kind >= kKinds) return "";
    if (g_kind_seen[kind]) return g_kind_id[kind].c_str();
    return g_table_ok && kind < kKindTableSize ? kKindTable[kind] : "";
}

thread_local uint8_t t_last_kind = 0xff;   // kind of the last item the builder produced

uint8_t* __fastcall build_hook(uint8_t* out, uint8_t* ctx, uint8_t kind, uint32_t flag) {
    click_actions_note_menu(ctx);
    if (kind < kKinds) {
        g_kind_flag[kind] = flag;
        if (hidden(ctx, kind_id(kind))) {
            *(uint64_t*)out = kNone;
            return out;
        }
    }
    uint8_t* r = g_build_orig(out, ctx, kind, flag);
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

// Turn a freshly built donor item into `item`.
void convert(uint8_t* out, const MenuItem& item, uint64_t message, bool layout_known = false) {
    static std::mutex intern_mu;
    static std::set<std::string> interned;   // labels must outlive every menu
    const std::string* label;
    { std::lock_guard<std::mutex> lk(intern_mu); label = &*interned.insert(item.label).first; }
    out[kLabel] = kSmolStatic;
    *(const char**)(out + kLabel + 8) = label->data();
    *(uint64_t*)(out + kLabel + 16) = label->size();

    size_t n = item.id.size() < kSmolInlineMax ? item.id.size() : kSmolInlineMax;
    memset(out + kId, 0, 24);
    out[kId] = (uint8_t)n;
    memcpy(out + kId + 1, item.id.data(), n);

    if ((g_icons == 1 || layout_known) && !item.icon.empty()) {
        int icon = phoenix_icon(item.icon);
        if (icon >= 0) *(uint16_t*)(out + kIcon) = (uint16_t)icon;
    }
    if (g_danger == 1 || layout_known) out[kVariant] = item.danger ? 2 : 0;

    const uint64_t* donor_vt = *(const uint64_t**)(out + kVtable);
    uint8_t* data = *(uint8_t**)(out + kData);
    *(uint64_t**)(out + kVtable) = vtable_for(donor_vt);
    std::lock_guard<std::mutex> lk(g_clicks_mu);
    Click& c = g_clicks[g_click_next++ % 256];
    c = Click{data, donor_vt, std::make_shared<std::function<void(uint64_t)>>(item.action), message, item.id};
}

bool build_donor(uint8_t* out, uint8_t* ctx) {
    for (uint8_t k : kDonors) {
        if (!g_kind_seen[k]) continue;
        g_build_orig(out, ctx, k, g_kind_flag[k]);
        if (*(uint64_t*)out == 2) return true;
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

} // namespace

int phoenix_icon(const std::string& name) {
    std::call_once(g_icon_once, load_icon_names);
    for (size_t i = 0; i < g_icon_names.size(); i++)
        if (g_icon_names[i] == name) return (int)i;
    return -1;
}

bool context_menu_click_args(void* args[3]) {
    memcpy(args, t_click, sizeof t_click);
    return t_click[0] && t_click[1];
}

void context_menu_convert_item(uint8_t* out, const MenuItem& item) {
    convert(out, item, 0, true);
}

void context_menu_add_message_patch(const char* plugin, MessageMenuPatch patch, const char* source) {
    std::lock_guard<std::mutex> lk(g_patches_mu);
    // A plugin registers from start(), which runs again each time it is re-enabled: keep one per
    // plugin and source (its JS side and its native.cpp are separate patches).
    for (auto& e : g_patches)
        if (e.plugin == plugin && e.source == source) { e.fn = std::move(patch); return; }
    g_patches.push_back({plugin, source, std::move(patch)});
}

bool context_menu_install() {
    bool a = cinder_hook("message_menu_item", (void*)&build_hook, (void**)&g_build_orig);
    bool b = a && cinder_hook("message_menu_next", (void*)&next_hook, (void**)&g_next_orig);
    if (!b) vp_log("menu: message context menu hooks missing, plugin menu items off");
    return b;
}
