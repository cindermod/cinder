// BetterGifPicker: the GIF picker opens on Favorites, as if its Favorites tile had been clicked.
//
// Phoenix (2.0.101989): GifPicker::new (0x2f2e4f7)(out, _, init, window, cx) builds the picker
// and starts loading both the front page (the category tiles) and the favourites. The picker's
// view is a byte at out + V (0 = the front page; 1 a search, 2 a category, 3 trending, 4
// favourites) with a second byte after it. The Favorites tile's click handler sets them to 4 and 1
// (`mov byte ptr [rdi + V], 4` at 0x2f31a1b, the symbol gif_picker_view_store; V = 0x4d7 there,
// 0x48e on 2.0.101321 and 2.0.101652) and reloads the favourites with load_favorites' "track"
// flag set. new() has already started that load (flag clear); its result handler (0x2f298bd)
// marks the favourites as shown when they arrive while the view is 4, so setting the two bytes
// after new() returns gives the same list. The flag only adds two analytics events (a search
// start, 0xc87bee0, and its results, 0xc87b810), which are left out.
//
// new() runs each time a picker is built: by the open-GIF-picker action (0x30602b0) and the
// expression picker's GIF tab (0x301aa70). Only a picker new() left on the front page is changed:
// one opened with a query (view 1) keeps it. "Back" and Escape still go to the front page. The
// plugin is checked on each new(), so turning it on or off applies to the next picker.
//
// With no favourite GIFs the picker opens on an empty Favorites view, as the Favorites tile shows
// it (the result handler marks the favourites as shown only when there are some); Back shows the
// tiles. Vencord opens Favorites unconditionally too.
//
// The patcher also checked that new() returns the picker through its first argument (it keeps
// rcx, copies the built struct, larger than the view, to it, and returns it in rax) and that the
// tile handler's store is on the picker it hands load_favorites.
#include <windows.h>
#include <intrin.h>
#include "core/seh.h"
#include <cstdint>
#include <cstring>
#include "MinHook.h"
#include "core/log.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "core/symbols.h"

namespace {

using u64 = uint64_t;
using new_t = u64(__fastcall*)(u64 out, u64 a2, u64 init, u64 window, u64 cx);
new_t g_orig = nullptr;
uint32_t g_view = 0;   // the view byte's offset in GifPicker (from gif_picker_view_store)

constexpr uint8_t kFrontPage = 0, kFavorites = 4, kFavoritesSub = 1;

// Reads the picker's view and sub-view bytes; false if they can't be read.
bool read_bytes(const uint8_t* picker, uint8_t* view, uint8_t* sub) {
    SEH_TRY {
        *view = picker[g_view];
        *sub = picker[g_view + 1];
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

bool open_favorites(uint8_t* picker) {
    SEH_TRY {
        if (picker[g_view] != kFrontPage) return false;
        picker[g_view] = kFavorites;
        picker[g_view + 1] = kFavoritesSub;
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

u64 __fastcall new_hook(u64 out, u64 a2, u64 init, u64 window, u64 cx) {
    uintptr_t from = (uintptr_t)_ReturnAddress();
    u64 r = g_orig(out, a2, init, window, cx);
    bool on = cinder_plugin_enabled("BetterGifPicker", false);
    uint8_t view = 0xff, sub = 0xff, view2 = 0xff, sub2 = 0xff;
    bool read = out && read_bytes((const uint8_t*)out, &view, &sub);
    bool set = read && on && open_favorites((uint8_t*)out);
    if (read) read_bytes((const uint8_t*)out, &view2, &sub2);
    // The first few pickers of a session (the UI thread only): whether a picker is built on each
    // open, from where, and what the hook found and left in it.
    static int logged = 0;
    if (logged < 4) {
        logged++;
        uint8_t* exe = cinder_exe_base();
        vp_log("BetterGifPicker: picker built (call from +%#llx, plugin %s): view %u/%u -> %u/%u%s",
               (unsigned long long)(exe && from > (uintptr_t)exe ? from - (uintptr_t)exe : from), on ? "on" : "off",
               view, sub, view2, sub2, set ? ", opened on Favorites" : read ? "" : ", picker not readable");
    }
    return r;
}

// `mov byte ptr [reg + disp32], 4`: C6, ModRM mod 10 / reg 000 / rm not 100 (no SIB), with an
// optional REX.B (41) for r8-r15. The patcher checked the rest of the handler.
bool read_view(const uint8_t* p, uint32_t* view) {
    SEH_TRY {
        if (p[0] == 0x41) ++p;
        if (p[0] != 0xC6 || (p[1] & 0xF8) != 0x80 || (p[1] & 7) == 4 || p[6] != kFavorites) return false;
        int32_t d;
        memcpy(&d, p + 2, 4);
        if (d < 0x100 || d > 0x2000) return false;
        *view = (uint32_t)d;
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

void start() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return;
    uint8_t* fn = cinder_symbol_opt("gif_picker_new");
    uint8_t* store = cinder_symbol_opt("gif_picker_view_store");
    if (!fn || !store) { vp_log("BetterGifPicker: GIF picker not found on this build"); return; }
    if (!read_view(store, &g_view)) { vp_log("BetterGifPicker: GIF picker view not recognised on this build"); return; }
    MH_STATUS st = MH_CreateHook(fn, (void*)&new_hook, (void**)&g_orig);
    if (st == MH_OK) st = MH_EnableHook(fn);
    vp_log("BetterGifPicker: GIF picker hook @ +%#llx (view +%#x): %s", (unsigned long long)(fn - exe), g_view,
           MH_StatusToString(st));
}

}  // namespace

// The plugin itself (definition) is index.ts; this is its native side.
static NativePatch reg{"BetterGifPicker", start, true};
