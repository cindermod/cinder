// The "Cinder Settings" category in Phoenix's User Settings sidebar on Windows ARM64: the port of
// platform/mac/settings_entry_mac.cpp (read core/settings_entry.cpp first for the idea). Cinder
// borrows the Staff Only category, which only staff accounts see: its header and its two pages
// other than Developer Options become "Cinder Settings", "Cinder" and "Plugins".
//
// The borrowed pages' bodies: first Phoenix's Empty case (their entries in the body dispatcher's jump
// table are set to that of page 1, which is drawn elsewhere), then, in mode on and where the map has
// the widgets (ui/native_page.cpp), Cinder's own pages built in a hook on the dispatcher; if a page
// can't be built the original runs and shows the Empty case.
//
// The arm64 shape is the mac's (docs/mac-ui-abi.md); the map's win arm64 finders
// (patcher/winarm64_symbols.py) check what this file relies on:
//   - title(out: x8, page: w0) and header(out: x8, category: x0) return through x8: hooked through
//     arm64_hook_sret (out first), originals called through its thunk.
//   - header's out is {u32 kind, SmolStr at +8}; kind 2 is what Phoenix uses for this category.
//   - visible(page: w0, gates: x1) -> bool, a plain leaf.
//   - the category table: 0x40-byte entries, pages ptr at +0x30, len at +0x38; Developer Options
//     is page 24 (the finder checks it in title's own jump table).
//   - the dispatcher's jump table: u8 or u16 entries (the map's settings_jump_width), case = base
//     + 4 * entry, page 1's being the Empty case, the one the most pages share.
//   - the dispatcher(out: x8, state: x0, data, vtable, window, cx) returns through x8 too (the
//     mac's shape); the page byte is at state + settings_page_off (the map's field).
// CINDER_ARM64_HOOKS: off, nothing; passthru, hooked, forwards only and logs how often each hook ran
// and whether the header saw the borrowed category; on, the category.
#if defined(_M_ARM64)
#include <windows.h>
#include "platform/win_arm64/abi_arm64.h"
#include "core/hook_batch.h"
#include "core/symbols.h"
#include "ui/native_page.h"
#include <atomic>
#include <cstdint>
#include <cstring>
#include <optional>
#include <string>

#include "core/log.h"

namespace {
constexpr int kMaxPages = 2;
const char* const kNames[kMaxPages] = {"Cinder", "Plugins"};
const char* const kIcons[kMaxPages] = {"Fire", "PuzzlePiece"};
const char kHeader[] = "Cinder Settings";
constexpr uint8_t kDevOptions = 24;   // a page of the borrowed category (the patcher checks this id)
constexpr int kPages = 31;            // Phoenix's settings pages

using Visible = bool (*)(uint32_t page, uint64_t gates);
using Title = void* (*)(uint8_t* out, uint64_t page);                 // arm64_sret_thunk: out to x8
using Header = void* (*)(uint8_t* out, const uint8_t* category);      // same
using Dispatch = void* (*)(void* out, uint8_t* state, void* data, void* vt, void* window, void* cx);   // same
Visible g_visible = nullptr;
Title g_title = nullptr;
Header g_header = nullptr;
Dispatch g_dispatch = nullptr;
int64_t g_page_off = 0;                // state + this: the page shown (field settings_page_off)

bool g_pass = false;
const uint8_t* g_category = nullptr;   // the borrowed category's table entry
uint8_t g_pages[kMaxPages] = {};
int g_npages = 0;
uint8_t* g_jump = nullptr;             // body dispatcher's table, g_width bytes per entry
int g_width = 0;
uint16_t* g_icons = nullptr;

std::atomic<bool> g_active{false};     // hooks in, mode on; until then every hook passes through
std::atomic<int> g_mode{0};            // 0 = not known yet, 1 = Cinder pages, 2 = off, 3 = deciding
std::atomic<long> g_n_visible{0}, g_n_title{0}, g_n_header{0}, g_n_ours{0};

int index_of(uint32_t page) {
    for (int i = 0; i < g_npages; i++) if (g_pages[i] == (uint8_t)page) return i;
    return -1;
}

void write_smol(uint8_t* out, const char* s) {   // inline SmolStr: length byte, then the bytes
    size_t n = strlen(s);
    memset(out, 0, 24);
    out[0] = (uint8_t)n;
    memcpy(out + 1, s, n);
}

// Index of a Phoenix icon by name (icon_names: the enum's names from variant 1, space separated).
int icon_index(const char* name) {
    const uint8_t* p = cinder_symbol_opt("icon_names");
    uint8_t *lo = nullptr, *hi = nullptr;
    if (!p || !arm64_exe_range(&lo, &hi) || p < lo || p >= hi) return -1;
    std::string buf((size_t)(hi - p < 64 * 1024 ? hi - p : 64 * 1024), '\0');
    if (!arm64_safe_read(buf.data(), p, buf.size())) return -1;
    int idx = 1;
    std::string cur;
    for (size_t i = 0; i < buf.size(); i++) {
        uint8_t c = (uint8_t)buf[i];
        if (c == ' ' || c < 0x20 || c > 0x7e) {
            if (!cur.empty()) {
                if (cur == name) return idx;
                idx++;
            }
            cur.clear();
            if (c != ' ') break;
        } else {
            cur += (char)c;
        }
    }
    return -1;
}

bool patch_data(void* at, const void* v, size_t n) {   // Phoenix's read-only data
    DWORD old;
    if (!VirtualProtect(at, n, PAGE_READWRITE, &old)) return false;
    memcpy(at, v, n);
    VirtualProtect(at, n, old, &old);
    return true;
}

uint32_t jump_entry(const uint8_t* table, int page) {
    return g_width == 1 ? table[page] : (uint32_t)table[2 * page] | (uint32_t)table[2 * page + 1] << 8;
}

// The first time a borrowed page's visibility is asked: icons and empty bodies for Cinder's pages.
// An account that already sees them (staff) still gets the Cinder category, or Cinder would have no
// settings UI there.
// The bodies first: the category comes on only when every Cinder page's body is Empty, so our entry
// never opens Discord's own staff page. A body that can't be changed puts the ones already changed
// back and leaves the category off (the hooks pass through from then on).
void decide(bool real_visible) {
    int expect = 0;
    if (!g_mode.compare_exchange_strong(expect, 3)) return;   // 3: deciding, the hooks pass through meanwhile
    uint8_t old[kMaxPages][2] = {};
    int done = 0;
    for (; done < g_npages; done++) {
        uint8_t* at = g_jump + g_width * g_pages[done];
        memcpy(old[done], at, g_width);
        if (!patch_data(at, g_jump + g_width, g_width)) break;   // page 1's case: Empty
    }
    if (done < g_npages) {
        for (int i = 0; i < done; i++) patch_data(g_jump + g_width * g_pages[i], old[i], g_width);
        g_mode = 2;
        vp_log("settings entry: the body of page %d can't be made empty, no Cinder category", g_pages[done]);
        return;
    }
    for (int i = 0; i < g_npages; i++) {
        int icon = icon_index(kIcons[i]);
        uint16_t v = (uint16_t)icon;
        if (g_icons && icon >= 0 && !patch_data(g_icons + g_pages[i], &v, 2))
            vp_log("settings entry: icon of page %d not set", g_pages[i]);
    }
    if (real_visible) vp_log("settings entry: this account sees the staff pages; Cinder takes their place");
    g_mode = 1;
    vp_log("settings entry: Cinder category on (%d pages)", g_npages);
}

bool ours() { return g_active && g_mode == 1; }

void count(std::atomic<long>& n, const char* what) {
    long v = ++n;
    if (g_pass && (v == 1 || v == 64 || v == 4096))
        vp_log("settings entry: passthru: %s %ld (visible %ld, title %ld, header %ld, borrowed category %ld)", what, v,
               g_n_visible.load(), g_n_title.load(), g_n_header.load(), g_n_ours.load());
}

bool hook_visible(uint32_t page, uint64_t gates) {
    bool r = g_visible(page, gates);
    count(g_n_visible, "visible");
    if (!g_active || index_of(page & 0xff) < 0) return r;
    if (!index_of(page & 0xff)) native_page_set_staff_visible(r);   // each time: another account can see what the first one didn't
    decide(r);
    return g_mode == 1 ? true : r;
}

void* hook_title(uint8_t* out, uint64_t page) {
    count(g_n_title, "title");
    int i = ours() ? index_of((uint32_t)page & 0xff) : -1;
    if (i < 0) return g_title(out, page);
    write_smol(out, kNames[i]);
    return out;
}

void* hook_header(uint8_t* out, const uint8_t* category) {
    // passthru: the first time the header is asked for the category Cinder would borrow, once (the
    // first run's sign that the entry would show, before mode on)
    if (category == g_category && ++g_n_ours == 1 && g_pass)
        vp_log("settings entry: passthru: borrowed category seen, Discord asked for its header");
    count(g_n_header, "header");
    if (category != g_category || !ours()) return g_header(out, category);
    memset(out, 0, 8);
    *(uint32_t*)out = 2;
    write_smol(out + 8, kHeader);
    return out;
}

// The settings body: Cinder's pages from Phoenix's widgets; otherwise (or if building one fails) the
// original, whose jump table sends the borrowed pages to the Empty case.
void* hook_dispatch(void* out, uint8_t* state, void* data, void* vt, void* window, void* cx) {
    if (ours() && native_page_widgets()) {
        int i = index_of(state[g_page_off]);
        if (i >= 0 && native_page_build(i, out, window, cx)) return out;
    }
    return g_dispatch(out, state, data, vt, window, cx);
}

// The native pages and the body hook (mode on, in the same batch as the sidebar hooks). Without
// them the category still shows, with empty pages.
void install_pages() {
    g_page_off = cinder_field_opt("settings_page_off", kNoField);
    if (g_page_off < 0x100 || g_page_off >= 0x2000) {
        vp_log("settings entry: page offset not in the map, Cinder pages stay empty");
        return;
    }
    if (!cinder_symbol_opt("settings_page_dispatch") || !native_page_init(cinder_exe_base())) {
        vp_log("settings entry: native pages off, Cinder pages stay empty");
        return;
    }
    if (!arm64_hook_sret("settings_page_dispatch", (void*)&hook_dispatch, (void**)&g_dispatch)) {
        vp_log("settings entry: body hook failed, Cinder pages stay empty");
        return;
    }
    native_page_set_themes_inline(true);   // two pages: Themes is a tab on the Cinder page
    vp_log("settings entry: Cinder pages from Phoenix's widgets (page byte +%#llx)", (unsigned long long)g_page_off);
}

// The category holding Developer Options (Staff Only), and its pages other than that one.
bool find_category() {
    const uint8_t* table = cinder_symbol_unchecked("settings_category_table");
    uint8_t *lo = nullptr, *hi = nullptr;
    if (!table || !arm64_exe_range(&lo, &hi)) return false;
    auto in_image = [&](const void* p) { return (const uint8_t*)p >= lo && (const uint8_t*)p < hi; };
    uint8_t buf[0x40 * 8];
    if (!arm64_safe_read(buf, table, sizeof buf)) return false;
    for (int k = 0; k < 8 && !g_category; k++) {
        const uint8_t* e = buf + 0x40 * k;
        const uint8_t* pages = *(const uint8_t* const*)(e + 0x30);
        size_t n = *(const size_t*)(e + 0x38);
        if (!in_image(pages) || n == 0 || n > kPages) break;
        uint8_t list[kPages];
        if (!arm64_safe_read(list, pages, n)) break;
        bool has = false;
        for (size_t i = 0; i < n; i++) has |= list[i] == kDevOptions;
        if (!has) continue;
        g_category = table + 0x40 * k;
        for (size_t i = 0; i < n && g_npages < kMaxPages; i++)
            if (list[i] != kDevOptions && list[i] < kPages) g_pages[g_npages++] = list[i];
    }
    return g_category && g_npages > 0;
}

// The dispatcher's table, read with the width the map gives: every case near its base, page 1's
// (drawn elsewhere: Empty) the one the most pages share, Cinder's pages elsewhere. Otherwise it is not
// the table this file knows.
bool check_layout() {
    g_width = (int)cinder_field_opt("settings_jump_width", kNoField);
    g_jump = cinder_symbol("settings_page_dispatch_table");
    g_icons = (uint16_t*)cinder_symbol_opt("settings_page_icons");
    uint8_t table[2 * kPages];
    if ((g_width != 1 && g_width != 2) || !g_jump || !arm64_safe_read(table, g_jump, g_width * kPages)) return false;
    int same = 0, most = 0;
    for (int p = 0; p < kPages; p++) {
        uint32_t e = jump_entry(table, p);
        if (4 * e >= 0x40000) return false;   // a case 256 KB past the dispatch: not this table
        int n = 0;
        for (int q = 0; q < kPages; q++) n += jump_entry(table, q) == e;
        if (n > most) most = n;
        if (p == 1) same = n;
    }
    if (same != most) return false;
    for (int i = 0; i < g_npages; i++)
        if (jump_entry(table, g_pages[i]) == jump_entry(table, 1)) return false;   // already Empty
    return true;
}
}  // namespace

bool settings_entry_arm64_on() { return ours(); }

void settings_entry_arm64_install() {
    const Arm64Hooks mode = arm64_hooks_mode();
    if (mode == Arm64Hooks::off) return;
    g_pass = mode == Arm64Hooks::passthru;
    static const char* const kSyms[] = {"settings_page_title", "settings_page_visible", "settings_category_header",
                                        "settings_page_dispatch_table", "settings_category_table"};
    for (const char* s : kSyms)
        if (!cinder_symbol_opt(s)) { vp_log("settings entry: %s missing, no Cinder category", s); return; }
    if (!find_category() || !check_layout()) {
        vp_log("settings entry: layout not recognised (%d pages, table %p, %d-byte entries), no Cinder category", g_npages,
               (void*)g_jump, g_width);
        return;
    }
    {
        // all or nothing: a title without its header is a half category. Passthru: each on its own,
        // so each reports for itself.
        std::optional<HookUnit> unit;
        if (!g_pass) unit.emplace();
        bool t = arm64_hook_sret("settings_page_title", (void*)&hook_title, (void**)&g_title);
        bool h = arm64_hook_sret("settings_category_header", (void*)&hook_header, (void**)&g_header);
        bool v = cinder_hook("settings_page_visible", (void*)&hook_visible, (void**)&g_visible);
        if (!(t && h && v)) {
            vp_log("settings entry: a hook failed (title %d, header %d, visible %d)%s", t, h, v,
                   g_pass ? "" : ", no Cinder category");
            if (!g_pass) return;
        }
    }
    if (g_pass) {
        vp_log("settings entry: in passthru (pages %d, %d)", g_pages[0], g_npages > 1 ? g_pages[1] : -1);
        return;
    }
    g_active = true;
    // queued and then not written: off again
    for (const char* s : {"settings_page_title", "settings_category_header", "settings_page_visible"})
        cinder_hooks_when_out(cinder_symbol(s), [] { g_active = false; });
    install_pages();
    vp_log("settings entry: pages %d, %d", g_pages[0], g_npages > 1 ? g_pages[1] : -1);
}
#endif
