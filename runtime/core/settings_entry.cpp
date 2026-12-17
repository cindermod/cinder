// A "Cinder Settings" category in Phoenix's User Settings sidebar, with Cinder, Plugins and Themes
// rows (Vencord adds its own section to Discord's settings the same way).
//
// Phoenix has a fixed set of 31 settings pages, so Cinder borrows the Staff Only category and its
// pages (Experiments, Build Overrides, Developer Options), which only staff accounts see:
//   - page_visible: the borrowed pages are visible,
//   - category header and page titles: Cinder's names; icon table: Cinder's icons,
//   - body dispatcher: the borrowed pages get an empty body (the jump-table entries point at the
//     case Phoenix uses for pages drawn elsewhere), and Cinder draws the page itself.
// Accounts that already see the real pages (staff, or a build that shows them) get Cinder's pages
// in their place too, or Cinder would have no settings UI there. Everything stays off unless
// every piece is found. See docs/settings-injection-research.md.
#include <windows.h>
#include <atomic>
#include <cstdint>
#include <cstring>
#include "core/context_menu.h"
#include "core/settings_entry.h"
#include "ui/native_page.h"
extern void vp_log(const char* fmt, ...);
extern uint8_t* cinder_symbol(const char* name);
extern bool cinder_hook(const char* name, void* detour, void** orig);

namespace {
constexpr int kMaxPages = 3;
const char* const kNames[kMaxPages] = {"Cinder", "Plugins", "Themes"};
const char* const kIcons[kMaxPages] = {"Fire", "PuzzlePiece", "PaintbrushThin"};
const char kHeader[] = "Cinder Settings";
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

const uint8_t* g_category = nullptr;    // the borrowed category's table entry
uint8_t g_pages[kMaxPages] = {};        // its pages, in sidebar order
int g_npages = 0;
uint32_t g_page_off = 0, g_prev_off = 0;
int32_t* g_jump = nullptr;              // body dispatcher's jump table (rel32 entries)
int32_t g_jump_old[kMaxPages] = {};
int32_t g_jump_empty = 0;

std::atomic<bool> g_active{false};      // all hooks in place; until then every hook passes through
std::atomic<int> g_mode{0};             // 0 = not known yet, 1 = Cinder pages, 2 = staff (stay out)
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

// First time a borrowed page's visibility is asked: decide whether this account is staff.
void decide(bool real_visible) {
    int expect = 0;
    // An account that already sees the borrowed pages (staff, or a build/experiment that shows
    // them) still gets the Cinder category: otherwise Cinder has no settings UI at all there.
    if (!g_mode.compare_exchange_strong(expect, 1)) return;
    if (real_visible) vp_log("settings entry: this account sees the staff pages; Cinder takes their place");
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
    vp_log("settings entry: Cinder category on (%d pages)", g_npages);
}

bool ours() { return g_active && g_mode == 1; }

bool hook_visible(uint8_t page, uint64_t gates) {
    bool r = g_visible(page, gates);
    if (!g_active || index_of(page) < 0) return r;
    decide(r);
    return g_mode == 1 ? true : r;
}

void* hook_title(uint8_t* out, uint8_t page) {
    int i = ours() ? index_of(page) : -1;
    if (i < 0) return g_title(out, page);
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

void hook_changed(uint8_t* state, void* cx) {
    if (ours()) {
        int i = index_of(state[g_page_off]);
        int was = g_shown.exchange(i);
        if (i != was && !native_page_ready()) settings_panel_show(i);   // -1 hides
    }
    g_changed(state, cx);
}

// The settings body: Cinder's pages are built from Phoenix's widgets. If that is off or fails,
// the original runs and the jump-table patch gives the borrowed page an empty body.
void* hook_dispatch(void* out, uint8_t* state, void* data, void* vt, void* window, void* cx) {
    if (ours() && native_page_ready()) {
        int i = index_of(state[g_page_off]);
        if (i >= 0 && native_page_build(i, out, window, cx)) return out;
    }
    return g_dispatch(out, state, data, vt, window, cx);
}

// `mov byte ptr [rcx + disp32], dl` in set_page gives the page offset; `cmp cl, byte ptr
// [rbx + disp32]` after `mov cl, byte ptr [rbx + page]` in on_page_changed the previous page.
bool decode_offsets() {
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

// The category holding Developer Options (Staff Only), and its pages.
bool find_category() {
    const uint8_t* table = category_table();
    if (!table) return false;
    __try {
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
    } __except (EXCEPTION_EXECUTE_HANDLER) { return false; }
    return g_category && g_npages > 0;
}

// Body dispatcher: `movzx eax, byte ptr [r + PAGE_OFF]`, `lea rcx, [rip + table]`, `movsxd`.
// Page 1 (Account) is drawn elsewhere, so its case only returns an Empty element:
// `mov rcx, [rbp + out]; call Empty; nop; jmp merge`. Borrowed pages are pointed at that case.
bool find_jump_table() {
    const uint8_t* f = cinder_symbol("settings_page_dispatch");
    if (!f) return false;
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
        bool shape = mov && c[0] == 0xE8 && c[5] == 0x90 && (c[6] == 0xE9 || c[6] == 0xEB);
        if (!shape) return false;
        g_jump_empty = g_jump[1];
        for (int k = 0; k < g_npages; k++) g_jump_old[k] = g_jump[g_pages[k]];
        return true;
    }
    return false;
}
}  // namespace

void settings_entry_install() {
    static const char* const kSyms[] = {"settings_page_changed", "settings_page_title", "settings_page_visible",
                                        "settings_category_header", "settings_page_icons", "settings_page_dispatch"};
    for (const char* s : kSyms)
        if (!cinder_symbol(s)) { vp_log("settings entry: %s missing, no Cinder category", s); return; }
    if (!decode_offsets() || !find_category() || !find_jump_table()) {
        vp_log("settings entry: layout not recognised (page %#x, prev %#x, %d pages, table %p), no Cinder category",
               g_page_off, g_prev_off, g_npages, (void*)g_jump);
        return;
    }
    // All or nothing: the hooks pass through until g_active is set.
    if (!cinder_hook("settings_page_changed", (void*)&hook_changed, (void**)&g_changed) ||
        !cinder_hook("settings_page_title", (void*)&hook_title, (void**)&g_title) ||
        !cinder_hook("settings_category_header", (void*)&hook_header, (void**)&g_header) ||
        !cinder_hook("settings_page_visible", (void*)&hook_visible, (void**)&g_visible)) {
        vp_log("settings entry: a hook failed, no Cinder category");
        return;
    }
    extern uint8_t* cinder_exe_base();
    if (native_page_init(cinder_exe_base()) &&
        !cinder_hook("settings_page_dispatch", (void*)&hook_dispatch, (void**)&g_dispatch))
        vp_log("settings entry: body hook failed, Cinder pages stay empty");
    g_active = true;
}
