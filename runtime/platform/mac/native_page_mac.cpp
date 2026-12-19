// macOS (arm64) support for ui/native_page.cpp: call thunks for Phoenix's sret functions, the
// allocator wrapper, and redraws. See docs/mac-ui-abi.md.
//
// Windows passes a function's out pointer as its first argument; arm64 passes it in x8 and the
// arguments from x0. native_page.cpp keeps the Windows call shape everywhere: a function that
// returns through x8 is reached through a thunk that moves x0 to x8 and x1..x7 down to x0..x6,
// leaving the float registers (s0..) alone. Hooks need the opposite (mac_sret_entry).
#include "platform/mac/native_page_mac.h"
#include "core/symbols.h"
#include <dispatch/dispatch.h>
#include <atomic>
#include <cstdlib>
#include <mutex>

void vp_log(const char* fmt, ...);

extern "C" {
__attribute__((used)) void* cinder_sret_targets[64];
__attribute__((used)) void* cinder_entry_targets[16];
void cinder_sret_thunks();
void cinder_entry_thunks();
}

// 64 call thunks and 16 hook entries, 12 instructions (48 bytes) each. Thunk k branches to
// cinder_*_targets[k]; x16/x17 are free at a call boundary (AAPCS64).
#define CINDER_K "0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31," \
                 "32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,50,51,52,53,54,55,56,57,58,59,60,61,62,63"
asm(R"(
.text
.p2align 4
.globl _cinder_sret_thunks
_cinder_sret_thunks:
.irp k, )" CINDER_K R"(
    mov x8, x0
    mov x0, x1
    mov x1, x2
    mov x2, x3
    mov x3, x4
    mov x4, x5
    mov x5, x6
    mov x6, x7
    adrp x16, _cinder_sret_targets@PAGE
    add x16, x16, _cinder_sret_targets@PAGEOFF
    ldr x16, [x16, #(\k * 8)]
    br x16
.endr
.p2align 4
.globl _cinder_entry_thunks
_cinder_entry_thunks:
.irp k, 0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15
    mov x7, x6
    mov x6, x5
    mov x5, x4
    mov x4, x3
    mov x3, x2
    mov x2, x1
    mov x1, x0
    mov x0, x8
    adrp x16, _cinder_entry_targets@PAGE
    add x16, x16, _cinder_entry_targets@PAGEOFF
    ldr x16, [x16, #(\k * 8)]
    br x16
.endr
)");

namespace {
constexpr size_t kThunkBytes = 48;
std::mutex g_thunk_mu;
int g_sret_used = 0, g_entry_used = 0;

using RustAlloc = void* (*)(size_t size, size_t align);
RustAlloc g_rust_alloc = nullptr;

using AppNotify = void (*)(void* app, uint32_t id_lo, uint32_t id_hi);
AppNotify g_notify = nullptr;
std::atomic<void*> g_app{nullptr};
std::atomic<uint64_t> g_view{0};        // entity id of the settings view (lo | hi << 32), 0 = none
std::atomic<bool> g_redraw_queued{false};
}  // namespace

void* mac_sret_thunk(void* target) {
    std::lock_guard<std::mutex> lk(g_thunk_mu);
    if (!target || g_sret_used >= 64) return nullptr;
    cinder_sret_targets[g_sret_used] = target;
    return (uint8_t*)(void*)&cinder_sret_thunks + kThunkBytes * g_sret_used++;
}

void* mac_sret_entry(void* c_fn) {
    std::lock_guard<std::mutex> lk(g_thunk_mu);
    if (!c_fn || g_entry_used >= 16) return nullptr;
    cinder_entry_targets[g_entry_used] = c_fn;
    return (uint8_t*)(void*)&cinder_entry_thunks + kThunkBytes * g_entry_used++;
}

bool mac_alloc_init(void* rust_alloc) {
    g_rust_alloc = (RustAlloc)rust_alloc;
    return g_rust_alloc != nullptr;
}

void* mac_alloc(size_t align, size_t size) {
    if (size == 0) return (void*)align;
    void* p = g_rust_alloc(size, align);
    if (!p) {
        vp_log("native page: Phoenix's allocator is out of memory (%zu bytes)", size);
        abort();
    }
    return p;
}

// App::notify(app, entity id): what Phoenix's own widgets call after a change (e.g. its Switch
// closures). The window that rendered the entity redraws on its next frame.
bool mac_redraw_init() {
    g_notify = (AppNotify)cinder_symbol_opt("ui_app_notify");
    return g_notify != nullptr;
}

void mac_redraw_note_view(void* cx) {
    const uint32_t* id = (const uint32_t*)((const uint8_t*)cx + 8);
    g_app = *(void**)cx;
    g_view = (uint64_t)id[0] | (uint64_t)id[1] << 32;
}

// From any thread. Forces the next frames of every window (platform/mac/frame_mac.mm, the
// counterpart of the Windows 0x405 post), and notifies the settings view once one has rendered:
// queued to the main queue, where it runs between GPUI's own tasks (the App is not borrowed
// there; it lives as long as the process). Several requests make one notify.
void native_page_request_redraw() {
    frame_mac_request();
    if (!g_notify || !g_app.load() || !g_view.load()) return;
    if (g_redraw_queued.exchange(true)) return;
    dispatch_async_f(dispatch_get_main_queue(), nullptr, [](void*) {
        g_redraw_queued = false;
        void* app = g_app.load();
        uint64_t v = g_view.load();
        if (app && v) g_notify(app, (uint32_t)v, (uint32_t)(v >> 32));
    });
}

// Whether ui/native_page.cpp's GpuiWidgets::style may write every StyleRefinement field it knows. Its
// offsets are constants (the Windows layout); the patcher reads this build's layout out of gpui's
// derived Debug impls (patcher/mac_ui_symbols.py _style_layout, docs/mac-ui-abi.md) and the map
// carries it as fields. Full styles only when every one is found and equals the constant
// GpuiWidgets::style uses; otherwise it keeps the checked colour, font size and padding.
bool native_tree_style_ok() {
    static const bool ok = [] {
        static const struct { const char* name; int64_t want; } kFields[] = {
            {"style_text_font_weight", 0x30}, {"style_text_font_size", 0x38}, {"style_text_color", 0x88},
            {"style_padding", 0x198},         {"style_margin", 0x218},        {"style_size", 0x1e8},
            {"style_max_size", 0x208},        {"style_background", 0x150},    {"style_corner_radii", 0x130},
            {"style_justify_content", 0x27c}, {"style_align_items", 0x279},   {"style_mouse_cursor", 0x27d},
            {"style_overflow", 0x270},        {"style_position", 0x275},      {"style_inset", 0x1c8},
            {"style_cursor_pointing_hand", 5}, {"interactivity_element_id", 0x390},
            // flex items and borders (the settings redesign's st_grow, st_no_shrink, st_border)
            {"style_flex_grow", 0xf0}, {"style_flex_shrink", 0xf8}, {"style_flex_basis", 0x238},
            {"style_min_size", 0x1f8}, {"style_border_widths", 0x110}, {"style_border_color", 0x250},
        };
        for (const auto& f : kFields) {
            int64_t v = cinder_field(f.name, kNoField);
            if (v != f.want) {
                vp_log("native page: element styles partial (%s is %lld here, %#llx expected)", f.name, (long long)v,
                       (long long)f.want);
                return false;
            }
        }
        vp_log("native page: element styles full (StyleRefinement layout checked from the map)");
        return true;
    }();
    return ok;
}
