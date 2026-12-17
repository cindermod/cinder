#pragma once
// macOS side of ui/native_page.cpp (included there instead of <windows.h>): the few Win32 names it
// uses, and the arm64 call shims (platform/mac/native_page_mac.cpp). See docs/mac-ui-abi.md.
#include <strings.h>
#include <cstddef>
#include <cstdint>
#include <string>
#include "platform/mac/guard_mac.h"

#define __fastcall
#define _stricmp strcasecmp

// A thunk that calls `target` (a Phoenix function returning its value through x8) with the
// Windows argument order: thunk(out, a, b, ...) runs target(a, b, ...) with x8 = out. Float
// arguments (s0..) pass through untouched. nullptr when the thunks are used up.
void* mac_sret_thunk(void* target);
// The reverse, for hooks: Phoenix calls the returned entry as target(a, b, ...) with x8 = out, and
// it runs c_fn(out, a, b, ...) (up to 7 arguments after out). nullptr when used up.
void* mac_sret_entry(void* c_fn);

// alloc_or_oom's shape (align, size) over __rust_alloc(size, align): size 0 gives `align` (a
// dangling, well-aligned pointer, as Rust uses); out of memory aborts, as Phoenix would.
bool mac_alloc_init(void* rust_alloc);
void* mac_alloc(size_t align, size_t size);

// Redraws: App::notify on the settings view (ui_app_notify, from the map). mac_redraw_note_view
// takes the view's Context (App* at +0, its entity id at +8) on the UI thread, inside a render.
bool mac_redraw_init();
void mac_redraw_note_view(void* cx);

// Forced frames (platform/mac/frame_mac.mm): from any thread, the next frames of every GPUI window
// draw in full, as after the Windows runtime's 0x405 post. A no-op when its symbols are missing.
void frame_mac_request();
bool frame_mac_ready();
void frame_mac_stats(long* ticks, long* forced, long* kicks);

// Whether element trees (ui/native_page.cpp build_tree/tree_style) may write every style field:
// true when the symbol map has this build's StyleRefinement layout (patcher/mac_ui_symbols.py
// _style_layout) and it matches the offsets native_page.cpp uses; otherwise only text colour, font
// size and padding are written.
bool native_tree_style_ok();

// The Cinder page's folder buttons and Backup & Restore (platform/mac/backup_mac.mm): which 0 =
// the Cinder folder, 1 = user plugins; the backup runs AppKit's file panels, its last result is
// mac_backup_status().
void mac_open_dir(int which);
void mac_backup_start(bool do_export);
std::string mac_backup_status();
