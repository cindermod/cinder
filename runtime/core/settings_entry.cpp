// A "Cinder" row in Phoenix's User Settings sidebar (Vencord adds its own sections to Discord's
// settings). Phoenix has a fixed set of 31 settings pages, so Cinder borrows the Developer Options
// page (24), which only staff see: the row is added to the "Other" group with Cinder's name and a
// puzzle-piece icon, and selecting it opens Cinder Settings instead of the page.
// See docs/settings-injection-research.md. Staff accounts keep the real page (the row stays away).
#include <windows.h>
#include <atomic>
#include <cstdint>
#include <cstring>
#include "core/context_menu.h"
#include "ui/settings_ui.h"
extern void vp_log(const char* fmt, ...);
extern uint8_t* cinder_symbol(const char* name);
extern bool cinder_hook(const char* name, void* detour, void** orig);

namespace {
constexpr uint8_t kPage = 24;       // Developer Options (the patcher checks this id)
constexpr uint8_t kDeveloper = 17;  // a page everyone sees in the "Other" group

struct VecU8 { size_t cap; uint8_t* ptr; size_t len; };
struct PageIter { const uint8_t* cur; const uint8_t* end; void* env; };

using PageVec = VecU8* (*)(VecU8* out, PageIter* it);
using Title = void* (*)(uint8_t* out, uint8_t page);
using PageChanged = void (*)(uint8_t* state, void* cx);
PageVec g_vec = nullptr;
Title g_title = nullptr;
PageChanged g_changed = nullptr;

const uint8_t* g_other_end = nullptr;   // end of the "Other" group's page list
const uint8_t* g_staff_end = nullptr;   // end of the group that holds page 24 (Staff Only)
std::atomic<bool> g_staff{false};       // this account sees the real page 24: stay out
std::atomic<bool> g_active{false};      // all hooks in place; until then every hook passes through
uint32_t g_page_off = 0, g_prev_off = 0;

bool contains(const VecU8* v, uint8_t page) {
    for (size_t i = 0; i < v->len; i++) if (v->ptr[i] == page) return true;
    return false;
}

VecU8* hook_vec(VecU8* out, PageIter* it) {
    const uint8_t* end = it ? it->end : nullptr;
    VecU8* r = g_vec(out, it);
    if (!r || !end || !g_active) return r;
    if (end == g_staff_end && contains(r, kPage) && !g_staff.exchange(true))
        vp_log("settings entry: this account sees Developer Options, no Cinder row");
    // Only while the stock list still shows Developer (a search that hides it hides Cinder too).
    if (end == g_other_end && !g_staff && contains(r, kDeveloper) && !contains(r, kPage) && r->len < r->cap)
        r->ptr[r->len++] = kPage;
    return r;
}

void* hook_title(uint8_t* out, uint8_t page) {
    if (page != kPage || g_staff || !g_active) return g_title(out, page);
    memset(out, 0, 24);   // inline SmolStr: length byte, then the bytes
    out[0] = 6;
    memcpy(out + 1, "Cinder", 6);
    return out;
}

void hook_changed(uint8_t* state, void* cx) {
    if (g_active && !g_staff && state[g_page_off] == kPage) {
        state[g_page_off] = state[g_prev_off];   // stay on the page that was open
        settings_ui_show();
    }
    g_changed(state, cx);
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

bool find_groups() {
    const uint8_t* table = category_table();
    if (!table) return false;
    __try {
        for (int k = 0; k < 8; k++) {
            const uint8_t* e = table + 0x40 * k;
            const uint8_t* pages = *(const uint8_t* const*)(e + 0x30);
            size_t n = *(const size_t*)(e + 0x38);
            if (!pages || n == 0 || n > 31) break;
            for (size_t i = 0; i < n; i++) {
                if (pages[i] == kDeveloper) g_other_end = pages + n;
                if (pages[i] == kPage) g_staff_end = pages + n;
            }
        }
    } __except (EXCEPTION_EXECUTE_HANDLER) { return false; }
    return g_other_end && g_staff_end;
}

void set_icon() {
    uint16_t* icons = (uint16_t*)cinder_symbol("settings_page_icons");
    int icon = phoenix_icon("PuzzlePiece");
    if (!icons || icon < 0) { vp_log("settings entry: no icon (%d)", icon); return; }
    DWORD old;
    if (VirtualProtect(icons + kPage, 2, PAGE_READWRITE, &old)) {
        icons[kPage] = (uint16_t)icon;
        VirtualProtect(icons + kPage, 2, old, &old);
    }
}
}  // namespace

void settings_entry_install() {
    if (!decode_offsets() || !find_groups()) {
        vp_log("settings entry: layout not recognised (page %#x, prev %#x), no Cinder row", g_page_off, g_prev_off);
        return;
    }
    // All or nothing: a half-installed set would send a real page to Cinder Settings, or show
    // a row that opens the staff page. The hooks pass through until g_active is set.
    if (!cinder_symbol("settings_page_changed") || !cinder_symbol("settings_page_title") ||
        !cinder_symbol("settings_page_vec") || !cinder_symbol("settings_page_icons")) {
        vp_log("settings entry: symbols missing, no Cinder row");
        return;
    }
    if (!cinder_hook("settings_page_changed", (void*)&hook_changed, (void**)&g_changed) ||
        !cinder_hook("settings_page_title", (void*)&hook_title, (void**)&g_title) ||
        !cinder_hook("settings_page_vec", (void*)&hook_vec, (void**)&g_vec)) {
        vp_log("settings entry: a hook failed, no Cinder row");
        return;
    }
    set_icon();
    g_active = true;
}
