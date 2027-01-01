#pragma once
// Cinder's settings pages built from Phoenix's own GPUI widgets (ui/native_page.cpp).
#include <cstdint>
#include <string>

// Checks every Phoenix function the pages use against this build. False: native pages stay off.
bool native_page_init(uint8_t* exe_base);
// Element trees (plugin elements, the message top) can be built.
bool native_page_ready();
// The settings pages and plugin modals can be built too: ready, and Switch, Button and Select
// found (2.0.101989 has element trees without them).
bool native_page_widgets();
// On Phoenix's UI thread, inside the settings body dispatcher: writes the page body (an
// AnyElement) into out. page: 0 = Cinder, 1 = Plugins, 2 = Themes. False: nothing was written.
bool native_page_build(int page, void* out, void* window, void* cx);
// With only two sidebar entries, Themes gets a tab inside Cinder.
void native_page_set_themes_inline(bool inline_);
// The account sees Discord's staff pages (shows the "keep Experiments" switch).
void native_page_set_staff_visible(bool visible);
// Asks every GPUI window to draw again (posted, so safe from any thread and from callbacks).
void native_page_request_redraw();
// The same when only one of Cinder's own pages or modals shows the change (safe from the same
// places). On Linux just that view is drawn again, which is much cheaper (ui/modal.cpp).
void native_page_request_page_redraw();
// Windows, from any thread: what the open Cinder modal shows changed with no input (ui/modal.cpp).
// False: none is open or posting the refresh failed.
bool modal_refresh_soon();
bool modal_refresh_change_soon();   // a switch may have changed
// Wraps an AnyElement in a vertical flex div; `decorate` may change the div first (listeners).
void* native_alloc(size_t align, size_t size);
bool native_page_wrap(void* any, void (*decorate)(uint8_t* div, void* ctx), void* ctx);
// For `decorate`: fills the div with a colour (0xRRGGBBAA). False: this build's style is not known.
bool native_div_background(uint8_t* div, uint32_t rgba);
// Where a div keeps its background: the 0x48 bytes of gpui's Background. Null: this build's style is not known.
uint8_t* native_div_background_at(uint8_t* div);
// 0xRRGGBBAA as gpui's Hsla: 16 bytes at p.
void native_hsla(uint8_t* p, uint32_t rgba);
// Same for an absolutely positioned element: the wrapper is absolute at the bottom of the parent,
// full width and `height` tall (see native_page.cpp).
// Phoenix's Div size, and wrapping one of its Divs in place in a column (to append under it).
size_t native_div_bytes();
bool native_div_wrap_column(void* div);
// Appends an AnyElement to one of Phoenix's Divs in place.
bool native_div_append(void* div, void* any);
bool native_div_overlay_bottom(void* div, float height, void (*decorate)(uint8_t* div, void* ctx), void* ctx);
bool native_page_wrap_bottom(void* any, float height, void (*decorate)(uint8_t* div, void* ctx), void* ctx);
// Wraps an element in the flow (as native_page_wrap) and adds a marker over its top left corner:
// absolute, `size` x `size`, taking no place. `decorate` gets the marker (see native_page.cpp).
// 1 done, 0 not ready (nothing built), -1 the marker's style can't be set (`any` untouched).
int native_page_wrap_marker(void* any, float size, void (*decorate)(uint8_t* div, void* ctx), void* ctx);
// Layers ("layer" in a node's style, gpui's deferred) are drawn over what clips their parent. On Linux
// not in a window or in another layer: there they are drawn in their place (native_page.cpp, InLayer).
// Not known, so not drawn: a message row in one of Discord's popouts (pins), which are layers as well.
bool native_page_layers();
// The width of one of Phoenix's windows in logical pixels, 0: unknown (always on Windows).
float native_page_window_width(const void* window);

// Plugin element trees (ui/ui_inject.cpp, js/cinder/ui.js). On the UI thread, inside a render.
// click(div, id) is called for every box with an onClick, to add its listener.
#include "json.hpp"
// Inputs in element trees: the App and Window of the render that builds them (set before
// native_tree_build), and who hears typing (id, text).
void native_tree_set_context(void* app, void* window);
void native_tree_report_typing();   // before a click: text typed since the last frame goes to the input listener
// The key of the plugin's window that is built next (null: none is), for its layers and the scrollbars of its scrolling boxes.
void native_tree_set_window(const std::string* key);
// Whether an input with "rows" is a box of several lines on this build; else it has one line and keeps no line breaks.
bool native_tree_large_text();
void native_tree_set_input_listener(void (*fn)(const std::string& id, const std::string& text));
bool native_tree_build(const nlohmann::json& node, void* any_out, void (*click)(uint8_t* div, uint64_t id));
// An empty box, for a caller that has to leave an element whatever happens: also works after a fault
// turned the native pages off. The caller guards against faults.
bool native_empty_element(void* any_out);
// horizontal: [node any] side by side (items centred) instead of stacked.
bool native_tree_wrap(void* any, const nlohmann::json& node, bool after, void (*click)(uint8_t* div, uint64_t id),
                      bool horizontal = false);

// The settings pages' own text links (the credits): ui_inject's press and hover listeners offer
// each event here first; true when the id was one of them (then JS does not see it).
bool native_page_press(uint64_t id, int button);
bool native_page_hover(uint64_t id, bool on);
// The Notification Log (core/js.cpp for @api/Notifications): add one ({title, body, timestamp}
// JSON), keeping the newest `limit`; the log as JSON, newest first.
void cinder_notif_log_add(const std::string& json, int limit);
std::string cinder_notif_log_json();
// The size of a window of Discord in logical pixels, as it is drawn now: gpui's Window on Linux, on Windows always the largest one.
// False when it isn't known. UI thread.
bool native_page_window_size(const void* window, float& w, float& h);
