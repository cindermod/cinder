// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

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
//
// 2.0.101989's expression picker (the refresh) has a GIF tab of its own, GifTab, and never builds a
// GifPicker (live: no new() call on any open). GifTab::new (0x11fe47f1, gif_tab_new)(out, ...)
// builds it with its view byte at out + T (0x480) set to 0xff, the front page, and starts loading
// the front page and the favourites (no query, no analytics). The Favorites tile's message sets
// the byte to 1 (`mov byte ptr [r14 + T], al` with al = 1 at 0x1201811a, gif_tab_view_store) and
// loads the favourites again, GifTab::load_favorites (0x11fe2fc0, gif_tab_load_favorites)(self,
// &Some(("", track = true)), cx). Unlike GifPicker's, new()'s own load (query None) does not fill
// the Favorites grid: its task gives the grid's list (tab + 0x3b8) only for a Some query (0x11fbc3d4)
// and only refreshes the favourite markers otherwise. So a tab new() left at 0xff gets 1 and the
// load the tile does, with track = false (no analytics) and new()'s cx (its fourth argument, which
// new() hands its own load); it replaces new()'s load, as the tile's does. The expression picker builds a
// GifTab when it switches to the GIF tab (0x11ff16be -> 0x11ff1e3d -> new) and from 0x12009c1e
// (via 0x11fa9137) (traced statically; whether a reopened picker builds a new one is for the live
// check). A tab that is not rebuilt keeps what it showed: nothing else is switched. The patcher
// checked the queries (new()'s None and cx, the tile's {0, 1, 0}), the 0xff start, that new() returns
// the tab through its first argument, and that the tile's store is on the tab it loads.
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
#include "core/hook_batch.h"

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

// ---- GifTab (2.0.101989 on)
constexpr uint8_t kTabFrontPage = 0xff, kTabFavorites = 1;
uint32_t g_tab_view = 0;   // from gif_tab_view_store
using tab_new_t = u64(__fastcall*)(u64 out, u64 a2, u64 a3, u64 a4, u64 a5, u64 a6);
tab_new_t g_tab_orig = nullptr;
bool g_tab_cx6 = false;    // gif_tab_new_cx6 (canary 2.0.102307)
// The query: Option<(String, bool track)>, String {cap, ptr, len} (None: cap = -1).
struct TabQuery { uint64_t cap, ptr, len; uint8_t track; uint8_t pad[7]; };
using tab_load_t = void(__fastcall*)(u64 self, const TabQuery* query, u64 cx);
tab_load_t g_tab_load = nullptr;

// The view byte, or -1 if it can't be read.
int read_tab_byte(const uint8_t* tab) {
    SEH_TRY { return tab[g_tab_view]; } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return -1; }
}

bool tab_open_favorites(uint8_t* tab) {
    SEH_TRY {
        if (tab[g_tab_view] != kTabFrontPage) return false;
        tab[g_tab_view] = kTabFavorites;
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

// What the Favorites tile loads, without analytics: the empty query {0, dangling 1, 0}.
bool tab_load_favorites(u64 tab, u64 cx) {
    TabQuery q{0, 1, 0, 0, {}};
    SEH_TRY {
        g_tab_load(tab, &q, cx);
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

// Stack arguments past the fourth are passed on as they are (new() reads none on 2.0.101989).
// a4 is new()'s cx, or a6 in gif_tab_new_cx6.
u64 __fastcall tab_new_hook(u64 out, u64 a2, u64 a3, u64 a4, u64 a5, u64 a6) {
    u64 r = g_tab_orig(out, a2, a3, a4, a5, a6);
    bool on = cinder_plugin_enabled("BetterGifPicker", false);
    int before = out ? read_tab_byte((const uint8_t*)out) : -1;
    const u64 cx = g_tab_cx6 ? a6 : a4;
    bool set = on && out && cx && tab_open_favorites((uint8_t*)out);
    bool loaded = set && tab_load_favorites(out, cx);
    static int logged = 0;   // the UI thread only
    if (logged < 4) {
        logged++;
        if (before < 0) vp_log("BetterGifPicker: GIF tab built (plugin %s): view not readable", on ? "on" : "off");
        else vp_log("BetterGifPicker: GIF tab built (plugin %s): view %#x%s", on ? "on" : "off", before,
                    !set ? "" : loaded ? ", opened on Favorites, favourites loaded" : ", opened on Favorites, the load faulted");
    }
    return r;
}

// `mov byte ptr [reg + disp32], al`: optional REX (0x40-0x4f, no REX.R), 88, ModRM mod 10 / reg 000
// (al) / rm not 100 (no SIB). The patcher checked that al is 1 there.
bool read_tab_view(const uint8_t* at, uint32_t* view) {
    SEH_TRY {
        const uint8_t* p = at;
        if ((p[0] & 0xF0) == 0x40) {
            if (p[0] & 0x04) return false;   // REX.R: not al
            ++p;
        }
        if (p[0] != 0x88 || (p[1] & 0xF8) != 0x80 || (p[1] & 7) == 4) return false;
        int32_t d;
        memcpy(&d, p + 2, 4);
        if (d < 0x100 || d > 0x2000) return false;
        *view = (uint32_t)d;
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

void start_tab(uint8_t* exe) {
    uint8_t* cx6 = cinder_symbol_opt("gif_tab_new_cx6");
    uint8_t* fn = cx6 ? cx6 : cinder_symbol_opt("gif_tab_new");
    g_tab_cx6 = cx6 != nullptr;
    uint8_t* store = cinder_symbol_opt("gif_tab_view_store");
    uint8_t* load = cinder_symbol_opt("gif_tab_load_favorites");
    if (!fn || !store || !load) { vp_log("BetterGifPicker: no GIF tab on this build"); return; }
    g_tab_load = (tab_load_t)load;
    if (!read_tab_view(store, &g_tab_view)) { vp_log("BetterGifPicker: GIF tab view not recognised on this build"); return; }
    MH_STATUS st = MH_CreateHook(fn, (void*)&tab_new_hook, (void**)&g_tab_orig);
    if (st == MH_OK) st = cinder_enable_hook(fn);
    vp_log("BetterGifPicker: GIF tab hook @ +%#llx (view +%#x): %s", (unsigned long long)(fn - exe), g_tab_view,
           MH_StatusToString(st));
}

// `mov byte ptr [reg + disp32], 4`: C6, ModRM mod 10 / reg 000 / rm not 100 (no SIB), with an
// optional REX.B (41) for r8-r15. The patcher checked the rest of the handler.
bool read_view(const uint8_t* at, uint32_t* view) {
    SEH_TRY {
        const uint8_t* p = at;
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
    start_tab(exe);
    uint8_t* fn = cinder_symbol_opt("gif_picker_new");
    uint8_t* store = cinder_symbol_opt("gif_picker_view_store");
    if (!fn || !store) { vp_log("BetterGifPicker: GIF picker not found on this build"); return; }
    if (!read_view(store, &g_view)) { vp_log("BetterGifPicker: GIF picker view not recognised on this build"); return; }
    MH_STATUS st = MH_CreateHook(fn, (void*)&new_hook, (void**)&g_orig);
    if (st == MH_OK) st = cinder_enable_hook(fn);
    vp_log("BetterGifPicker: GIF picker hook @ +%#llx (view +%#x): %s", (unsigned long long)(fn - exe), g_view,
           MH_StatusToString(st));
}

}  // namespace

// The plugin itself (definition) is index.ts; this is its native side.
static NativePatch reg{"BetterGifPicker", start, true};
