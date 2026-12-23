// The "Cinder Settings" category in Phoenix's User Settings sidebar on macOS: the counterpart of
// core/settings_entry.cpp (read that first). Same idea: Cinder borrows the Staff Only category,
// which only staff accounts see. On the mac only its first two pages are borrowed (Cinder,
// Plugins; Themes are not ported); the third (Developer Options) keeps Phoenix's own visibility.
//
// The arm64 differences (docs/mac-ui-abi.md):
//   - title, header and the body dispatcher return through x8: their hooks go through an entry
//     thunk (x8 -> first argument) and call the original through a call thunk (first argument -> x8).
//   - the page byte is at the offset the map's fields give (settings_page_off, 0x614 on 2.0.101652).
//   - the category table is a map symbol (data in __DATA_CONST, checked by shape here); the body
//     dispatcher's jump table holds u16 entries (target = base + 4 * entry), entry 0 being the case
//     that returns an Empty element. Both it and the icon table are in __TEXT,__const.
#include "core/symbols.h"
#include "platform/mac/native_page_mac.h"
#include "ui/native_page.h"
#include <MinHook.h>
#include <atomic>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <string>
#include <time.h>
#include <vector>

#include "core/log.h"
extern "C" bool cinder_patch_code(void* at, const void* bytes, size_t n);   // platform/mac/minhook_arm64.cpp
void ui_inject_mac_install();                                                  // platform/mac/ui_inject_mac.cpp
using PreFn = void (*)(uint64_t* regs, uint64_t* stack);
bool decor_pre_hook(const char* name, PreFn fn);                               // platform/mac/decor_mac.cpp

namespace {
constexpr int kMaxPages = 2;
const char* const kNames[kMaxPages] = {"Cinder", "Plugins"};
const char* const kIcons[kMaxPages] = {"Fire", "PuzzlePiece"};
const char kHeader[] = "Cinder Settings";
constexpr uint8_t kDevOptions = 24;   // a page of the borrowed category (Developer Options)

using Visible = bool (*)(uint32_t page, uint64_t gates);
using Title = void* (*)(uint8_t* out, uint32_t page);                  // through a call thunk
using Header = void* (*)(uint8_t* out, const uint8_t* category);       // through a call thunk
using Dispatch = void* (*)(void* out, uint8_t* state, void* data, void* vt, void* window, void* cx);
Visible g_visible = nullptr;
Title g_title = nullptr;
Header g_header = nullptr;
Dispatch g_dispatch = nullptr;

const uint8_t* g_category = nullptr;
uint8_t g_pages[kMaxPages] = {};
int g_npages = 0;
uint32_t g_page_off = 0;
uint16_t* g_jump = nullptr;   // dispatcher's u16 table
bool g_set_page_flags = false;   // set_page's own stores known: page, page - 1 = 0, page - 3 = 1

std::atomic<bool> g_active{false};
std::atomic<int> g_mode{0};   // 0 = not known yet, 1 = Cinder pages, 2 = staff (stay out)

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
    if (!p) return -1;
    int idx = 1;
    std::string cur;
    for (size_t i = 0; i < 64 * 1024; i++) {
        uint8_t c = p[i];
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

void decide(bool real_visible) {
    int expect = 0;
    // An account that already sees the borrowed pages (staff, or a build/experiment that shows
    // them) still gets the Cinder category: otherwise Cinder has no settings UI at all there.
    if (!g_mode.compare_exchange_strong(expect, 1)) return;
    if (real_visible) vp_log("settings entry: this account sees the staff pages; Cinder takes their place");
    uint16_t* icons = (uint16_t*)cinder_symbol("settings_page_icons");
    for (int i = 0; i < g_npages; i++) {
        int icon = icon_index(kIcons[i]);
        uint16_t v = (uint16_t)icon;
        if (icons && icon >= 0 && !cinder_patch_code(icons + g_pages[i], &v, 2))
            vp_log("settings entry: icon of page %d not set", g_pages[i]);
        uint16_t empty = 0;
        if (!cinder_patch_code(g_jump + g_pages[i], &empty, 2))
            vp_log("settings entry: body case of page %d not changed", g_pages[i]);
    }
    vp_log("settings entry: Cinder category on (%d pages)", g_npages);
}

bool ours() { return g_active && g_mode == 1; }

bool hook_visible(uint32_t page, uint64_t gates) {
    bool r = g_visible(page, gates);
    if (!g_active || index_of(page & 0xff) < 0) return r;
    decide(r);
    return g_mode == 1 ? true : r;
}

void* hook_title(uint8_t* out, uint32_t page) {
    int i = ours() ? index_of(page & 0xff) : -1;
    if (i < 0) return g_title(out, page);
    write_smol(out, kNames[i]);
    return out;
}

// out: {u32 kind, SmolStr text @ +8}; kind 2 is what Phoenix uses for this category.
void* hook_header(uint8_t* out, const uint8_t* category) {
    if (category != g_category || !ours()) return g_header(out, category);
    memset(out, 0, 8);
    *(uint32_t*)out = 2;
    write_smol(out + 8, kHeader);
    return out;
}

// Test builds only (CINDER_DEBUG_CMD=1, or CINDER_DEBUG_SETTINGS_PAGE=<0|1> at start): show a
// Cinder page without a click in the sidebar. The page byte is written as set_page writes it
// (page, +0x613 = 0, +0x611 = 1, relative to the page byte), without page_changed. Done from a
// pre-hook on the sidebar, which every settings frame renders first: My Account (page 1) is drawn
// without the dispatcher, so the dispatcher alone cannot leave it. The sidebar's x0 is the settings
// state (it reads `ldrb [x0, #0x614]`), as set_page's.
std::atomic<int> g_debug_page{-1};
std::atomic<int> g_seen_page{-1};       // page byte at the last sidebar render
std::atomic<uint64_t> g_seen_at{0};     // when (mach ticks), 0 = never
std::atomic<bool> g_sidebar_hooked{false};

void debug_apply(uint8_t* state) {
    int i = g_debug_page.exchange(-1);
    if (i < 0 || i >= g_npages || !g_active) return;
    if (g_mode == 0) decide(false);   // the first settings frame: the sidebar has not asked yet
    if (!ours()) return;
    vp_log("settings entry: debug: showing page %d (%s)", g_pages[i], kNames[i]);
    state[g_page_off] = g_pages[i];
    if (g_set_page_flags) {   // only where set_page itself was checked: elsewhere these bytes are other fields
        state[g_page_off - 1] = 0;
        state[g_page_off - 3] = 1;
    }
}

void sidebar_pre(uint64_t* regs, uint64_t*) {
    uint8_t* state = (uint8_t*)regs[0];
    if (!state) return;
    if (g_debug_page >= 0) debug_apply(state);
    g_seen_page = state[g_page_off];
    g_seen_at = clock_gettime_nsec_np(CLOCK_UPTIME_RAW);
}

std::atomic<long> g_dispatches{0};   // settings bodies built (debug_mac.mm "count")

void* hook_dispatch(void* out, uint8_t* state, void* data, void* vt, void* window, void* cx) {
    g_dispatches++;
    if (ours() && native_page_ready()) {
        if (g_debug_page >= 0) debug_apply(state);
        int i = index_of(state[g_page_off]);
        if (i >= 0 && native_page_build(i, out, window, cx)) return out;
    }
    return g_dispatch(out, state, data, vt, window, cx);
}

// The category holding Developer Options (Staff Only), and its pages other than that one.
bool find_category() {
    const uint8_t* table = cinder_symbol_unchecked("settings_category_table");
    uint8_t* exe = cinder_exe_base();
    if (!table || !exe) return false;
    auto in_image = [&](const void* p) { return (const uint8_t*)p > exe && (const uint8_t*)p < exe + 0x40000000; };
    uint8_t buf[0x40 * 8];
    if (!mac_safe_read(buf, table, sizeof buf)) return false;
    for (int k = 0; k < 8 && !g_category; k++) {
        const uint8_t* e = buf + 0x40 * k;
        const uint8_t* pages = *(const uint8_t* const*)(e + 0x30);
        size_t n = *(const size_t*)(e + 0x38);
        if (!in_image(pages) || n == 0 || n > 31) break;
        uint8_t list[32];
        if (!mac_safe_read(list, pages, n)) break;
        bool has = false;
        for (size_t i = 0; i < n; i++) has |= list[i] == kDevOptions;
        if (!has) continue;
        g_category = table + 0x40 * k;
        for (size_t i = 0; i < n && g_npages < kMaxPages; i++)
            if (list[i] != kDevOptions) g_pages[g_npages++] = list[i];
    }
    return g_category && g_npages > 0;
}

// The page byte must be at the offset the map says: set_page stores it there (`strb w1, [x0, #off]`).
// Builds whose set_page stores it through a conversion call (2.0.101966 and later) have no
// settings_set_page in the map; there the dispatcher must read it from its state argument
// (`ldrb wN, [xS, #off]`, xS = x0 or a copy of it) before its jump. And the dispatcher's table
// must send page 1 (drawn elsewhere) to the Empty case (entry 0), a case several pages share.
bool check_layout() {
    int64_t off = cinder_field("settings_page_off", -1);
    if (off <= 0 || off >= 0x1000) return false;
    g_page_off = (uint32_t)off;
    bool seen = false;
    if (const uint32_t* sp = (const uint32_t*)cinder_symbol_opt("settings_set_page")) {
        uint32_t want = 0x39000000u | (g_page_off << 10) | (0u << 5) | 1u;   // strb w1, [x0, #off]
        for (int i = 0; i < 16 && !seen; i++) seen = sp[i] == want;
        g_set_page_flags = seen;
    } else if (const uint32_t* d = (const uint32_t*)cinder_symbol("settings_page_dispatch")) {
        // Registers holding the state argument: x0, and copies of it. A call ends x0..x17 (the
        // caller-saved ones), and the search ends at the first indirect jump (the page switch).
        uint32_t state = 1u;
        for (int i = 0; i < 0x80 && !seen; i++) {
            uint32_t w = d[i];
            if ((w & 0xFFFFFC1Fu) == 0xD61F0000u) break;                                  // br xN
            if ((w & 0xFC000000u) == 0x94000000u || (w & 0xFFFFFC1Fu) == 0xD63F0000u) {   // bl, blr
                state &= ~0x3FFFFu;
            } else if ((w & 0xFFE0FFE0u) == 0xAA0003E0u) {   // mov xD, xM (orr xD, xzr, xM)
                uint32_t bit = 1u << (w & 31);
                state = (state >> ((w >> 16) & 31)) & 1u ? state | bit : state & ~bit;
            } else if ((w & 0xFFFFFC00u) == (0x39400000u | (g_page_off << 10))) {   // ldrb wN, [xS, #off]
                seen = (state >> ((w >> 5) & 31)) & 1u;
            }
        }
    }
    if (!seen) return false;
    g_jump = (uint16_t*)cinder_symbol("settings_page_dispatch_table");
    if (!g_jump || g_jump[1] != 0) return false;
    int shared = 0;   // the Empty case is one several pages share (the table covers pages 0..28)
    for (int p = 0; p < 29; p++) shared += g_jump[p] == 0;
    if (shared < 3) return false;
    for (int i = 0; i < g_npages; i++)
        if (g_jump[g_pages[i]] == 0) return false;   // already Empty: not the table we know
    return true;
}

template <class T>
bool hook_sret(const char* name, void* c_fn, T* orig_call) {
    void* entry = mac_sret_entry(c_fn);
    void* tramp = nullptr;
    if (!entry || !cinder_hook(name, entry, &tramp)) return false;
    *orig_call = (T)mac_sret_thunk(tramp);
    return *orig_call != nullptr;
}
}  // namespace

long settings_entry_mac_dispatches() { return g_dispatches; }

// debug_mac.mm: show Cinder page i (0 Cinder, 1 Plugins) at the next settings frame.
bool settings_entry_mac_debug_page(int i) {
    if (i < 0 || i >= g_npages || !g_active || g_mode == 2) return false;
    g_debug_page = i;
    return true;
}

// debug_mac.mm: the page the sidebar last rendered (-1: none yet), its Cinder index (-1: not a
// Cinder page) and how long ago, in ms.
int settings_entry_mac_seen_page(int* cinder_index, long* age_ms) {
    int p = g_seen_page;
    uint64_t at = g_seen_at;
    *cinder_index = p >= 0 ? index_of((uint32_t)p) : -1;
    *age_ms = at ? (long)((clock_gettime_nsec_np(CLOCK_UPTIME_RAW) - at) / 1000000) : -1;
    return p;
}

void settings_entry_mac_install() {
    static const char* const kSyms[] = {"settings_page_title", "settings_page_visible", "settings_category_header",
                                        "settings_page_icons", "settings_page_dispatch", "settings_page_dispatch_table"};
    for (const char* s : kSyms)
        if (!cinder_symbol(s)) { vp_log("settings entry: %s missing, no Cinder category", s); return; }
    if (!find_category() || !check_layout()) {
        vp_log("settings entry: layout not recognised (page %#x, %d pages, table %p), no Cinder category", g_page_off,
               g_npages, (void*)g_jump);
        return;
    }
    const char* dbg = getenv("CINDER_DEBUG_CMD");
    const char* dpage = getenv("CINDER_DEBUG_SETTINGS_PAGE");
    if (dpage) g_debug_page = atoi(dpage);
    if ((dbg && strcmp(dbg, "1") == 0) || dpage) {   // test builds only: never hooked otherwise
        g_sidebar_hooked = cinder_symbol_opt("settings_sidebar") && decor_pre_hook("settings_sidebar", &sidebar_pre);
        vp_log("settings entry: debug: sidebar pre-hook %s", g_sidebar_hooked ? "on" : "off");
    }
    // All or nothing: the hooks pass through until g_active is set.
    if (!hook_sret("settings_page_title", (void*)&hook_title, &g_title) ||
        !hook_sret("settings_category_header", (void*)&hook_header, &g_header) ||
        !cinder_hook("settings_page_visible", (void*)&hook_visible, (void**)&g_visible)) {
        vp_log("settings entry: a hook failed, no Cinder category");
        return;
    }
    if (!native_page_init(cinder_exe_base()) || !hook_sret("settings_page_dispatch", (void*)&hook_dispatch, &g_dispatch))
        vp_log("settings entry: native pages off, Cinder pages stay empty");
    else
        ui_inject_mac_install();
    g_active = true;
    vp_log("settings entry: pages %d, %d at page byte +%#x", g_pages[0], g_npages > 1 ? g_pages[1] : -1, g_page_off);
}
