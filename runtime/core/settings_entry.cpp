// A "Cinder Settings" category in Phoenix's User Settings sidebar, with Cinder, Plugins and Themes
// rows (Vencord adds its own section to Discord's settings the same way).
//
// Phoenix has a fixed set of 31 settings pages (a u8 that Phoenix indexes tables with all over, so
// new page ids would crash it), so Cinder borrows the Staff Only category and its pages
// (Experiments, Build Overrides, Developer Options), which normally only staff accounts see.
// Where they are visible anyway (staff, or Vendicated's Linux builds, which enable Experiments by
// default), Experiments stays and Cinder takes the other two: "Cinder" (with themes) and "Plugins".
//   - page_visible: the borrowed pages are visible,
//   - category header and page titles: Cinder's names; icon table: Cinder's icons,
//   - body dispatcher: the borrowed pages get an empty body (the jump-table entries point at the
//     case Phoenix uses for pages drawn elsewhere), and Cinder draws the page itself.
// Accounts that already see the real pages (staff, or a build that shows them) get Cinder's pages
// in their place too, or Cinder would have no settings UI there (one can be kept: the Cinder
// setting keepStaffPage). Everything stays off unless every piece is found. See
// docs/settings-injection-research.md.
#include <windows.h>
#ifdef _WIN32
#include <intrin.h>   // _ReturnAddress
#ifndef UNW_FLAG_CHAININFO
#define UNW_FLAG_CHAININFO 0x4
#endif
#endif
#include "core/seh.h"
#include "core/settings_visible.h"
#include <atomic>
#include <cstdint>
#include <cstring>
#include <cstdlib>
#include <filesystem>
#include <mutex>
#include <string>
#include <string_view>
#include "core/context_menu.h"
#include "core/settings_entry.h"
#include "ui/native_page.h"
#include "core/settings.h"
#include "core/hook_batch.h"
#include "core/symbols.h"
std::wstring native_page_cinder_dir();   // core/vpcore.cpp
#include "core/log.h"

namespace {
constexpr int kMaxPages = 3;
const char* const kNames[kMaxPages] = {"Cinder", "Plugins", "Themes"};
const char* const kIcons[kMaxPages] = {"Fire", "PuzzlePiece", "PaintbrushThin"};
int g_keep_page = -1;   // the staff page left alone when the staff pages are visible (Experiments)
const char kHeader[] = "Cinder Settings";
const char kPageTitle[] = "Cinder Settings";   // page 0's header (hook_title)
constexpr uint8_t kDevOptions = 24;   // a page of the borrowed category (the patcher checks this id)

using Visible = bool (*)(uint8_t page, uint64_t gates);
using Title = void* (*)(uint8_t* out, uint8_t page);
using Header = uint8_t* (*)(uint8_t* out, const uint8_t* category);
using PageChanged = void (*)(uint8_t* state, void* cx);
Visible g_visible = nullptr;
Title g_title = nullptr;
Header g_header = nullptr;
PageChanged g_changed = nullptr;
// host::section: (out AnyElement*, host_state, data, vtable, window, cx) -> out
using Dispatch = void* (*)(void* out, uint8_t* state, void* data, void* vt, void* window, void* cx);
Dispatch g_dispatch = nullptr;
// The same as a closure (Linux, and Windows from 2.0.102180 on): (out, id, &{state, data, vtable, window, cx}) -> out
using DispatchClosure = void* (*)(void* out, uint32_t id, void** caps);
DispatchClosure g_dispatch_closure = nullptr;

const uint8_t* g_category = nullptr;    // the borrowed category's table entry
uint8_t g_pages[kMaxPages] = {};        // its pages, in sidebar order
int g_npages = 0;
uint32_t g_page_off = 0, g_prev_off = 0;
int32_t* g_jump = nullptr;              // body dispatcher's jump table (rel32 entries)
int32_t g_jump_old[kMaxPages] = {};
int32_t g_jump_empty = 0;

std::atomic<bool> g_active{false};      // all hooks in place; until then every hook passes through
std::atomic<int> g_mode{0};             // 0 = not known yet, 1 = Cinder pages (decided on first use)
std::atomic<int> g_shown{-1};           // Cinder page index on screen, -1 = none

int index_of(uint8_t page) {
    for (int i = 0; i < g_npages; i++) if (g_pages[i] == page) return i;
    return -1;
}

void write_smol(uint8_t* out, const char* s) {   // inline SmolStr: length byte, then the bytes
    size_t n = strlen(s);
    memset(out, 0, 24);
    out[0] = (uint8_t)n;
    memcpy(out + 1, s, n);
}

bool patch_rel32(int32_t* at, int32_t v) {
    DWORD old;
    if (!VirtualProtect(at, 4, PAGE_READWRITE, &old)) return false;
    *at = v;
    VirtualProtect(at, 4, old, &old);
    return true;
}

// First time a borrowed page's visibility is asked. Cinder takes all three pages (Cinder, Plugins,
// Themes). An account that sees the staff pages can keep Experiments (setting Cinder.keepStaffPage);
// Cinder then uses the other two and themes are part of the Cinder page.
void decide(bool real_visible) {
    int expect = 0;
    // An account that already sees the borrowed pages (staff, or a build/experiment that shows
    // them) still gets the Cinder category: otherwise Cinder has no settings UI at all there.
    if (!g_mode.compare_exchange_strong(expect, 1)) return;
    native_page_set_staff_visible(real_visible);
    if (real_visible && cinder_setting_bool("Cinder", "keepStaffPage", false)) {
        int keep = g_keep_page >= 0 ? g_keep_page : g_pages[0];
        int n = 0;
        for (int i = 0; i < g_npages; i++) if (g_pages[i] != keep) g_pages[n++] = g_pages[i];
        g_npages = n;
        vp_log("settings entry: the staff pages are visible, page %d stays, Cinder takes %d", keep, n);
    } else if (real_visible) {
        vp_log("settings entry: this account sees the staff pages; Cinder takes their place");
    }
    uint16_t* icons = (uint16_t*)cinder_symbol("settings_page_icons");
    for (int i = 0; i < g_npages; i++) {
        int icon = phoenix_icon(kIcons[i]);
        DWORD old;
        if (icons && icon >= 0 && VirtualProtect(icons + g_pages[i], 2, PAGE_READWRITE, &old)) {
            icons[g_pages[i]] = (uint16_t)icon;
            VirtualProtect(icons + g_pages[i], 2, old, &old);
        }
        patch_rel32(g_jump + g_pages[i], g_jump_empty);
    }
    native_page_set_themes_inline(g_npages < 3);
    vp_log("settings entry: Cinder category on (%d pages)", g_npages);
}

bool ours() { return g_active && g_mode == 1; }

#ifdef _WIN32
// The function holding a code address, from the exe's unwind table; nullptr if it has no entry.
// A chained entry (UNW_FLAG_CHAININFO) is a fragment: its primary function follows the unwind
// codes (count rounded up to even, 2 bytes each, after the 4-byte header).
const uint8_t* function_of(const void* at) {
    DWORD64 base = 0;
    PRUNTIME_FUNCTION f = RtlLookupFunctionEntry((DWORD64)at, &base, nullptr);
    for (int depth = 0; f && depth < 8; depth++) {
        const uint8_t* ui = (const uint8_t*)(base + f->UnwindData);
        if (!((ui[0] >> 3) & UNW_FLAG_CHAININFO)) break;
        f = (PRUNTIME_FUNCTION)(ui + 4 + 2 * ((ui[2] + 1) & ~1));
    }
    return f ? (const uint8_t*)(base + f->BeginAddress) : nullptr;
}

// Whether the title is asked for by the sidebar (its row label) rather than the page header or
// one of Phoenix's other ~20 callers: the function holding the return address is
// settings_sidebar. (On 2.0.101652 its three title calls sit in the sidebar function itself,
// 0x15341e..0x157a5e, not in a chained fragment.)
bool called_from_sidebar(void* ret) {
    static const uint8_t* sidebar = cinder_symbol("settings_sidebar");
    if (!sidebar) return true;   // unknown: the short name everywhere, as before
    const uint8_t* f = function_of(ret);
    return !f || f == sidebar;
}

// Whether visible() is asked by the sidebar's page list (core/settings_visible.h): ret is the
// hook's return address, in Discord (MinHook enters the hook with a jump, so no frame of its own
// lies between). On 2.0.101989, 2.0.102154 and 2.0.102170 the sidebar asks through
// settings_page_vec and a filter that ends in a tail jump to visible(), so ret is in
// settings_page_vec or its helper and the sidebar is one or two frames further up; the settings
// gear's menu and opening Settings at a page ask from functions the sidebar doesn't call.
// The sidebar asks every frame Settings draws: each return address is looked up once (its
// callers are fixed code) and the answer kept.
constexpr int kCached = 32;
std::atomic<uintptr_t> g_vis_ret[kCached];
bool g_vis_yes[kCached];
std::mutex g_vis_mu;
int g_vis_n = 0;

bool asked_for_sidebar(void* ret) {
    for (int i = 0; i < kCached; i++)
        if (g_vis_ret[i].load(std::memory_order_acquire) == (uintptr_t)ret) return g_vis_yes[i];
    static const uint8_t* sidebar = cinder_symbol("settings_sidebar");   // the install needs it (category_table)
    void* frames[16];
    const int n = RtlCaptureStackBackTrace(0, 16, frames, nullptr);
    int at = 0;
    while (at < n && frames[at] != ret) at++;
    if (!sidebar || at == n) {   // not on the stack walk: as before, so Cinder's category stays
        static std::atomic<bool> logged{false};
        if (!logged.exchange(true)) vp_log("settings entry: visible() asked from %p, not found on the stack", ret);
        return true;
    }
    const void* fns[kSidebarDepth] = {};
    const int k = n - at < kSidebarDepth ? n - at : kSidebarDepth;
    for (int i = 0; i < k; i++) fns[i] = function_of(frames[at + i]);
    const bool yes = sidebar_asks(fns, k, sidebar);
    std::lock_guard<std::mutex> lk(g_vis_mu);
    if (g_vis_n < kCached) {
        for (int i = 0; i < g_vis_n; i++) if (g_vis_ret[i].load(std::memory_order_relaxed) == (uintptr_t)ret) return yes;
        g_vis_yes[g_vis_n] = yes;
        g_vis_ret[g_vis_n++].store((uintptr_t)ret, std::memory_order_release);
        vp_log("settings entry: visible() from %p: %s", ret, yes ? "the sidebar, Cinder's answer" : "elsewhere, Discord's answer");
    }
    return yes;
}
#endif

// Cinder's "yes" for its pages only where the sidebar lists them; Discord's own answer everywhere
// else (macOS and Linux: everywhere, as before). decide() gets Discord's answer whoever asks first.
bool hook_visible(uint8_t page, uint64_t gates) {
    bool r = g_visible(page, gates);
    if (!g_active || index_of(page) < 0) return r;
    decide(r);
    const bool on = g_mode == 1;
#ifdef _WIN32
    const bool for_sidebar = on && !r && asked_for_sidebar(_ReturnAddress());
#else
    const bool for_sidebar = true;
#endif
    return settings_visible_answer(true, on, for_sidebar, r);
}

// Page 0's sidebar row is "Cinder" and its header "Cinder Settings", as Vencord's row "Vencord"
// opens "Vencord Settings" (Windows only so far: the other platforms keep "Cinder" for both).
void* hook_title(uint8_t* out, uint8_t page) {
    int i = ours() ? index_of(page) : -1;
    if (i < 0) return g_title(out, page);
#ifdef _WIN32
    if (i == 0 && !called_from_sidebar(_ReturnAddress())) {
        write_smol(out, kPageTitle);
        return out;
    }
#endif
    write_smol(out, kNames[i]);
    return out;
}

// out: {u32 kind, SmolStr text @ +8}; kind 2 is what Phoenix uses for this category.
uint8_t* hook_header(uint8_t* out, const uint8_t* category) {
    if (category != g_category || !ours()) return g_header(out, category);
    memset(out, 0, 8);
    *(uint32_t*)out = 2;
    write_smol(out + 8, kHeader);
    return out;
}

// Development: a file "dev-page" in Cinder's data folder holding 0..2 makes the next page change in
// Settings (opening it included) go to that Cinder tab, then the file is removed. For checking the
// pages without clicking (screenshots); without the file nothing changes.
int take_dev_page() {
    const std::filesystem::path base = native_page_cinder_dir();
    if (base.empty()) return -1;
    std::filesystem::path f = base / "dev-page";
    std::error_code ec;
    if (!std::filesystem::exists(f, ec)) return -1;
    int p = -1;
    if (FILE* fp = fopen(f.string().c_str(), "r")) { if (fscanf(fp, "%d", &p) != 1) p = -1; fclose(fp); }
    std::filesystem::remove(f, ec);
    return p;
}
void hook_changed(uint8_t* state, void* cx) {
    if (g_active) {   // before decide() too: Settings may report its first page before the sidebar
        int dev = take_dev_page();
        if (dev >= 0 && dev < g_npages) state[g_page_off] = g_pages[dev];
    }
    if (ours()) {
        int i = index_of(state[g_page_off]);
        int was = g_shown.exchange(i);
        if (i != was && !native_page_widgets()) settings_panel_show(i);   // -1 hides
    }
    g_changed(state, cx);
}

// The settings body: Cinder's pages are built from Phoenix's widgets. If that is off or fails,
// the original runs and the jump-table patch gives the borrowed page an empty body.
#ifdef _WIN32
void* hook_dispatch(void* out, uint8_t* state, void* data, void* vt, void* window, void* cx) {
    if (ours() && native_page_widgets()) {
        int i = index_of(state[g_page_off]);
        if (i >= 0 && native_page_build(i, out, window, cx)) return out;
    }
    return g_dispatch(out, state, data, vt, window, cx);
}
#endif
void* hook_dispatch_closure(void* out, uint32_t id, void** caps) {
    if (ours() && native_page_widgets()) {
        int i = index_of(((uint8_t*)caps[0])[g_page_off]);
        if (i >= 0 && native_page_build(i, out, caps[3], caps[4])) return out;
    }
    return g_dispatch_closure(out, id, caps);
}

// The body dispatcher, and whether it is the closure. On Windows the two forms have a name each, and a map has
// the one whose arguments the patcher has proven. So a Cinder that only knows the other form finds nothing,
// instead of reading the page from a number.
const uint8_t* dispatcher(bool* closure) {
#ifdef _WIN32
    const uint8_t* f = cinder_symbol_opt("settings_page_dispatch_closure");
    *closure = f && !cinder_symbol_opt("settings_page_dispatch");
    return *closure ? f : cinder_symbol("settings_page_dispatch");
#else
    *closure = true;
    return cinder_symbol("settings_page_dispatch");
#endif
}

#ifndef _WIN32
// The rows Phoenix shows under a page's own in the sidebar, for the parts of a long page. Developer Options has some
// ("Overrides", "Logging"), which are no parts of Cinder's page in its place. There is no page 0: it has none.
using Subnav = void* (*)(void* out, void* state, uint8_t page, void* cx, void* more);
Subnav g_subnav = nullptr;
void* hook_subnav(void* out, void* state, uint8_t page, void* cx, void* more) {
    return g_subnav(out, state, ours() && index_of(page) >= 0 ? 0 : page, cx, more);
}

// Which pages stay in the sidebar while something is typed in its search box: Discord's own index knows nothing of
// Cinder's pages. Asked for every page in every frame of the sidebar, so the last answers are kept.
using SearchMatch = bool (*)(const uint8_t* const* caps, uint8_t page);   // caps: {state, SmolStr* query}
SearchMatch g_search_match = nullptr;
std::string_view smol_view(const uint8_t* s) {
    if (s[0] <= 23) return {(const char*)s + 1, s[0]};
    const char* p = *(const char* const*)(s + 8);
    return {s[0] == 24 ? p : p + 16, *(const size_t*)(s + 16)};   // 24: static, else an Arc<str> behind its two counts
}
// Whether Cinder's page i is found. UI thread only. No query: false.
bool search_finds(const uint8_t* query, int i) {
    static std::string asked;
    static bool finds[kMaxPages];
    std::string_view q = smol_view(query);
    while (!q.empty() && q.front() == ' ') q.remove_prefix(1);
    while (!q.empty() && q.back() == ' ') q.remove_suffix(1);
    if (q.empty()) return false;
    if (q != asked) {
        asked = q;
        for (int k = 0; k < g_npages; k++) finds[k] = native_page_search_finds(k, asked);
    }
    return finds[i];
}
bool hook_search_match(const uint8_t* const* caps, uint8_t page) {
    const int i = ours() ? index_of(page) : -1;
    if (i < 0 || caps[0][0x60] != 1) return g_search_match(caps, page);   // 0x60: something is typed
    return search_finds(caps[1], i);
}
// What the search found: the byte at 0x61 has the sidebar say "No search results found", nothing else reads it.
using SearchResults = void* (*)(uint8_t* out, const uint8_t* state, void* cx);
SearchResults g_search_results = nullptr;
uint32_t g_query_off = 0;
void* hook_search_results(uint8_t* out, const uint8_t* state, void* cx) {
    void* r = g_search_results(out, state, cx);
    const uint8_t* query = state + g_query_off;
    if (ours() && out[0x60] == 1 && out[0x61] == 1 && query[0] <= 25)
        for (int i = 0; i < g_npages; i++) if (search_finds(query, i)) { out[0x61] = 0; break; }
    return r;
}
#endif

#ifdef _WIN32
// `mov byte ptr [rcx + disp32], dl` in set_page gives the page offset; `cmp cl, byte ptr
// [rbx + disp32]` after `mov cl, byte ptr [rbx + page]` in on_page_changed the previous page.
// 2.0.101989 has no such set_page (it stores the page through a conversion call): there the
// patcher's fields settings_page_off / settings_prev_off give both (0x3e8 and 0x1e0).
bool decode_offsets() {
    int64_t page = cinder_field_opt("settings_page_off", 0), prev = cinder_field_opt("settings_prev_off", 0);
    if (page > 0 && page < 0x10000 && prev > 0 && prev < 0x10000) {
        g_page_off = (uint32_t)page;
        g_prev_off = (uint32_t)prev;
        vp_log("settings entry: page +%#x, previous page +%#x (from the symbol map)", g_page_off, g_prev_off);
        return true;
    }
    const uint8_t* sp = cinder_symbol("settings_set_page");
    const uint8_t* pc = cinder_symbol("settings_page_changed");
    if (!sp || !pc) return false;
    for (int i = 0; i < 0x80 && !g_page_off; i++)
        if (sp[i] == 0x88 && sp[i + 1] == 0x91) memcpy(&g_page_off, sp + i + 2, 4);
    if (!g_page_off || g_page_off > 0x10000) return false;
    for (int i = 0; i < 0x400 && !g_prev_off; i++) {
        uint32_t d;
        memcpy(&d, pc + i + 2, 4);
        if (pc[i] == 0x8A && pc[i + 1] == 0x8B && d == g_page_off && pc[i + 6] == 0x3A && pc[i + 7] == 0x8B)
            memcpy(&g_prev_off, pc + i + 8, 4);
    }
    return g_prev_off && g_prev_off < 0x10000;
}

// The category table (6 x 0x40 bytes) holds pointers that are relocated at load, so it cannot be
// checked byte for byte like a function: read its address from the sidebar's loop instead,
// `cmp rsi, 0x180` (6 entries) followed by `lea rcx, [rip + table]`.
const uint8_t* category_table() {
    const uint8_t* f = cinder_symbol("settings_sidebar");
    if (!f) return nullptr;
    static const uint8_t cmp[] = {0x48, 0x81, 0xFE, 0x80, 0x01, 0x00, 0x00};
    for (int i = 0; i < 0x4000; i++) {
        if (memcmp(f + i, cmp, sizeof cmp) != 0) continue;
        for (int j = i + 7; j < i + 0x40; j++)
            if (f[j] == 0x48 && f[j + 1] == 0x8D && f[j + 2] == 0x0D) {
                int32_t d;
                memcpy(&d, f + j + 3, 4);
                return f + j + 7 + d;
            }
        return nullptr;
    }
    return nullptr;
}

#endif

// The category holding Developer Options (Staff Only), and its pages.
bool find_category(const uint8_t* table) {
    if (!table) return false;
    SEH_TRY {
        for (int k = 0; k < 8 && !g_category; k++) {
            const uint8_t* e = table + 0x40 * k;
            const uint8_t* pages = *(const uint8_t* const*)(e + 0x30);
            size_t n = *(const size_t*)(e + 0x38);
            if (!pages || n == 0 || n > 31) break;
            bool has = false;
            for (size_t i = 0; i < n; i++) has |= pages[i] == kDevOptions;
            if (!has) continue;
            g_category = e;
            for (size_t i = 0; i < n && g_npages < kMaxPages; i++) g_pages[g_npages++] = pages[i];
        }
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
    return g_category && g_npages > 0;
}

#ifdef _WIN32
// Body dispatcher: `movzx eax, byte ptr [r + PAGE_OFF]`, `lea rcx, [rip + table]`, `movsxd`.
// Page 1 (Account) is drawn elsewhere, so its case only returns an Empty element:
// `mov rcx, [rbp + out]; call Empty; nop; jmp merge`. Borrowed pages are pointed at that case.
bool find_jump_table(const uint8_t* f) {
    for (int i = 0; i < 0x2000; i++) {
        if (f[i] != 0x0F || f[i + 1] != 0xB6) continue;
        uint32_t d;
        memcpy(&d, f + i + 3, 4);
        if (d != g_page_off) continue;
        const uint8_t* lea = f + i + 7;
        if (lea[0] != 0x48 || lea[1] != 0x8D || (lea[2] & 0xC7) != 0x05) continue;
        int32_t rel;
        memcpy(&rel, lea + 3, 4);
        g_jump = (int32_t*)(lea + 7 + rel);
        const uint8_t* empty = (const uint8_t*)g_jump + g_jump[1];
        // `mov rcx, <out>` (from the frame on 2.0.101321, from a register on 2.0.101652), then
        // `call Empty; nop; jmp merge`.
        int mov = 0;
        if (empty[0] == 0x48 && empty[1] == 0x8B && empty[2] == 0x8D) mov = 7;                  // [rbp + disp32]
        else if (empty[0] == 0x48 && empty[1] == 0x8B && empty[2] == 0x4D) mov = 4;             // [rbp + disp8]
        else if (empty[0] == 0x48 && empty[1] == 0x89 && (empty[2] & 0xC7) == 0xC1) mov = 3;    // rcx, reg
        else if (empty[0] == 0x4C && empty[1] == 0x89 && (empty[2] & 0xC7) == 0xC1) mov = 3;    // rcx, r8..r15
        const uint8_t* c = empty + mov;
        // The case ends with a jump to the shared tail (2.0.101321, 2.0.101652), or returns on its
        // own (2.0.101989, where the tail is inlined into each case): then it must be the case
        // several pages share, as Account's empty one is.
        int shared = 0;
        for (int p = 0; p < 31; p++) shared += g_jump[p] == g_jump[1];
        bool shape = mov && c[0] == 0xE8 && c[5] == 0x90 && (c[6] == 0xE9 || c[6] == 0xEB || shared >= 3);
        if (!shape) {
            vp_log("settings entry: the body dispatcher's empty case is not recognised");
            return false;
        }
        g_jump_empty = g_jump[1];
        for (int k = 0; k < g_npages; k++) g_jump_old[k] = g_jump[g_pages[k]];
        return true;
    }
    return false;
}
#endif
#ifndef _WIN32
// Linux: the patcher reads the layout with a disassembler and passes it as fields (see
// _linux_settings in patcher/phxpatch.py). The jump table is only patched if every one of its 31
// entries lands inside the dispatcher.
bool layout_from_fields(const uint8_t* lo) {
    int64_t page = cinder_field("settings_page_off", -1), prev = cinder_field("settings_prev_off", -1);
    int64_t table = cinder_field("settings_category_table", -1), jump = cinder_field("settings_jump_table", -1);
    if (page <= 0 || page > 0x10000 || prev <= 0 || prev > 0x10000 || table <= 0 || jump <= 0) return false;
    g_page_off = (uint32_t)page;
    g_prev_off = (uint32_t)prev;
    uint8_t* exe = cinder_exe_base();
    if (!find_category(exe + table)) return false;
    g_jump = (int32_t*)(exe + jump);
    const uint8_t* hi = lo + 0x10000;
    for (int p = 0; p < 31; p++) {
        const uint8_t* t = (const uint8_t*)g_jump + g_jump[p];
        if (t < lo || t >= hi) return false;
    }
    g_jump_empty = g_jump[1];
    for (int k = 0; k < g_npages; k++) g_jump_old[k] = g_jump[g_pages[k]];
    int64_t keep = cinder_field("settings_keep_page", -1);
    if (keep >= 0 && keep < 31) g_keep_page = (int)keep;
    return true;
}
#endif
}  // namespace

void settings_entry_install() {
    static const char* const kSyms[] = {"settings_page_changed", "settings_page_title", "settings_page_visible",
                                        "settings_category_header", "settings_page_icons"};
    for (const char* s : kSyms)
        if (!cinder_symbol(s)) { vp_log("settings entry: %s missing, no Cinder category", s); return; }
    bool closure = false;
    const uint8_t* dispatch = dispatcher(&closure);
    if (!dispatch) { vp_log("settings entry: settings_page_dispatch missing, no Cinder category"); return; }
#ifdef _WIN32
    bool layout = decode_offsets() && find_category(category_table()) && find_jump_table(dispatch);
#else
    bool layout = layout_from_fields(dispatch);
#endif
    if (!layout) {
        vp_log("settings entry: layout not recognised (page %#x, prev %#x, %d pages, table %p), no Cinder category",
               g_page_off, g_prev_off, g_npages, (void*)g_jump);
        return;
    }
    // All or nothing: the hooks pass through until g_active is set.
    HookUnit unit;
    if (!cinder_hook("settings_page_changed", (void*)&hook_changed, (void**)&g_changed) ||
        !cinder_hook("settings_page_title", (void*)&hook_title, (void**)&g_title) ||
        !cinder_hook("settings_category_header", (void*)&hook_header, (void**)&g_header) ||
        !cinder_hook("settings_page_visible", (void*)&hook_visible, (void**)&g_visible)) {
        vp_log("settings entry: a hook failed, no Cinder category");
        return;
    }
    const char* name = "settings_page_dispatch";
    void* detour = (void*)&hook_dispatch_closure;
    void** orig = (void**)&g_dispatch_closure;
#ifdef _WIN32
    if (closure) {
        name = "settings_page_dispatch_closure";
    } else {
        detour = (void*)&hook_dispatch;
        orig = (void**)&g_dispatch;
    }
#endif
    if (native_page_init(cinder_exe_base()) && !cinder_hook(name, detour, orig))
        vp_log("settings entry: body hook failed, Cinder pages stay empty");
#ifndef _WIN32
    if (!cinder_symbol("settings_subnav") || !cinder_hook("settings_subnav", (void*)&hook_subnav, (void**)&g_subnav))
        vp_log("settings entry: Discord's own rows stay under one of Cinder's in the sidebar");
    if (!cinder_symbol("settings_search_match") || !cinder_hook("settings_search_match", (void*)&hook_search_match, (void**)&g_search_match))
        vp_log("settings entry: Discord's search in the settings does not find Cinder's pages");
    g_query_off = (uint32_t)cinder_field("settings_query_off", 0);
    if (!g_search_match || !g_query_off || !cinder_symbol("settings_search_results") ||
        !cinder_hook("settings_search_results", (void*)&hook_search_results, (void**)&g_search_results))
        vp_log("settings entry: the search says there are no results also when it finds Cinder's pages");
#endif
    g_active = true;
}
