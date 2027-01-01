// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// ui/grey_images.h on Linux.
//
// gpui draws a picture grey when Window::paint_image's last argument says so, and every picture goes through that one
// function: attachments, embeds, emoji, stickers (Phoenix 2.0.101989 has 13 calls of it). So Cinder hooks it and needs to
// know only which message is being drawn. An element draws all it holds inside its own paint, so for a message that wants
// it, the paint of the div Cinder puts around the row (ui/click_actions.cpp) notes the message while it runs:
//
//   AnyElement: {Rc valid, data, vtable, ...} on 2.0.101989. The vtable is dyn ElementObject's: drop, size, align,
//   inner_element, request_layout, prepaint, paint, layout_as_root. The patcher names the div's paint (div_element_paint),
//   so its place in the table is looked up and nothing about the order is assumed. The row's element gets a copy of the
//   table with that one entry replaced; the table in the binary stays as it is.
//
// Which of the pictures it draws are the message's own and which its author's avatar and badges: ui/grey_rules.h.
#include "ui/grey_images.h"
#include <windows.h>
#include <cstdio>
#include <cstring>
#include <unordered_map>
#include <vector>
#include "MinHook.h"
#include "core/inline_icons.h"
#include "core/log.h"
#include "core/seh.h"
#include "core/symbols.h"
#include "ui/grey_rules.h"
#include "ui/theme_pages.h"

namespace {

// void paint(&mut self, &mut Window, &mut App)
using ElementPaint = void (*)(void* self, void* window, void* app);
using PaintImage = void* (*)(void* window, const float* bounds, const float* image, const float* radii, void* arc,
                             size_t frame, uint8_t grey);

ElementPaint g_div_paint = nullptr;
PaintImage g_image_orig = nullptr;
bool g_ready = false;

constexpr size_t kSlots = 16;    // entries copied: the table has 8 on 2.0.101989, what follows is never called
const void* g_table[kSlots];     // the div's table with our paint
const void* g_table_of = nullptr;

struct Row { uint64_t id; GreyImages which; std::vector<GreyAttachment> files; };
struct Drawn { std::vector<GreyRect> grey; int over = -1; };   // over: the picture under the mouse
struct Drawing { uint64_t id; GreyImages which; GreyRow rules; void* app; };

std::unordered_map<const void*, Row> g_rows;     // a wrapped element's data -> its message, until it is drawn
std::unordered_map<uint64_t, Drawn> g_drawn;     // the message -> its grey pictures, as last drawn
Drawing* g_row = nullptr;                        // the message being drawn
uint64_t g_mouse_row = 0;                        // the message under the mouse, if its row has grey pictures
float g_mouse_x = 0, g_mouse_y = 0;

template <class T> struct Restore {   // also when a Rust panic goes through
    T& var;
    T old;
    Restore(T& v, T now) : var(v), old(v) { v = now; }
    ~Restore() { var = old; }
};

int at(const std::vector<GreyRect>& rects, float x, float y) {
    for (size_t i = 0; i < rects.size(); i++) if (rects[i].has(x, y)) return (int)i;
    return -1;
}

void row_paint(void* self, void* window, void* app) {
    auto it = g_rows.find(self);
    if (it == g_rows.end()) return g_div_paint(self, window, app);
    Row row = std::move(it->second);
    g_rows.erase(it);
    if (g_drawn.size() > 512) g_drawn.clear();
    Drawn& d = g_drawn[row.id];
    d.grey.clear();
    d.over = -1;
    Drawing drawing{row.id, row.which, GreyRow(row.which, std::move(row.files)), app};
    Restore<Drawing*> in_row(g_row, &drawing);
    g_div_paint(self, window, app);
}

bool wants_grey(const GreyRect& r, float radius) {
    if (!g_row->rules.wants(r, radius)) return false;
    Drawn& d = g_drawn[g_row->id];
    if (d.grey.size() >= 256) return true;
    d.grey.push_back(r);
    if (g_mouse_row != g_row->id || !r.has(g_mouse_x, g_mouse_y)) return true;
    d.over = (int)d.grey.size() - 1;   // under the mouse: its colours
    return false;
}

void* image_hook(void* window, const float* bounds, const float* image, const float* radii, void* arc, size_t frame,
                 uint8_t grey) {
    // Those of plugins' elements are not among the attachments that `removed` counts through.
    const bool counts = g_row && !(g_row->which == GreyImages::removed && inline_image_painting());
    if (counts && !grey && image && radii && wants_grey({image[0], image[1], image[2], image[3]}, radii[0])) {
        grey = 1;
        static bool logged = false;
        if (!logged) { logged = true; vp_log("grey images: first one drawn (%.0fx%.0f)", image[2], image[3]); }
    }
    return g_image_orig(window, bounds, image, radii, arc, frame, grey);
}

bool copy(void* to, const void* from, size_t n) {
    SEH_TRY { memcpy(to, from, n); return true; } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

// Where the table pointer is in an AnyElement of a div, and our copy of the table. False: not found.
bool find_table(uint8_t* any, size_t* slot) {
    for (size_t o = 0; o < 0x20; o += 8) {
        const uint8_t* table = *(const uint8_t* const*)(any + o);
        if (g_table_of && table == g_table_of) { *slot = o; return true; }
        if (g_table_of || (uintptr_t)table < 0x10000 || ((uintptr_t)table & 7)) continue;
        const void* entries[kSlots];
        if (!copy(entries, table, sizeof entries)) continue;
        for (size_t i = 3; i < 9; i++) {
            if (entries[i] != (const void*)g_div_paint) continue;
            memcpy(g_table, entries, sizeof entries);
            g_table[i] = (const void*)&row_paint;
            g_table_of = table;
            *slot = o;
            return true;
        }
    }
    return false;
}

}  // namespace

bool grey_images_install() {
    g_div_paint = (ElementPaint)cinder_symbol_opt("div_element_paint");
    if (!g_div_paint) { vp_log("grey images: off, div_element_paint not found on this build"); return false; }
    uint8_t* p = cinder_symbol_opt("paint_image");
    MH_STATUS st = p ? MH_OK : MH_ERROR_FUNCTION_NOT_FOUND;
    if (p && !theme_pages::also_at_paint_image((void*)&image_hook, (void**)&g_image_orig)) {
        st = MH_CreateHook(p, (void*)&image_hook, (void**)&g_image_orig);
        if (st == MH_OK) st = MH_EnableHook(p);
    }
    if (st != MH_OK) vp_log("grey images: paint_image: %s", MH_StatusToString(st));
    g_ready = st == MH_OK;
    vp_log("grey images: %s", g_ready ? "on" : "off");
    return g_ready;
}

bool grey_images_ready() { return g_ready; }
void* grey_images_painting_all() { return g_row && g_row->which == GreyImages::all ? g_row->app : nullptr; }

bool grey_images_wrap(void* any, uint64_t row, GreyImages which, std::vector<GreyAttachment> attachments) {
    if (!g_ready || !any || which == GreyImages::none) return false;
    size_t slot = 0;
    if (!find_table((uint8_t*)any, &slot) || slot < 8) {
        g_ready = false;
        vp_log("grey images: a div's element is not laid out as known, off");
        return false;
    }
    if (g_rows.size() > 1024) g_rows.clear();   // rows laid out but never drawn
    g_rows[*(void**)((uint8_t*)any + slot - 8)] = {row, which, std::move(attachments)};
    *(const void**)((uint8_t*)any + slot) = g_table;
    return true;
}

bool grey_images_mouse(uint64_t row, float x, float y, bool over) {
    auto it = g_drawn.find(row);
    if (it == g_drawn.end()) return false;
    if (over) { g_mouse_row = row; g_mouse_x = x; g_mouse_y = y; }
    else if (g_mouse_row == row) g_mouse_row = 0;
    const int now = over ? at(it->second.grey, x, y) : -1;
    if (now == it->second.over) return false;
    it->second.over = now;
    return true;
}
