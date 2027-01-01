// Cinder's settings pages drawn natively: the page body is built from Phoenix's own GPUI/Mana
// widgets (Div, Switch, ...) inside the settings body dispatcher, so it looks and behaves like
// every other settings page. See docs/native-settings-plan.md for where each function comes from.
//
// Every Phoenix function used here is listed in kFns by its symbol name; the symbol map checks its
// first bytes on this build. Without the ones it needs, the native pages stay off and the borrowed
// pages show an empty body, as before.
//
// Threading: everything here except native_page_request_redraw runs on Phoenix's UI thread, inside
// a render (the element arena is live). Elements are built and handed over in the same call.
#ifdef __APPLE__
// macOS: no Win32 layer. Faults inside a page build are caught by platform/mac/guard_mac.cpp
// (build_guarded); the few other guarded reads here are Windows/Linux-only features (modals,
// the window viewport) and run unguarded if ever reached.
#include "platform/mac/native_page_mac.h"
#define SEH_TRY if (true)
#define SEH_EXCEPT(...) else
typedef unsigned long DWORD;
#else
#include <windows.h>
#include "core/seh.h"
#include "core/wpath.h"
#if defined(_M_ARM64)
#include "platform/win_arm64/abi_arm64.h"
#endif
#ifdef _WIN32
#include <shellapi.h>
#include <shobjidl.h>
#else
#include "platform/linux/os.h"
#endif
#endif
#include <fstream>
#include <algorithm>
#include <atomic>
#include <cstdint>
#include <cctype>
#include <cmath>
#include <cstring>
#include "core/starter_click.h"
#include <memory>
#include <deque>
#include <algorithm>
#include <mutex>
#include <sstream>
#include <string>
#include <thread>
#include <ctime>
#include <filesystem>
#include <functional>
#ifndef _WIN32
#include <spawn.h>
#include <unistd.h>
#include <climits>
#include <cstdlib>
#endif
#ifdef __APPLE__
#include <crt_externs.h>
#include <mach-o/dyld.h>
#define CINDER_ENVIRON (*_NSGetEnviron())
#elif !defined(_WIN32)
extern char** environ;
#define CINDER_ENVIRON environ
#endif
#include <unordered_map>
#include <unordered_set>
#include "core/plugin_authors.h"
#include "core/plugins.h"
#include "core/plugin_start_notes.h"
#include "core/plugin_notes.h"
#include "core/safe_mode.h"
#include "core/settings.h"
#include "ui/native_page.h"
#include "ui/card_colors.h"
#include "ui/page_parts.h"
#include "ui/option_number.h"
#include "ui/option_state.h"
#include "ui/slider_track.h"
#include "ui/user_look.h"
#include "core/symbols.h"
#include "ui/themes.h"
#include "ui/theme_boost.h"
#include "ui/theme_home.h"
#include "ui/theme_icons.h"
#include "ui/theme_sounds.h"
#include "ui/text_pool.h"
#include "ui/tree_window.h"
#include "ui/ui_scale.h"
#include "core/context_menu.h"
#include "core/import_vencord.h"
#include "core/inline_icons.h"
#include "core/notify.h"
#include "core/picked_file.h"
#include "core/platform.h"
#include "core/unsaved.h"
#include "core/file_writer.h"
#include "core/json_get.h"
#include "core/js.h"
#include "core/native_plugins.h"
#include "core/user_native.h"
#include "core/user_questions.h"
#include "core/smolstr.h"
#include "core/utf8_text.h"

bool modal_ready();                                   // ui/modal.cpp
bool modal_request_open(const std::string& key);      // ui/modal.cpp
bool modal_request_close(const std::string& key);     // ui/modal.cpp
void modal_capture(void* window, void* app);          // ui/modal.cpp
#include "core/log.h"
extern bool cinder_log_refused();                // something else is where cindercore.log should be (core/vpcore.cpp)
extern std::wstring native_page_cinder_dir();   // %LOCALAPPDATA%\Cinder (core/vpcore.cpp)
#ifdef _WIN32
#pragma comment(lib, "ole32.lib")
#pragma comment(lib, "shell32.lib")
#endif

std::shared_ptr<const nlohmann::json> ui_inject_slot(const std::string& name);   // ui/ui_inject.cpp
void ui_inject_add_press(uint8_t* div, uint64_t id);                              // ui/ui_inject.cpp
void ui_inject_add_hover(uint8_t* div, uint64_t id);                              // ui/ui_inject.cpp
#ifdef __APPLE__
static bool takes_presses() { return true; }   // platform/mac/ui_inject_mac.cpp
#else
bool click_actions_takes_presses();                                               // ui/click_actions.cpp
static bool takes_presses() { return click_actions_takes_presses(); }
#endif
bool ui_inject_hovered(uint64_t id);                                              // ui/ui_inject.cpp

// core/links.cpp (Windows), platform/linux/os.cpp, platform/mac/unported_mac.cpp: the browser,
// without plugins in between.
void cinder_open_url_direct(const std::string& url);
// Vencord's "View Source Code" quick action opens its repository; this is Cinder's.
static const char kSourceUrl[] = "https://github.com/cindermod/cinder";
// ui/nav_menus.cpp (macOS: platform/mac/unported_mac.cpp): Phoenix's own profile of a user, opened
// from a click (the click handler's event, window and app).
bool nav_user_profile_ready();
bool nav_open_user_profile(uint64_t user, void* event, void* window, void* app);

#ifdef _WIN32
void modal_refresh_from_event(void* app);   // ui/modal.cpp
#endif
#ifdef __linux__
// ui/modal.cpp: redraws on request and while typing (see its notify_hook).
void modal_redraw_request();
void modal_redraw_page();
void modal_redraw_note_view(void* cx);
void modal_redraw_watch_field(const void* entity);
#define WATCH_FIELD(e) modal_redraw_watch_field(e)
#else
#define WATCH_FIELD(e) ((void)0)
#endif

namespace {

// ------------------------------------------------------------------ Phoenix functions

enum Fn {
    F_DIV, F_FLEX, F_FLEX_COL, F_GAP, F_SPACING, F_CHILD_DIV, F_CHILD_STR, F_DIV_INTO_ANY,
    F_SW_NEW, F_SW_LABEL, F_SW_DESC, F_SW_ROW, F_ALLOC, F_WNDPROC,
    F_ITEMS_CENTER, F_CHILD_ANY, F_BTN_NEW, F_CHILD_BTN,
    F_SEL_NEW, F_SEL_LABEL, F_SEL_OPT_NEW, F_SEL_OPTIONS, F_SEL_VALUE, F_SEL_INTO_ANY,
    F_FIELD_NEW, F_INPUT_NEW, F_INPUT_PLACEHOLDER, F_CHILD_INPUT, F_ENTITY_GET, F_FIELD_TEXT, F_DEFERRED_ANY, F_UPDATE_ENTITY, F_SET_VALUE_CALL, F_COUNT
};

// Symbol names (vp-symbols.json): "ui_<name>". Indexed by the F_* enum above.
const char* const kFns[F_COUNT] = {
    "div", "flex", "flex_col", "gap", "spacing", "child_div", "child_str", "div_into_any",
    "switch_new", "switch_label", "switch_description", "switch_row", "alloc_or_oom", "gpui_wndproc",
    "items_center", "child_any", "button_new", "child_button", "select_new", "select_label",
    "select_option_new", "select_options", "select_value", "select_into_any", "field_state_new",
    "text_input_new", "text_input_placeholder", "child_text_input", "entity_map_get", "field_state_text",
    // AnyElement::new::<gpui::Deferred>(out, Deferred{child: AnyElement (0x20), priority: usize})
    "deferred_into_any",
    // App::update_entity (dyn): (App*, const Entity*, type name, len, env, FnMut vtable)
    "update_entity",
    // Discord's FieldState::set_value closure (call_mut); its vtable is found from it at init
    "field_set_value_call",
};

void* g_fn[F_COUNT] = {};
// Set by native_page_init (Cinder's start thread) after g_fn, read on the UI thread; cleared again
// when a page or modal build faults (native pages off). Redraws do not depend on it (g_redraw_ready).
std::atomic<bool> g_ready{false};
bool g_widgets = true;   // Switch and Button found (settings pages, plugin modals); element trees need none
bool g_dropdowns = true; // Select found: without it a dropdown's value is shown, and that it can't be changed (add_select)
bool g_text_fields = false;   // all of field_state_new/text, text_input_new/placeholder, child_text_input, entity_map_get
#ifdef _WIN32
// Both written once by native_page_init (Cinder's start thread), then published by g_redraw_ready
// (release); native_page_request_redraw (any thread) reads them only after loading it (acquire).
// Not g_ready: a build fault turns that off, and redraws (toasts, notices, JS) must go on.
std::atomic<bool> g_redraw_ready{false};
uint32_t g_token_off = 0;   // validation token offset in the GPUI window (wParam of g_redraw_msg)
// GPUI's "force update window" message (WM_USER + 5, WM_USER + 4 on 2.0.101989; field ui_redraw_msg)
uint32_t g_redraw_msg = 0x405;
#endif

// Sizes (bytes) of the values the builders move; buffers get slack on top.
constexpr size_t kDiv = 0x88, kAny = 0x20;
// Sizes and callback slots that differ between builds: 2.0.101321's (Windows) by default; on Linux
// the patcher reads them off the build ("ui_*" fields of the symbol map, see native_page_init).
size_t kSwitch = 0x258, kSwitchInner = 0x1e8, kButton = 0x330, kSelect = 0x470, kSelOpt = 0x138;
size_t kSwitchSlot = 0x240, kButtonSlot = 0x2c0, kSelectSlot = 0x398;
size_t kStyleBox = 0x410;   // Div: StyleRefinement* at *(interactivity + kStyleBox)

struct alignas(16) DivBuf { uint8_t b[0x100]; };
struct alignas(16) SwitchBuf { uint8_t b[0x280]; };
struct alignas(16) AnyBuf { uint8_t b[0x40]; };
// Room for a Button larger than any so far (0x378 on canary 2.0.102218 and 2.0.102219). How much of it is used is the
// map's ui_button_size; a map with a larger one than fits turns the widgets off.
struct alignas(16) ButtonBuf { uint8_t b[0x400]; };
struct alignas(16) SelectBuf { uint8_t b[0x4a0]; };
// Phoenix writes a whole TextInput into this buffer (0x310 bytes on every build compared so far). Only
// Phoenix's own functions touch what is in it, so a larger one is fine as long as it fits: the room is
// for a build whose map doesn't say the size (field ui_text_input_size), where nothing else would
// stop a grown TextInput from being written past the end.
struct alignas(16) InputBuf { uint8_t b[0x800]; };
constexpr size_t kInput = 0x310;
// TextInput sizes whose layout the finders prove (patcher TEXT_INPUT_SIZES): 0x310, and 0x328 on
// canary 2.0.102155 (Linux: 2.0.102218). A map without the field means 0x310 (cinder_field_opt's default below).
constexpr bool text_input_size_ok(int64_t n) {
    return (n == 0x310 || n == 0x328) && n > 0 && (uint64_t)n <= sizeof(InputBuf);
}
static_assert(text_input_size_ok((int64_t)kInput), "the size of a map without the field");
static_assert(text_input_size_ok(0x310) && text_input_size_ok(0x328), "the proven sizes");
static_assert(!text_input_size_ok(0x320) && !text_input_size_ok(0x340) && !text_input_size_ok(0) &&
              !text_input_size_ok(-1) && !text_input_size_ok(INT64_MIN), "anything else: no text fields");
static_assert(sizeof(InputBuf) >= 0x328, "InputBuf holds every TextInput the runtime builds");

// SharedString. Tag 0x18: a &'static str, never freed by Phoenix; below: a text of that many bytes, inside
// it from +1; 0x19: an Arc<str>. What Phoenix's functions take one for (a child, a label, a placeholder) is theirs then.
struct SStr { uint8_t tag; uint8_t pad[7]; const char* ptr; size_t len; };
static_assert(sizeof(SStr) == 24);
SStr sstr(const char* s, size_t n) { SStr r{}; r.tag = 0x18; r.ptr = s; r.len = n; return r; }
SStr sstr(const char* s) { return sstr(s, strlen(s)); }

struct Location { const char* file; size_t len; uint32_t line, col; };
const char kFile[] = "cinder/native_page.cpp";
const Location kLoc = {kFile, sizeof kFile - 1, 1, 1};

using DivNew = void* (*)(void* out, const Location*);
using DivMap = void* (*)(void* out, void* self);
using DivGap = void* (*)(void* out, void* self, float px);
using Spacing = float (*)(uint8_t token);
using DivChild = void* (*)(void* out, void* parent, void* child);
using DivIntoAny = void* (*)(void* out, void* self);
using SwNew = void* (*)(void* out, const char* id, size_t id_len, uint8_t checked);
using SwStr = void* (*)(void* out, void* self, SStr* s);
using SwRow = void* (*)(void* out, void* sw);
using Alloc = void* (*)(size_t align, size_t size);
using BtnNew = void* (*)(void* out, const char* id, size_t id_len, SStr* label);
using SelNew = void* (*)(void* out, const char* id, size_t id_len);
using SelStr = void* (*)(void* out, void* self, SStr* s);
using SelOptNew = void* (*)(void* out, const char* value, size_t value_len, SStr* label);
struct RVec { size_t cap; void* ptr; size_t len; };
using SelOptions = void* (*)(void* out, void* self, RVec* v);
using IntoAnyLoc = void* (*)(void* out, void* self, const Location*);
using FieldNew = void* (*)(void* out, void* app, void* window);
using InputNew = void* (*)(void* out, const void* entity);
using InputStr = void* (*)(void* out, void* self, SStr* s);
using EntityGet = void* (*)(void* map, uint32_t id_lo, uint32_t id_hi);
using FieldText = SStr* (*)(SStr* out, void* field, void* app);
using UpdateEntity = void (*)(void* app, const void* entity, const char* type_name, size_t name_len, void* env, const void* vtable);


template <class T> T fn(Fn f) { return (T)g_fn[f]; }

// Strings handed to Phoenix as &'static str must outlive every frame: interned, never freed. For what
// Cinder's own pages show; plugins' texts are tree_text's.
std::mutex g_pool_mu;
std::unordered_set<std::string> g_pool_keys;
const std::string& intern(const std::string& s) {
    std::lock_guard<std::mutex> lk(g_pool_mu);
    auto it = g_pool_keys.find(s);
    if (it != g_pool_keys.end()) return *it;   // unordered_set nodes are stable
    return *g_pool_keys.insert(s).first;
}

// ------------------------------------------------------------------ callbacks

// Rc<dyn Fn(...)>: RcBox {strong, weak, capture}. Phoenix frees the box with its own allocator
// once the widget is dropped, so it comes from alloc_or_oom.
//
// Only the plugin's registry slot survives a reload. Capture the revision of the list
// that supplied an option or theme, not a second snapshot taken while binding the control.
struct Capture {
    uint64_t action, revision;
    constexpr Capture(uint64_t a, uint64_t r = 0) : action(a), revision(r) {}
};
enum Kind : uint64_t { K_TEST, K_ENABLE, K_BOOL, K_EXPAND, K_DEC, K_INC, K_SELECT, K_FILTER, K_OPEN, K_THEME, K_THEME_RELOAD, K_NOTIF_STYLE, K_BACKUP, K_KEEP_STAFF, K_PRIVACY_NOTES, K_DEV_MODE, K_NEW_PLUGIN, K_LIVE, K_REMOVE, K_NATIVE_CODE, K_CPP, K_SWAP, K_ADD, K_SOURCE,
                       K_RELAUNCH, K_MODAL, K_MODAL_CLOSE, K_NOTIF_DEL, K_NOTIF_CLEAR, K_LOG_REFRESH, K_LOG_COPY, K_PROFILE, K_LINK, K_AUTHOR, K_ANSWER, K_DOWNLOAD, K_TAB };
uint64_t action(Kind k, size_t plugin = 0, size_t opt = 0) { return (uint64_t)k << 48 | (uint64_t)plugin << 16 | opt; }
Kind kind_of(uint64_t a) { return (Kind)(a >> 48); }
size_t plugin_of(uint64_t a) { return (size_t)(a >> 16 & 0xffffffff); }
size_t opt_of(uint64_t a) { return (size_t)(a & 0xffff); }

void __fastcall on_switch(Capture* self, uint8_t checked, void* window, void* app);
void __fastcall on_click(Capture* self, void* event, void* window, void* app);
void __fastcall on_select(Capture* self, SStr* value, void* window, void* app);
#define VTABLE(f) {nullptr, (void*)sizeof(Capture), (void*)8, (void*)&f, (void*)&f, (void*)&f}
const void* const kSwitchVtable[6] = VTABLE(on_switch);
const void* const kClickVtable[6] = VTABLE(on_click);
const void* const kSelectVtable[6] = VTABLE(on_select);
// Vencord's "Notification Style" (Settings.notifications.useNative), saved as Cinder.notifications.
const char* const kNotifStyles[3] = {"not-focused", "always", "never"};
// (as js/@api/Notifications.js decides: one that does something when clicked needs a Desktop notification)
const char* const kNotifLabels[3] = {"Desktop notifications when Discord is not focused, and for those you can click",
                                     "Always use Desktop notifications", "Always use Cinder notifications (Discord's toasts)"};
int notif_style() {
    nlohmann::json n = cinder_setting("Cinder", "notifications");
    std::string v = n.is_object() && n.contains("useNative") && n["useNative"].is_string() ? n["useNative"].get<std::string>() : "";
    for (int i = 0; i < 3; i++) if (v == kNotifStyles[i]) return i;
    return 0;
}
std::weak_ptr<const std::string> g_remove_ask;   // UI thread, expires with the displayed removal identity
uint64_t g_remove_since = 0;
bool g_remove_reveal = false;   // only until the dialog has shown both choices
uint32_t g_review_shown = 0;
uint64_t g_review_since = 0;
// The question belongs to the definition that opened it, even when a replacement has the same name.
struct LiveQuestion {
    size_t plugin = (size_t)-1;
    uint64_t revision = 0, since = 0;
    bool matches(size_t i, const PluginDef& p) const {
        return plugin == i && revision && revision == p.revision && p.live == 0;
    }
} g_live_ask;
uint64_t g_cpp_ask = 0;   // UI thread: the last click that brought the question about a plugin's C++
CinderTabs g_tabs;   // UI thread, transient navigation only
std::atomic<bool> g_themes_inline{false};
#ifdef __APPLE__
constexpr bool kThemesTab = false;
#else
constexpr bool kThemesTab = true;
#endif
std::atomic<int> g_filter{0};   // Plugins page: 0 all, 1 enabled, 2 disabled, 3 with settings
const char* const kFilters[] = {"All plugins", "Enabled", "Disabled", "With settings"};
std::mutex g_expand_mu;
void (*g_expand_cb)(const std::string& plugin, bool open) = nullptr;
option_states::OpenPages g_pages;   // protected by g_expand_mu

// A plugin option changed on this page: JS runs its onChange (Vencord calls it for every change,
// not only the plugin's own writes) and answers with the options its hidden() now hides.
void (*g_setting_cb)(const std::string& plugin, const std::string& key) = nullptr;
void option_changed(const PluginDef* p, const PluginOption* o) {
    if (p && o && g_setting_cb) g_setting_cb(p->name, o->key);
}


std::string modal_key(const PluginDef& p) { return std::string("plugin:") + p.name; }

void set_callback(uint8_t* widget, size_t slot, const void* const* vtable, Capture action) {
    uint64_t* rc = (uint64_t*)fn<Alloc>(F_ALLOC)(8, 0x10 + sizeof(Capture));
    rc[0] = 1; rc[1] = 1; memcpy(rc + 2, &action, sizeof action);
    *(void**)(widget + slot) = rc;
    *(const void* const**)(widget + slot + 8) = vtable;
}

PluginList::Record plugin_at(size_t i) {
    auto entry = cinder_plugins().pin(i);
    return entry && !entry->gone ? entry : nullptr;
}
const PluginOption* option_at(const PluginDef* p, const Capture& control, OptionType type) {
    const auto* o = plugin_option_for(p, control.revision, opt_of(control.action), type);
    if (!o) return nullptr;
    return option_states::editable(p->name, o->key) ? o : nullptr;
}

nlohmann::json option_value(const PluginDef& p, const PluginOption& o) {
    nlohmann::json v = cinder_setting(p.name, o.key);
    return v.is_null() ? o.def : v;
}

// After a change made in one of Cinder's switch, click or select callbacks (UI thread, app: the
// callback's App): redraws the page, and on Windows an open modal too (ui/modal.cpp,
// modal_refresh_from_event: the modal's view is cached and the change does not notify it). What the
// change turned on or off may show anywhere, so the whole window follows; on Linux the page or modal
// goes first, by itself, so the switch does not wait for that.
void redraw_after_change(void* app) {
#ifdef _WIN32
    modal_refresh_from_event(app);
#else
    (void)app;
#endif
#ifdef __linux__
    native_page_request_page_redraw();
#endif
    native_page_request_redraw();
}

void __fastcall on_switch(Capture* self, uint8_t checked, void*, void* app) {
    uint64_t a = self->action;
    if (kind_of(a) == K_KEEP_STAFF) {   // applies at the next start (settings_entry decide())
        cinder_setting_set_bool("Cinder", "keepStaffPage", checked != 0);
        redraw_after_change(app);
        return;
    }
    if (kind_of(a) == K_PRIVACY_NOTES) {
        cinder_setting_set_bool("Cinder", "privacyNotes", checked != 0);
        redraw_after_change(app);
        return;
    }
    if (kind_of(a) == K_DEV_MODE) {
        cinder_setting_set_bool("Cinder", "developmentMode", checked != 0);
        cinder_sync_dev_files();
        if (!checked) {
            g_live_ask = {};
            cinder_end_live_reload();
        }
        redraw_after_change(app);
        return;
    }
    if (kind_of(a) == K_NATIVE_CODE) {   // (on only when everything for it is there; off always)
        if (!cinder_dev_mode()) return;
        if (!checked || native_plugins::checks().ready) cinder_setting_set_bool("Cinder", "nativeCode", checked != 0);
        redraw_after_change(app);
        return;
    }
    if (kind_of(a) == K_THEME) {   // plugin field: index into themes_list()
        std::vector<ThemeInfo> list = themes_list();
        size_t i = plugin_of(a);
        if (const auto* theme = theme_for_switch(list, self->revision, i)) {
            const bool sounds = opt_of(a) == 1;
            if (sounds) themes_set_sounds(theme->file, checked != 0);
            else themes_set_enabled(theme->file, checked != 0);
            vp_log("native page: theme %zu of %zu%s -> %d", i + 1, list.size(), sounds ? ", its sounds" : "", (int)checked);
            themes_apply(app);
        }
        native_page_request_redraw();
        return;
    }
    const auto p = plugin_at(plugin_of(a));
    if ((kind_of(a) == K_ENABLE || kind_of(a) == K_LIVE) && (!p || !self->revision || p->revision != self->revision)) {
        redraw_after_change(app);
        return;
    }
    if (kind_of(a) == K_ENABLE && p && p->fixed_enabled().has_value()) {
        // A stale event must not overwrite the saved choice of a fixed switch.
    } else if (kind_of(a) == K_ENABLE && p) {
        bool ok = cinder_setting_set_bool(p->name, "enabled", checked != 0);
        vp_log("native page: %s enabled -> %d%s", p->file_name ? "a user plugin" : p->name, (int)checked, ok ? "" : " (not saved)");
    } else if (kind_of(a) == K_LIVE && p) {
        if (checked && p->live == 0) g_live_ask = {plugin_of(a), p->revision, plat::now_ms()};
        else if (!checked && p->live > 0) {
            g_live_ask = {};
            cinder_user_plugin_live(p->name, false);
        }
    } else if (kind_of(a) == K_BOOL && p) {
        if (const PluginOption* o = option_at(p.get(), *self, OptionType::Boolean)) {
            cinder_setting_set_bool(p->name, o->key, checked != 0);
            option_changed(p.get(), o);
        }
    }
    redraw_after_change(app);
}

// ------------------------------------------------------------------ backup & restore

// Vencord's Backup & Restore page: settings as one JSON file. The export has Vencord's backup shape
// ({"settings": {...}}) plus "cinder": 1. Of a backup, Cinder's or Vencord's, the page first shows what
// it would change (slot "import:vencord", js/cinder/vencordImport.js). The file dialogs run on their own thread.
#ifndef __APPLE__
std::mutex g_backup_mu;
std::string g_backup_status;
std::atomic<bool> g_backup_busy{false};

void set_backup_status(const std::string& s) {
    { std::lock_guard<std::mutex> lk(g_backup_mu); g_backup_status = s; }
    vp_log("backup: %s", s.c_str());
    native_page_request_page_redraw();
}


#ifndef _WIN32
// A file picked in the desktop's dialog, "" when cancelled, or when there is none (err: why).
std::wstring pick_file(bool save, const wchar_t* title, const wchar_t* default_name, std::string& err) {
    std::string p = os_pick_file_ex(save, cinder_utf8(title), default_name ? cinder_utf8(default_name) : "",
                                     save ? "*.json" : "*.json settings.json.damaged-*", err);   // (a copy Cinder's note names)
    return cinder_wide(p);
}
// Where an export goes when there is no dialog to choose with: a new file in Cinder's folder.
std::string export_name(const std::filesystem::path& dir, std::string name) {
    const std::string stem = name.substr(0, name.rfind('.'));
    std::error_code ec;
    for (int i = 2; std::filesystem::exists(dir / name, ec) && i < 100; i++) name = stem + "-" + std::to_string(i) + ".json";
    return name;
}
#else
// A file picked in Windows' file dialog (IFileDialog), "" when cancelled or it failed.
std::wstring pick_file(bool save, const wchar_t* title, const wchar_t* default_name, std::string&) {
    IFileDialog* dlg = nullptr;
    HRESULT hr = CoCreateInstance(save ? CLSID_FileSaveDialog : CLSID_FileOpenDialog, nullptr, CLSCTX_INPROC_SERVER,
                                  IID_PPV_ARGS(&dlg));
    if (FAILED(hr)) { vp_log("backup: file dialog unavailable (%08lx)", (unsigned long)hr); return L""; }
    COMDLG_FILTERSPEC types[] = {{L"JSON files", save ? L"*.json" : L"*.json;settings.json.damaged-*"}, {L"All files", L"*.*"}};
    dlg->SetFileTypes(2, types);
    dlg->SetDefaultExtension(L"json");
    dlg->SetTitle(title);
    if (default_name) dlg->SetFileName(default_name);
    std::wstring out;
    hr = dlg->Show(nullptr);
    if (SUCCEEDED(hr)) {
        IShellItem* item = nullptr;
        if (SUCCEEDED(dlg->GetResult(&item))) {
            PWSTR path = nullptr;
            if (SUCCEEDED(item->GetDisplayName(SIGDN_FILESYSPATH, &path))) { out = path; CoTaskMemFree(path); }
            item->Release();
        }
    } else if (hr != HRESULT_FROM_WIN32(ERROR_CANCELLED)) {
        vp_log("backup: file dialog failed (%08lx)", (unsigned long)hr);
    }
    dlg->Release();
    return out;
}
#endif

DWORD WINAPI backup_thread(LPVOID param) {
    bool do_export = param != nullptr;
    if (native_page_cinder_dir().empty()) {
        set_backup_status("Cinder has no data folder.");
        g_backup_busy = false;
        return 0;
    }
#ifdef _WIN32
    HRESULT co = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);   // the file dialog is COM
#endif
    std::string err;
    if (do_export) {
        SYSTEMTIME t;
        GetLocalTime(&t);
        wchar_t name[64];
        swprintf(name, 64, L"cinder-settings-backup-%04u-%02u-%02u.json", t.wYear, t.wMonth, t.wDay);
        std::wstring file = pick_file(true, L"Export Cinder settings", name, err);
#ifdef __linux__
        if (!err.empty()) {
            std::filesystem::path dir = wpath(native_page_cinder_dir());
            std::string own = export_name(dir, cinder_utf8(name));
            set_backup_status(cinder_settings_export_to(dir / own) ? "Settings exported to " + own + " in Cinder's folder (" + err + ")."
                : "Could not export settings: " + err + ".");
        }
#endif
        if (!file.empty()) {
            set_backup_status(cinder_settings_export_to(wpath(file)) ? "Settings exported."
                : "Could not export settings. Check settings.json and choose a separate, writable file.");
        }
    } else {
        std::wstring file = pick_file(false, L"Import Cinder or Vencord settings", nullptr, err);
        if (!err.empty()) set_backup_status("Nothing was imported: " + err + ".");
        if (!file.empty()) {
            std::string text;
            const std::string wrong = read_picked_file(wpath(file), kBackupFileMax, text);
            nlohmann::json d = json_file(text);
            if (!wrong.empty()) set_backup_status(wrong + " Nothing was changed.");
            else if (!d.is_object()) set_backup_status("That file is not a settings backup.");
            else if (d.contains("cinder") && d["cinder"].is_number_integer() && d["cinder"] > 1)
                set_backup_status("This backup is from a newer version of Cinder. Update Cinder first, then import it.");
            else set_backup_status(cinder_js_preview_vencord(text, false, "", d.contains("cinder") ? kBackupFileMax : kVencordFileMax)
                ? "" : "Could not show what the file would change: Cinder's plugins are off. Nothing was changed.");
        }
    }
#ifdef _WIN32
    if (SUCCEEDED(co)) CoUninitialize();
#endif
    g_backup_busy = false;
    return 0;
}
#endif  // !__APPLE__ (backup & restore: not on macOS yet)

// ------------------------------------------------------------------ Cinder tab: logs, credits, relaunch

// Cinder's own modals (ui/modal.cpp keys; it prefixes them with "cinder:").
enum ModalId : size_t { M_NOTIFS, M_LOGS, M_CREDIT, M_HELP };
enum HelpClick : size_t { H_OPEN, H_SERVER, H_ISSUE, H_COPY };   // K_MODAL's plugin field for M_HELP
const char kNotifModal[] = "notification-log", kLogsModal[] = "cinder-logs", kCreditPrefix[] = "credit:", kHelpModal[] = "get-help";

// The people behind Cinder, shown on the banner. Edit here: name, Discord user id, role, GitHub
// login, website (nullptr: none).
struct Credit { const char* name; uint64_t user; const char* role; const char* github; const char* website; };
const Credit kCredits[] = {
    {"Inimi", 301062520679170066ull, "Creator", "InimicalPart", "https://inimi.dev"},
    {"nathan", 443504332814417941ull, "Contributor", "narphaaa", "https://narphaaa.com/"}, // private-check: ok, unchanged public contributor ID
    {"Ray", 516333697163853828ull, "Contributor", "1rb", nullptr},   // private-check: ok, the account Ray chose for the credits
    {"SoulThread", 514961805517258772ull, "Contributor", "soulthread2597", "https://soulthread.dev"},
};
constexpr size_t kCreditCount = sizeof kCredits / sizeof kCredits[0];
std::string credit_key(size_t i) { return std::string(kCreditPrefix) + std::to_string(i); }

// Off the UI thread: the browser (shell, xdg-open) can take a moment to answer.
void open_url_async(const std::string& url) {
#ifdef __APPLE__
    cinder_open_url_direct(url);   // NSWorkspace returns at once
#else
    std::thread([url] { cinder_open_url_direct(url); }).detach();
#endif
}

// ---- Notification Log (Vencord's): what showNotification showed, newest first, kept in
// notification-log.json in Cinder's folder so it survives restarts, up to
// Settings.notifications.logLimit (Vencord's default 50) entries. Written by the JS thread
// (cinder_notif_log_add), read and edited on the UI thread.
struct NotifEntry { uint32_t id = 0; std::string title, body; int64_t ts = 0; };
std::mutex g_notif_mu;
std::deque<NotifEntry> g_notifs;
bool g_notifs_loaded = false;
uint32_t g_notif_next = 1;

const std::filesystem::path& notif_path() {   // (asked for once: it looks at the folder)
    static const std::filesystem::path p = [] {
        const std::filesystem::path d = plat::data_dir();
        return d.empty() ? d : d / "notification-log.json";
    }();
    return p;
}
std::string notif_read() {
    std::string text;
    return !notif_path().empty() && plat::read_file(notif_path(), text) ? text : std::string();
}
void notif_parse_locked(const std::string& text) {
    if (g_notifs_loaded) return;
    g_notifs_loaded = true;
    nlohmann::json a = json_file(text);
    if (!a.is_array()) return;
    for (const auto& e : a) {
        if (!e.is_object()) continue;
        NotifEntry n;
        n.id = g_notif_next++;
        if (e.contains("title") && e["title"].is_string()) n.title = e["title"].get<std::string>();
        if (e.contains("body") && e["body"].is_string()) n.body = e["body"].get<std::string>();
        if (e.contains("timestamp") && e["timestamp"].is_number()) n.ts = e["timestamp"].get<int64_t>();
        g_notifs.push_back(std::move(n));
    }
}
// At the start, on a thread of its own, so that neither Discord's UI thread nor the plugins' wait for the disk later.
void notif_preload() {
    const std::string text = notif_read();
    std::lock_guard<std::mutex> lk(g_notif_mu);
    notif_parse_locked(text);
}
void notif_load_locked() { if (!g_notifs_loaded) notif_parse_locked(notif_read()); }
nlohmann::json notif_json_locked() {
    nlohmann::json a = nlohmann::json::array();
    for (const auto& n : g_notifs) a.push_back({{"title", n.title}, {"body", n.body}, {"timestamp", n.ts}, {"id", std::to_string(n.ts)}});
    return a;
}
void notif_save_locked() {
    if (!notif_path().empty()) cinder_file_put(notif_path(), notif_json_locked().dump(-1, ' ', false, nlohmann::json::error_handler_t::replace));
}
void notif_delete(uint32_t id) {
    std::lock_guard<std::mutex> lk(g_notif_mu);
    notif_load_locked();
    for (auto it = g_notifs.begin(); it != g_notifs.end(); ++it)
        if (it->id == id) { g_notifs.erase(it); break; }
    notif_save_locked();
}
void notif_clear() {
    std::lock_guard<std::mutex> lk(g_notif_mu);
    notif_load_locked();
    g_notifs.clear();
    notif_save_locked();
    vp_log("settings: notification log cleared");
}
std::vector<NotifEntry> notif_snapshot() {
    std::lock_guard<std::mutex> lk(g_notif_mu);
    notif_load_locked();
    return {g_notifs.begin(), g_notifs.end()};
}

// "3:51 PM" today, "Dec 18, 3:51 PM" before (Vencord shows the time of day).
std::string notif_time(int64_t ms) {
    if (ms <= 0) return "";
    time_t t = (time_t)(ms / 1000), now = time(nullptr);
    struct tm lt{}, ln{};
#ifdef _WIN32
    localtime_s(&lt, &t);
    localtime_s(&ln, &now);
#else
    localtime_r(&t, &lt);
    localtime_r(&now, &ln);
#endif
    static const char* const kMonths[12] = {"Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"};
    int h = lt.tm_hour % 12;
    char buf[48];
    if (lt.tm_year == ln.tm_year && lt.tm_yday == ln.tm_yday)
        snprintf(buf, sizeof buf, "%d:%02d %s", h ? h : 12, lt.tm_min, lt.tm_hour < 12 ? "AM" : "PM");
    else
        snprintf(buf, sizeof buf, "%s %d, %d:%02d %s", kMonths[lt.tm_mon % 12], lt.tm_mday, h ? h : 12, lt.tm_min,
                 lt.tm_hour < 12 ? "AM" : "PM");
    return buf;
}

// ---- Cinder Logs: the end of cindercore.log (the log this runtime writes), read when the viewer opens
// and on Refresh. Secrets never reach the screen: see redact.
constexpr size_t kLogLines = 500;
std::mutex g_logv_mu;
std::vector<std::string> g_logv;
ScrollToEnd g_logv_end;   // the viewer goes to its end (open, Refresh): ui/tree_window.h
int g_logv_nudges = 0;    // redraws it may still ask for on the way there
std::atomic<const char*> g_log_copy{"Copy"};   // the Copy button's label: what came of the last click

std::filesystem::path log_path() {
#ifdef __APPLE__
    return {};   // macOS logs elsewhere (cinder.log) and has no viewer (no modals there yet)
#else
    std::wstring d = native_page_cinder_dir();
    return d.empty() ? std::filesystem::path() : std::filesystem::path(wpath(d)) / "cindercore.log";
#endif
}

bool token_char(char c) { return isalnum((unsigned char)c) || c == '_' || c == '-' || c == '.' || c == '+' || c == '/' || c == '='; }

// Token-like values become [redacted]: whatever follows "token", "authorization", "password",
// "secret" or "cookie" (after ':', '=', quotes or spaces, 12+ characters), and anything shaped like
// a Discord token (three dot-separated base64 runs) or an mfa. token wherever it appears.
std::string redact(const std::string& in) {
    std::string s = in, low = in;
    for (auto& c : low) c = (char)tolower((unsigned char)c);
    static const char* const kKeys[] = {"token", "authorization", "password", "secret", "cookie"};
    std::vector<std::pair<size_t, size_t>> cut;
    for (const char* k : kKeys) {
        for (size_t at = low.find(k); at != std::string::npos; at = low.find(k, at + 1)) {
            size_t i = at + strlen(k);
            while (i < s.size() && token_char(s[i]) && isalpha((unsigned char)s[i])) i++;   // "tokens", "token_id"...
            size_t j = i;
            while (j < s.size() && (s[j] == ':' || s[j] == '=' || s[j] == '"' || s[j] == '\'' || s[j] == ' ' || s[j] == '\t')) j++;
            if (j < s.size() && low.compare(j, 7, "bearer ") == 0) j += 7;
            if (j < s.size() && low.compare(j, 4, "bot ") == 0) j += 4;
            size_t e = j;
            while (e < s.size() && token_char(s[e])) e++;
            if (e - j >= 12) cut.push_back({j, e});
        }
    }
    // Discord token shape: [A-Za-z0-9_-]{20,} . [..]{5,} . [..]{20,}
    for (size_t i = 0; i < s.size();) {
        auto run = [&](size_t p) { size_t q = p; while (q < s.size() && (isalnum((unsigned char)s[q]) || s[q] == '_' || s[q] == '-')) q++; return q; };
        size_t a = run(i);
        if (a - i >= 20 && a < s.size() && s[a] == '.') {
            size_t b = run(a + 1);
            if (b - a - 1 >= 5 && b < s.size() && s[b] == '.') {
                size_t c = run(b + 1);
                if (c - b - 1 >= 20) { cut.push_back({i, c}); i = c; continue; }
            }
        }
        if (low.compare(i, 4, "mfa.") == 0) {
            size_t c = run(i + 4);
            if (c - i - 4 >= 20) { cut.push_back({i, c}); i = c; continue; }
        }
        i = a > i ? a : i + 1;
    }
    if (cut.empty()) return s;
    std::sort(cut.begin(), cut.end());
    std::string out;
    size_t pos = 0;
    for (auto [a, b] : cut) {
        if (b <= pos) continue;
        if (a < pos) a = pos;
        out.append(s, pos, a - pos);
        out += "[redacted]";
        pos = b;
    }
    out.append(s, pos, std::string::npos);
    return out;
}

void logv_load() {
    g_log_copy = "Copy";
    std::vector<std::string> lines;
    std::filesystem::path p = log_path();
#ifndef __APPLE__
    // Something else is there, so nothing of it is shown (core/log_file.h).
    cinder_log_flush();
    if (cinder_log_refused()) { p.clear(); lines.push_back("cindercore.log in Cinder's folder isn't a plain file, or can't be written, so there is no log. Move away what is there and restart Discord."); }
#endif
    std::ifstream f(p, std::ios::binary);
    if (!p.empty() && f) {
        f.seekg(0, std::ios::end);
        std::streamoff size = f.tellg();
        std::streamoff from = size > (std::streamoff)(512 * 1024) ? size - 512 * 1024 : 0;
        f.seekg(from);
        std::string text((std::istreambuf_iterator<char>(f)), std::istreambuf_iterator<char>());
        size_t start = 0;
        if (from > 0) { size_t nl = text.find('\n'); start = nl == std::string::npos ? text.size() : nl + 1; }   // a partial first line
        for (size_t i = start; i < text.size();) {
            size_t e = text.find('\n', i);
            if (e == std::string::npos) e = text.size();
            std::string l = text.substr(i, e - i);
            if (!l.empty() && l.back() == '\r') l.pop_back();
            if (!l.empty()) lines.push_back(utf8_repair(redact(l)));   // "%.40s" in the log may end inside a character
            i = e + 1;
        }
        if (lines.size() > kLogLines) lines.erase(lines.begin(), lines.end() - kLogLines);
    }
    std::lock_guard<std::mutex> lk(g_logv_mu);
    g_logv = std::move(lines);
    end_arm(g_logv_end);
    g_logv_nudges = 4;
}
// Up to 512 KB of a file: read on a thread of its own, and shown when it is there.
void logv_load_soon() {
    plat::start_thread(256 << 10, [] {
        logv_load();
#ifdef _WIN32
        modal_refresh_soon();
#endif
        native_page_request_redraw();
    });
}
std::vector<std::string> logv_snapshot() {
    std::lock_guard<std::mutex> lk(g_logv_mu);
    return g_logv;
}

// ---- Get Help: where people can ask, and on Linux the report of "cinder --doctor --share", to read and then to copy. Its
// words are the launcher's (patcher/support_report.py): what that leaves out can't come in here.
const char kServerUrl[] = "https://discord.gg/qjFwxh7JRA";
const char kIssueUrl[] = "https://github.com/cindermod/cinder/issues/new?template=bug.yml";
std::atomic<const char*> g_help_copy{"Copy Report"};   // the button's label: what came of the last click
#ifdef __linux__
std::mutex g_help_mu;
std::string g_help_report;
enum class HelpReport { making, there, failed } g_help_state = HelpReport::failed;
bool relaunch_possible();
bool help_report_possible() { return relaunch_possible(); }   // the launcher that this Discord was started with is there
// It takes about a second, so on a thread of its own. What was there from before isn't shown meanwhile.
void help_load_soon() {
    g_help_copy = "Copy Report";
    {
        std::lock_guard<std::mutex> lk(g_help_mu);
        if (!help_report_possible() || g_help_state == HelpReport::making) return;
        g_help_state = HelpReport::making;
        g_help_report.clear();
    }
    plat::start_thread(256 << 10, [] {
        std::string text = os_support_report(getenv("CINDER_LAUNCHER"));
        vp_log("settings: the support report %s", text.empty() ? "could not be made" : "is there");
        {
            std::lock_guard<std::mutex> lk(g_help_mu);
            g_help_state = text.empty() ? HelpReport::failed : HelpReport::there;
            g_help_report = utf8_repair(text);
        }
        native_page_request_redraw();
    });
}
void help_copy() {
    std::string text;
    {
        std::lock_guard<std::mutex> lk(g_help_mu);
        text = g_help_report;
    }
    if (text.empty()) return;
    plat::clipboard_copy(text + "\n", [](bool ok, std::string why) {
        g_help_copy = ok ? "Copied" : "Couldn't Copy";
        if (!ok) tell_user("Couldn't copy the report" + (why.empty() ? "" : ": " + why));
        native_page_request_redraw();
    });
}
#endif

// ---- Relaunch Discord (Vencord's quick action): start Phoenix again the way Cinder started it, so
// it comes back with Cinder, then end this process. Windows: the running Discord.exe is Cinder's
// patched build, which loads cindercore.dll by itself; the new process waits (in vpcore's DllMain,
// CINDER_RELAUNCH_WAIT) for this one to be gone before Phoenix's single-instance check runs.
// Linux: Cinder's launcher (CINDER_LAUNCHER, as relaunch.cpp uses) once this process has exited.
// macOS: `open -n` on the patched copy, whose Info.plist sets DYLD_INSERT_LIBRARIES, once this
// process has exited.
#ifdef _WIN32
constexpr wchar_t kRuntimeDll[] = L"cindercore.dll";   // patcher/buildinfo.py RUNTIME_DLL

std::wstring quote_arg(const std::wstring& a) {
    if (!a.empty() && a.find_first_of(L" \t\"") == std::wstring::npos) return a;
    std::wstring q = L"\"";
    for (wchar_t c : a) { if (c == L'"') q += L'\\'; q += c; }
    return q + L"\"";
}
#elif defined(__APPLE__)
std::string relaunch_app() {   // the .app this process runs from, when it is Cinder's copy
    char buf[4096];
    uint32_t n = sizeof buf;
    if (_NSGetExecutablePath(buf, &n) != 0) return "";
    char real[PATH_MAX];
    if (!realpath(buf, real)) return "";
    std::string exe = real;
    size_t at = exe.rfind("/Contents/MacOS/");
    if (at == std::string::npos) return "";
    std::string app = exe.substr(0, at), plist;
    if (!plat::read_file(app + "/Contents/Info.plist", plist) || plist.find("DYLD_INSERT_LIBRARIES") == std::string::npos) return "";
    return app;
}
#endif

bool relaunch_possible() {
#ifdef _WIN32
    // Cinder's patched build: its Discord.exe loads the cindercore.dll beside it at startup.
    static const bool ok = [] {
        wchar_t exe[4096];
        DWORD n = GetModuleFileNameW(nullptr, exe, 4096);
        if (!n || n >= 4096) return false;
        std::wstring dll = exe;
        size_t slash = dll.find_last_of(L"\\/");
        if (slash == std::wstring::npos) return false;
        dll = dll.substr(0, slash + 1) + kRuntimeDll;
        return GetFileAttributesW(dll.c_str()) != INVALID_FILE_ATTRIBUTES;
    }();
    return ok;
#elif defined(__APPLE__)
    static const bool ok = !relaunch_app().empty();
    return ok;
#else
    const char* l = getenv("CINDER_LAUNCHER");
    return l && *l && access(l, X_OK) == 0;
#endif
}

#ifndef _WIN32
// /bin/sh waits for this process to exit, then runs "$1" (and the rest).
bool spawn_after_exit(const char* run, std::vector<std::string> args) {
    std::string pid = std::to_string((long)getpid());
    std::string script = std::string("while kill -0 \"$0\" 2>/dev/null; do sleep 0.1; done; ") + run;
    std::vector<std::string> all = {"sh", "-c", script, pid};
    all.insert(all.end(), args.begin(), args.end());
    std::vector<char*> argv;
    for (auto& a : all) argv.push_back(a.data());
    argv.push_back(nullptr);
    posix_spawnattr_t attr;
    posix_spawnattr_init(&attr);
#ifdef POSIX_SPAWN_SETSID
    posix_spawnattr_setflags(&attr, POSIX_SPAWN_SETSID);   // not in Discord's process group
#endif
    pid_t child = 0;
    int rc = posix_spawn(&child, "/bin/sh", nullptr, &attr, argv.data(), CINDER_ENVIRON);
    posix_spawnattr_destroy(&attr);
    return rc == 0;
}
#endif

void relaunch_now() {
#ifdef _WIN32
    const auto quiet = plugin_start_notes().try_relaunch();
    if (!quiet) {
        tell_user("Cinder is checking recently started plugins. Try Relaunch Discord again in a minute or quit normally.");
        return;
    }
    wchar_t exe[4096];
    DWORD n = GetModuleFileNameW(nullptr, exe, 4096);
    if (!n || n >= 4096) { vp_log("settings: relaunch failed (no exe path)"); return; }
    int argc = 0;
    LPWSTR* argv = CommandLineToArgvW(GetCommandLineW(), &argc);
    std::wstring cmd = quote_arg(exe);
    for (int i = 1; argv && i < argc; i++) {
        if (wcsncmp(argv[i], L"--start-", 8) == 0) continue;   // --start-minimized / -inactive: come back visible
        cmd += L" " + quote_arg(argv[i]);
    }
    if (argv) LocalFree(argv);
    std::wstring dir = exe;
    dir.resize(dir.find_last_of(L"\\/") == std::wstring::npos ? 0 : dir.find_last_of(L"\\/"));
    SetEnvironmentVariableW(L"CINDER_RELAUNCH_WAIT", std::to_wstring(GetCurrentProcessId()).c_str());
    STARTUPINFOW si{};
    si.cb = sizeof si;
    PROCESS_INFORMATION pi{};
    BOOL ok = CreateProcessW(exe, cmd.data(), nullptr, nullptr, FALSE, DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP, nullptr,
                             dir.empty() ? nullptr : dir.c_str(), &si, &pi);
    SetEnvironmentVariableW(L"CINDER_RELAUNCH_WAIT", nullptr);
    if (!ok) { vp_log("settings: relaunch failed (CreateProcess %lu)", GetLastError()); return; }
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
    vp_log("settings: relaunch via the patched Discord.exe, pid %lu waits for %lu", pi.dwProcessId, GetCurrentProcessId());
    cinder_settings_flush();
    cinder_files_flush();
    cinder_log_flush();
    TerminateProcess(GetCurrentProcess(), 0);
#elif defined(__APPLE__)
    std::string app = relaunch_app();
    // As the launcher's launch_command: CINDER_* variables (tests, diagnostics) go on with --env.
    std::vector<std::string> args = {app};
    for (char** e = CINDER_ENVIRON; e && *e; e++)
        if (strncmp(*e, "CINDER_", 7) == 0) { args.push_back("--env"); args.push_back(*e); }
    if (app.empty() || !spawn_after_exit("app=\"$1\"; shift; exec /usr/bin/open -n \"$@\" \"$app\" --args -ApplePersistenceIgnoreState YES", args)) {
        vp_log("settings: relaunch failed (%s)", app.empty() ? "not Cinder's copy" : "spawn");
        return;
    }
    vp_log("settings: relaunch via open -n");
    cinder_settings_flush();
    cinder_files_flush();
    cinder_log_flush();
    _exit(0);
#else
    const char* launcher = getenv("CINDER_LAUNCHER");
    if (!relaunch_possible() || !spawn_after_exit("exec \"$1\"", {launcher})) {
        vp_log("settings: relaunch failed (%s)", relaunch_possible() ? "spawn" : "no CINDER_LAUNCHER");
        return;
    }
    vp_log("settings: relaunch via the launcher");
    cinder_settings_flush();
    cinder_files_flush();
    cinder_log_flush();
    _exit(0);
#endif
}

// ---- the banner's credit links and a plugin's authors: plain text with a press listener (ui_inject_add_press, routed
// here by native_page_press) and a hover listener for the hover colour.
constexpr uint64_t kPressTag = 0xC1DE000000000000ull, kPressMask = 0xffff000000000000ull;
std::atomic<int64_t> g_link_hover{-1};   // the link under the mouse (without the tag)

void open_credit(size_t i) {
    if (i >= kCreditCount) return;
    vp_log("settings: credits: %s", kCredits[i].name);
    if (modal_ready() && modal_request_open(credit_key(i))) return;
    open_url_async(std::string("https://github.com/") + kCredits[i].github);   // no modals (macOS): their GitHub
}

// An author's Discord profile, in the browser: a click on this page has no way to open Phoenix's own (nav_open_user_profile).
void open_author(size_t plugin, size_t author) {
    const auto p = plugin_at(plugin);
    if (!p || author >= p->author_ids.size()) return;
    const std::string url = author_profile_url(p->author_ids[author]);
    if (url.empty()) return;
    vp_log("settings: opening an author's profile in the browser");
    open_url_async(url);
}

void __fastcall on_click(Capture* self, void* event, void* window, void* app) {
    uint64_t a = self->action;
    switch (kind_of(a)) {
    case K_TAB: {
        const CinderTabLayout layout{kThemesTab, g_themes_inline, cinder_dev_mode()};
        if (g_tabs.select(static_cast<CinderTab>(opt_of(a)), layout)) redraw_after_change(app);
        return;
    }
    case K_RELAUNCH:
        relaunch_now();   // returns only when it failed
        return;
    case K_MODAL:   // opt: ModalId; plugin: the credit for M_CREDIT, HelpClick for M_HELP
        if (opt_of(a) == M_CREDIT) { open_credit(plugin_of(a)); return; }
        if (opt_of(a) == M_HELP) {
            if (plugin_of(a) == H_SERVER) open_url_async(kServerUrl);
            if (plugin_of(a) == H_ISSUE) open_url_async(kIssueUrl);
#ifdef __linux__
            if (plugin_of(a) == H_COPY) help_copy();
            if (plugin_of(a) == H_OPEN) help_load_soon();
#endif
            if (plugin_of(a) == H_OPEN) modal_request_open(kHelpModal);
            return;
        }
        if (opt_of(a) == M_LOGS) logv_load_soon();
        modal_request_open(opt_of(a) == M_NOTIFS ? std::string(kNotifModal) : std::string(kLogsModal));
        return;
    case K_MODAL_CLOSE:
        modal_request_close(opt_of(a) == M_NOTIFS ? std::string(kNotifModal)
                            : opt_of(a) == M_LOGS ? std::string(kLogsModal) : opt_of(a) == M_HELP ? std::string(kHelpModal) : credit_key(plugin_of(a)));
        return;
    case K_NOTIF_DEL:
        notif_delete((uint32_t)plugin_of(a));
        redraw_after_change(app);
        return;
    case K_NOTIF_CLEAR:
        notif_clear();
        redraw_after_change(app);
        return;
    case K_LOG_REFRESH:
        logv_load_soon();
        return;
    case K_LOG_COPY: {
        std::string all;
        for (const auto& l : logv_snapshot()) { all += l; all += '\n'; }
        size_t size = all.size();
        plat::clipboard_copy(all, [size](bool ok, std::string why) {   // (Linux: another thread, a moment later)
            vp_log("settings: copied %zu bytes of the log (%s)", size, ok ? "ok" : "failed");
            g_log_copy = ok ? "Copied" : "Couldn't Copy";
            if (!ok) tell_user("Couldn't copy the log" + (why.empty() ? "" : ": " + why));
            native_page_request_redraw();
        });
        redraw_after_change(app);
        return;
    }
    case K_PROFILE: {   // plugin: the credit
        size_t i = plugin_of(a);
        if (i >= kCreditCount) return;
        modal_request_close(credit_key(i));
        bool ok = nav_open_user_profile(kCredits[i].user, event, window, app);
        vp_log("settings: credits: profile of %s %s", kCredits[i].name, ok ? "opened" : "not available");
        return;
    }
    case K_AUTHOR:   // opt: the author
        open_author(plugin_of(a), opt_of(a));
        return;
    case K_LINK: {   // plugin: the credit; opt 0 GitHub, 1 website
        size_t i = plugin_of(a);
        if (i >= kCreditCount) return;
        if (opt_of(a) == 0) open_url_async(std::string("https://github.com/") + kCredits[i].github);
        else if (kCredits[i].website) open_url_async(kCredits[i].website);
        return;
    }
    default:
        break;
    }
#ifndef __APPLE__
    if (kind_of(a) == K_BACKUP) {   // opt 1: export, 0: import
        bool expect = false;
        vp_log("backup: %s clicked", opt_of(a) ? "export" : "import");
        if (!g_backup_busy.compare_exchange_strong(expect, true)) return;
        HANDLE t = CreateThread(nullptr, 0, backup_thread, opt_of(a) ? (LPVOID)1 : nullptr, 0, nullptr);
        if (t) CloseHandle(t); else g_backup_busy = false;
        return;
    }
#elif defined(__APPLE__)
    if (kind_of(a) == K_BACKUP) { mac_backup_start(opt_of(a) != 0); return; }   // platform/mac/backup_mac.mm
#endif
    if (kind_of(a) == K_SOURCE) {
        vp_log("native page: opening the source code");
#ifdef __APPLE__
        cinder_open_url_direct(kSourceUrl);   // NSWorkspace returns at once
#else
        // Off the UI thread: the shell (or xdg-open) can take a moment to answer.
        std::thread([] { cinder_open_url_direct(kSourceUrl); }).detach();
#endif
        return;
    }
    if (kind_of(a) == K_THEME_RELOAD) {
        themes_reload();
        return;
    }
    if (kind_of(a) == K_DOWNLOAD) {
        if (!g_review_shown || g_review_shown != plugin_of(a)) return;
        if (opt_of(a) == 1 && plat::now_ms() - g_review_since < (uint64_t)userplugins::kReadMs)
            return tell_user("Check the download first, then choose Save File again.");
        cinder_download_answer(g_review_shown, opt_of(a) == 1);
        g_review_shown = 0;
        return;
    }
    if (kind_of(a) == K_ANSWER) {   // plugin field: the question's id. opt 1: yes
        cinder_user_answer(plugin_of(a), opt_of(a) == 1);
        return;
    }
    size_t pi = plugin_of(a);
    const auto p = plugin_at(pi);
    if (kind_of(a) == K_LIVE) {   // the question below that switch. opt 1: yes
        if (!p || self->revision != p->revision || !g_live_ask.matches(pi, *p)) return;
        if (opt_of(a) == 1 && plat::now_ms() - g_live_ask.since < (uint64_t)userplugins::kReadMs) return tell_user("That was quick. Read it first, then click again.");
        g_live_ask = {};
        if (opt_of(a) == 1) cinder_user_plugin_live(p->name, true);
        redraw_after_change(app);
        return;
    }
#ifndef __APPLE__
    if (kind_of(a) == K_OPEN) {   // 0: Cinder folder, 1: user plugins folder, 2: themes folder, 3: cindercore.log, 4: how to make a theme (website)
        if (opt_of(a) == 4) { open_url_async("https://cinder.inimi.dev/docs-themes"); return; }
        std::wstring dir = native_page_cinder_dir();
        if (dir.empty()) return;
        if (opt_of(a) == 1) dir += L"\\userplugins";
        if (opt_of(a) == 2) dir = themes_dir();
        const bool folder = opt_of(a) != 3;
        if (!folder) dir += L"\\cindercore.log";
        // Off the UI thread: the disk and Explorer can take a moment to answer.
        const bool plugins = opt_of(a) == 1;
        plat::start_thread(256 << 10, [dir, folder, plugins] {
            if (folder) CreateDirectoryW(dir.c_str(), nullptr);
            if (plugins) cinder_watch_user_plugins();
#ifdef _WIN32
            ShellExecuteW(nullptr, L"open", dir.c_str(), nullptr, nullptr, SW_SHOWNORMAL);
#else
            std::string why;
            std::error_code ec;
            if (!os_open_path(dir, why)) {
                vp_log("settings: a folder could not be opened: %s", why.c_str());
                tell_user((std::filesystem::is_directory(wpath(dir), ec) ? "Couldn't open the folder: " : "Couldn't open the file: ") + why);
            }
#endif
        });
        return;
    }
#elif defined(__APPLE__)
    if (kind_of(a) == K_OPEN) { mac_open_dir(opt_of(a)); return; }   // platform/mac/backup_mac.mm
#endif
    if (kind_of(a) == K_NEW_PLUGIN) {
        static dev_files::StarterClick starter;
        if (!cinder_dev_mode()) return;
        auto started = starter.begin(plat::now_ms());
        if (!started) return;
        plat::start_thread(256 << 10, [started] {
            started->store(true);
            const std::string name = cinder_new_plugin();
            if (name.empty()) {
                if (cinder_dev_mode()) tell_user("Couldn't create the plugin and its editor files. Check folder permissions and free space.");
                return;
            }
            cinder_watch_user_plugins();
            const std::string text = "Made " + name + " in your plugins folder. Cinder asks about it now.";
            if (toast_available()) toast_show(text, 1);
            else cinder_notify("Cinder", text, nullptr);
        });
        if (starter.failed(started)) tell_user("Couldn't start New Plugin. Please try again.");
        return;
    }
    if (kind_of(a) == K_ADD) {   // opt 0: a file, 1: a link, 2: an update of this plugin from its link
        if (opt_of(a) == 0) cinder_add_plugin();
        else if (opt_of(a) == 1) cinder_add_plugin_link();
        else if (p && p->link) cinder_add_plugin_link(p->name);
        return;
    }
    if (kind_of(a) == K_CPP) {   // opt 1: "Check Again" in the settings, 2 and 3: the answer to the question
        if (opt_of(a) == 1) { if (!cinder_dev_mode()) return; native_plugins::check_again(); redraw_after_change(app); }
        else if (p && p->file && opt_of(a) == 3 && plat::now_ms() - g_cpp_ask < (uint64_t)userplugins::kReadMs) tell_user("That was quick. Read it first, then click again.");
        else if (p && p->file) g_cpp_ask = opt_of(a) == 0 ? plat::now_ms() : g_cpp_ask, cinder_user_plugin_native(p->name, opt_of(a) == 3 ? NativeClick::yes : opt_of(a) == 2 ? NativeClick::no : NativeClick::build);
        return;
    }
    if (kind_of(a) == K_SWAP) {   // opt 1: the user's. Only what the button said when it was drawn
        if (!p || p->gone || !p->swap_button || self->revision != p->revision || p->swap_mine == (opt_of(a) == 1)) return;
        cinder_user_plugin_swap(p->name, opt_of(a) == 1);
        return;
    }
    if (kind_of(a) == K_REMOVE) {
        if (!p || !p->removal || p->gone) return;
        if (opt_of(a) == 0) {
            g_remove_ask = p->removal;
            g_remove_reveal = true;
            g_remove_since = plat::now_ms();
        } else {
            if (g_remove_ask.lock() != p->removal) return;
            if (opt_of(a) == 1 && plat::now_ms() - g_remove_since < (uint64_t)userplugins::kReadMs)
                return tell_user("Read the list of affected files first, then choose Move Files again.");
            g_remove_ask.reset();
            g_remove_reveal = false;
            if (opt_of(a) == 1) cinder_user_plugin_remove(p->name, *p->removal);
        }
        redraw_after_change(app);
        return;
    }
    if (kind_of(a) == K_EXPAND) {
        if (!p || !self->revision || self->revision != p->revision) return;
        bool open, was_modal;
        {
            std::lock_guard<std::mutex> lk(g_expand_mu);
            if (plugin_at(pi) != p) return;
            open = g_pages.open(pi);
            was_modal = !open && g_pages.close(pi);
        }
        if (g_expand_cb) g_expand_cb(p->name, open);
        // Vencord opens a plugin's settings in a modal; inline under the card when modals are off.
        if (open && modal_ready() && modal_request_open(modal_key(*p))) {
            bool shown;
            {
                std::lock_guard<std::mutex> lk(g_expand_mu);
                shown = g_pages.show_modal(pi);
            }
            if (!shown) modal_request_close(modal_key(*p));
        } else if (was_modal) {
            modal_request_close(modal_key(*p));
        }
    } else if ((kind_of(a) == K_DEC || kind_of(a) == K_INC) && p) {
        if (const PluginOption* o = option_at(p.get(), *self, OptionType::Number); o && !o->markers.empty()) {
            nlohmann::json v = option_value(*p, *o);
            double d = v.is_number() ? v.get<double>() : 0;
            bool up = kind_of(a) == K_INC;
            double next = up ? o->markers.back() : o->markers.front();
            for (double m : o->markers)
                if (up ? (m > d + 1e-9 && m < next) : (m < d - 1e-9 && m > next)) next = m;
            cinder_setting_set_number(p->name, o->key, next);
            option_changed(p.get(), o);
        }
    }
    redraw_after_change(app);
}

// value: the picked option's value, which we set to its index ("0", "1", ...). Ours are static
// strings (tag 0x18); the callee owns the value, and a heap one (tag 0x19) is left to leak.
void __fastcall on_select(Capture* self, SStr* value, void*, void* app) {
    uint64_t a = self->action;
    if (!value) return;
    std::string v;
    if (value->tag < 0x18) v.assign((const char*)value + 1, value->tag);
    else if (value->tag == 0x18) v.assign(value->ptr, value->len);
    size_t i = (size_t)atoi(v.c_str());
    if (kind_of(a) == K_FILTER) {
        if (!v.empty() && i < 4) g_filter = (int)i;
        redraw_after_change(app);
        return;
    }
    if (kind_of(a) == K_NOTIF_STYLE) {
        if (v.empty() || i >= 3) return;
        nlohmann::json n = cinder_setting("Cinder", "notifications");
        if (!n.is_object()) n = nlohmann::json::object();
        n["useNative"] = kNotifStyles[i];
        cinder_setting_set("Cinder", "notifications", n);
        vp_log("native page: notifications.useNative -> %s", kNotifStyles[i]);
        redraw_after_change(app);
        return;
    }
    const auto p = plugin_at(plugin_of(a));
    if (kind_of(a) != K_SELECT) return;
    const PluginOption* o = option_at(p.get(), *self, OptionType::Select);
    if (!o) return;
    if (v.empty() || i >= o->choices.size()) return;
    cinder_setting_set(p->name, o->key, o->choices[i].value);
    vp_log("native page: %s.%s -> choice %zu", p->name, o->key, i);
    option_changed(p.get(), o);
    redraw_after_change(app);
}

// ------------------------------------------------------------------ building

// CSS-like style on a box, written straight into the Div's StyleRefinement (gpui's Styled setters
// are inlined in Phoenix). Layout on 2.0.101321: Interactivity at *(div+8), its boxed base style at
// *(interactivity+0x410). Lengths are {u32 tag, f32}: tag 0 = px (2 = fraction); colours Hsla.
constexpr size_t kTextColor = 0x88, kFontWeight = 0x30, kFontSize = 0x38, kPadding = 0x198, kMargin = 0x218,
                 kWidth = 0x1e8, kHeight = 0x1f0, kBackground = 0x150, kRadius = 0x130, kJustify = 0x27c,
                 kAlignItems = 0x279, kCursor = 0x27d, kOverflowX = 0x270, kOverflowY = 0x271, kMaxHeight = 0x210;
// text_align: Option<TextAlign> (Left 0, Center 1, Right 2; 0xff = None). A box that centres its children centres a text as a
// whole; the lines of one that wraps start at its left edge without this. Discord's own setter writes the same byte. Read in
// four Linux builds, not yet on Windows and macOS: only written on Linux.
[[maybe_unused]] constexpr size_t kTextAlign = 0xce;
// position: Option<Position> (taffy: Relative 0, Absolute 1; 2 = None); inset: Edges<Option<Length>>
// top, right, bottom, left (unset sides keep their None). Found by native_page_wrap_bottom's test:
// an absolute box with right/bottom/left 0 spans its parent's width at the bottom.
constexpr size_t kPosition = 0x275, kInset = 0x1c8;
// Interactivity: element_id (Option<ElementId>; tag byte 0xff = None, 2 = Name with a SmolStr at +8),
// seen in mana's Scroll component (0x98d8050), which gives its div the id "mana-scroll" when it has
// none. gpui keeps a scrolled element's offset in element state, which needs an id.
size_t kElementId = 0x390;   // Linux: field ui_element_id (0 when unknown: no scrolling)
size_t kA11yLabel = 0, kA11yRole = 0;   // Linux, Windows: fields a11y_label and a11y_role (0 when unknown)
void read_a11y() {
    const int64_t label = cinder_field_opt("a11y_label", 0), role = cinder_field_opt("a11y_role", 0);
    if (kElementId && label > 0 && label < 0x400 && label % 8 == 0 && role >= 0x400 && role < 0x1000) {
        kA11yLabel = (size_t)label;
        kA11yRole = (size_t)role;
    } else {
        vp_log("native page: a11y_label and a11y_role not found on this build, screen readers get no names for plugins' buttons");
    }
}
// gpui Window: viewport_size (Size<Pixels>, two f32) — Linux: field ui_window_viewport (0: unknown).
size_t kViewport = 0;
// Interactivity: tracked_scroll_handle (Option<ScrollHandle>, null = None) — Linux and Windows:
// field ui_scroll_handle (0: unknown, no scrollbar). A ScrollHandle is an Rc<RefCell<ScrollHandleState>>;
// in the RcBox (strong, weak, borrow flag, then the state): the offset Rc<RefCell<Point>> at 0x40,
// bounds at 0x50 and max_offset at 0x60, both written by gpui's prepaint each frame (checked by
// the patcher's finders for the field and for ScrollHandle::new).
size_t kScrollHandle = 0;
#ifdef _WIN32
// Windows has no viewport field in the map: the client height of Phoenix's window instead (the
// foreground one when it is Phoenix's, else the tallest visible Zed::Window), in logical pixels.
BOOL CALLBACK tallest_zed(HWND h, LPARAM lp) {
    DWORD pid = 0;
    GetWindowThreadProcessId(h, &pid);
    wchar_t cls[32];
    if (pid != GetCurrentProcessId() || !IsWindowVisible(h) || !GetClassNameW(h, cls, 32) || wcscmp(cls, L"Zed::Window") != 0)
        return TRUE;
    RECT r, best;
    HWND* out = (HWND*)lp;
    if (GetClientRect(h, &r) && (!*out || (GetClientRect(*out, &best) && r.bottom > best.bottom))) *out = h;
    return TRUE;
}
// The largest window of Phoenix in logical pixels.
bool client_size_win(float& w, float& h) {
    HWND at = nullptr;
    EnumWindows(tallest_zed, (LPARAM)&at);
    RECT r;
    if (!at || !GetClientRect(at, &r)) return false;
    const UINT dpi = GetDpiForWindow(at);
    w = (float)(r.right - r.left) * 96.0f / (float)(dpi ? dpi : 96);
    h = (float)(r.bottom - r.top) * 96.0f / (float)(dpi ? dpi : 96);
    return true;
}
float client_height_win() {
    HWND h = GetForegroundWindow();
    DWORD pid = 0;
    wchar_t cls[32];
    if (h) GetWindowThreadProcessId(h, &pid);
    if (!h || pid != GetCurrentProcessId() || !GetClassNameW(h, cls, 32) || wcscmp(cls, L"Zed::Window") != 0) {
        h = nullptr;
        EnumWindows(tallest_zed, (LPARAM)&h);
    }
    RECT r;
    if (!h || !GetClientRect(h, &r)) return 0;
    UINT dpi = GetDpiForWindow(h);
    float v = (float)(r.bottom - r.top) * 96.0f / (float)(dpi ? dpi : 96);
    return (v >= 200 && v <= 20000) ? v : 0;
}
#endif
// The window's height in logical pixels, or 0 when unknown or implausible.
float viewport_height(const void* window) {
#ifdef _WIN32
    if (!kViewport) return client_height_win();
#endif
    if (!kViewport || !window) return 0;
    float w = 0, h = 0;
    SEH_TRY {
        memcpy(&w, (const uint8_t*)window + kViewport, 4);
        memcpy(&h, (const uint8_t*)window + kViewport + 4, 4);
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return 0; }
    return (w >= 200 && w <= 20000 && h >= 200 && h <= 20000) ? h : 0;
}

void put_len(uint8_t* p, uint32_t tag, float v) { memcpy(p, &tag, 4); memcpy(p + 4, &v, 4); }
// A length Cinder chose, in px at Discord's zoom of 100%. One that was measured (the window's height, a scrollbar) is
// already as it is on the screen: put_len.
void put_px(uint8_t* p, float v) { put_len(p, 0, v * ui_scale()); }
// 0xRRGGBBAA -> gpui Hsla (h, s, l, a in 0..1).
void put_hsla(uint8_t* p, uint32_t rgba) {
    float r = (rgba >> 24 & 255) / 255.f, g = (rgba >> 16 & 255) / 255.f, b = (rgba >> 8 & 255) / 255.f, a = (rgba & 255) / 255.f;
    float mx = (std::max)({r, g, b}), mn = (std::min)({r, g, b}), l = (mx + mn) / 2, h = 0, s = 0;
    if (mx != mn) {
        float d = mx - mn;
        s = l > 0.5f ? d / (2 - mx - mn) : d / (mx + mn);
        if (mx == r) h = (g - b) / d + (g < b ? 6 : 0);
        else if (mx == g) h = (b - r) / d + 2;
        else h = (r - g) / d + 4;
        h /= 6;
    }
    float v[4] = {h, s, l, a};
    memcpy(p, v, 16);
}
// Phoenix's spacing scale (token -> px at the current UI scale). When it is not found on this
// build, the base scale (4px a step) is used instead.
float spacing(uint8_t token) {
    if (g_fn[F_SPACING]) return fn<Spacing>(F_SPACING)(token);
    return token * 4.0f;
}

// div() + flex + flex_col (+ gap): a vertical stack.
void column(DivBuf& out, float gap_token) {
    DivBuf a, b;
    fn<DivNew>(F_DIV)(a.b, &kLoc);
    fn<DivMap>(F_FLEX)(b.b, a.b);
    fn<DivMap>(F_FLEX_COL)(a.b, b.b);
    if (gap_token > 0) {
        float px = spacing((uint8_t)gap_token);
        fn<DivGap>(F_GAP)(out.b, a.b, px);
    } else {
        memcpy(out.b, a.b, kDiv);
    }
}

void add_text(DivBuf& parent, SStr str) {
    DivBuf t;
    fn<DivChild>(F_CHILD_STR)(t.b, parent.b, &str);
    memcpy(parent.b, t.b, kDiv);
}
void add_text(DivBuf& parent, const char* s) { add_text(parent, sstr(s)); }

void add_div(DivBuf& parent, DivBuf& child) {
    DivBuf t;
    fn<DivChild>(F_CHILD_DIV)(t.b, parent.b, child.b);
    memcpy(parent.b, t.b, kDiv);
}

// A child with "layer" (CSS zIndex) goes in as gpui's deferred(child).with_priority(layer): laid
// out in place, painted after everything else (over Phoenix's own elements drawn later).
void add_layered(DivBuf& parent, DivBuf& child, const nlohmann::json& st) {
    auto it = st.find("layer");
    if (it == st.end() || !it->is_number() || !g_fn[F_DEFERRED_ANY]) { add_div(parent, child); return; }
    AnyBuf any;
    fn<DivIntoAny>(F_DIV_INTO_ANY)(any.b, child.b);
    alignas(16) uint8_t deferred[0x28];
    memcpy(deferred, any.b, 0x20);
    double layer = it->get<double>();
    uint64_t priority = layer > 0 ? (uint64_t)layer : 0;
    memcpy(deferred + 0x20, &priority, 8);
    fn<DivIntoAny>(F_DEFERRED_ANY)(any.b, deferred);
    DivBuf t;
    fn<DivChild>(F_CHILD_ANY)(t.b, parent.b, any.b);
    memcpy(parent.b, t.b, kDiv);
}

void add_switch(DivBuf& parent, const char* id, bool checked, const char* label, const char* desc, Capture action) {
    SwitchBuf a, b;
    fn<SwNew>(F_SW_NEW)(a.b, id, strlen(id), checked ? 1 : 0);
    SStr l = sstr(label);
    fn<SwStr>(F_SW_LABEL)(b.b, a.b, &l);
    if (desc && *desc) {
        SStr d = sstr(desc);
        fn<SwStr>(F_SW_DESC)(a.b, b.b, &d);
        memcpy(b.b, a.b, kSwitch);
    }
    set_callback(b.b, kSwitchSlot, kSwitchVtable, action);
    DivBuf row;
    fn<SwRow>(F_SW_ROW)(row.b, b.b);
    add_div(parent, row);
}

void div_map(DivBuf& d, Fn f) {
    DivBuf t;
    fn<DivMap>(f)(t.b, d.b);
    memcpy(d.b, t.b, kDiv);
}

void add_button(DivBuf& parent, const char* id, const char* label, Capture action) {
    ButtonBuf btn;
    SStr l = sstr(label);
    fn<BtnNew>(F_BTN_NEW)(btn.b, id, strlen(id), &l);
    set_callback(btn.b, kButtonSlot, kClickVtable, action);
    DivBuf t;
    fn<DivChild>(F_CHILD_BTN)(t.b, parent.b, btn.b);
    memcpy(parent.b, t.b, kDiv);
}

// Button style fields (written after Button::new, as Phoenix's own call sites do): variant byte,
// scale byte, icon u16 (0xffff none). Linux and macOS offsets from the patcher (fields
// ui_button_variant, ui_button_scale, ui_button_icon; read_button_styles); without them buttons
// keep Phoenix's defaults. Linux and macOS read them (read_button_styles); Windows checks the
// offsets of its builds on a fresh Button (probe_button_styles).
int64_t g_btn_variant = -1, g_btn_scale = -1, g_btn_icon = -1;
// Variants seen on 2.0.101686 (Linux): 0 primary, 1 secondary (grey), 2 critical, 4 positive,
// 8 ghost (icon only, no background). Scale 1 = small, 2 = medium (default). macOS 2.0.101652:
// the same (its one variant 8 button, "conjure-patch-note-dismiss", is a small XSmall icon).
enum { BV_PRIMARY = 0, BV_SECONDARY = 1, BV_GHOST = 8, BS_SMALL = 1 };
struct BtnStyle { int variant = -1, scale = -1, icon = -1; const char* fallback = nullptr; };
bool button_styles() { return g_btn_variant > 0 && g_btn_scale > 0 && g_btn_icon > 0; }
#ifdef _WIN32
// A fresh Button, made for looking at only. This is the first call of Button::new and runs on Cinder's
// start thread, long before a page is drawn, where nothing else would catch a fault. False on one.
bool fresh_button(uint8_t* b) {
    SStr l = sstr("");
    SEH_TRY {
        fn<BtnNew>(F_BTN_NEW)(b, "cinder-probe", 12, &l);
        return true;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}
// The offsets Button::new writes on 2.0.101321 and 2.0.101652 (`mov word [rax+0x312], 0xffff` no
// icon, `mov [rax+0x325], 2` medium, `mov [rax+0x32c], 0` primary; the same as macOS 2.0.101652,
// where the call sites were checked), or the ones the patcher read off Button::new (fields
// ui_button_icon/scale/variant; 0x33a, 0x350, 0x357 on 2.0.101989). Used only when a fresh Button
// shows exactly those defaults there; otherwise text buttons, as before.
void probe_button_styles() {
    const int64_t variant = cinder_field_opt("ui_button_variant", 0x32c), scale = cinder_field_opt("ui_button_scale", 0x325),
                  icon = cinder_field_opt("ui_button_icon", 0x312);
    if (variant <= 0 || scale <= 0 || icon <= 0 || (size_t)scale + 2 > kButton || (size_t)icon + 2 > kButton) return;
    // The defaults belong to 2.0.101321's 0x330-byte Button: not for a Button of another size.
    const bool from_map = cinder_field_opt("ui_button_variant", 0) && cinder_field_opt("ui_button_scale", 0) &&
                          cinder_field_opt("ui_button_icon", 0);
    if (!from_map && kButton != 0x330) return;
    if ((size_t)variant + 2 > kButton) return;
    ButtonBuf b;
    memset(b.b, 0xcc, sizeof b.b);
    if (!fresh_button(b.b)) {
        vp_log("native page: making a Button faulted, text buttons");
        return;
    }
    uint16_t ic;
    memcpy(&ic, b.b + icon, 2);
    if (ic != 0xffff || b.b[scale] != 2 || b.b[variant] != 0) {
        vp_log("native page: Button is not laid out as expected, text buttons");
        return;
    }
    g_btn_variant = variant;
    g_btn_scale = scale;
    g_btn_icon = icon;
    vp_log("native page: button styles on (variant +%#llx, scale +%#llx, icon +%#llx)", (long long)variant,
           (long long)scale, (long long)icon);
}
#endif
void add_button(DivBuf& parent, const char* id, const char* label, Capture action, BtnStyle st) {
    ButtonBuf btn;
    if (st.fallback && (st.icon < 0 || g_btn_icon <= 0)) label = st.fallback;   // no icons: a text button
    SStr l = sstr(label);
    fn<BtnNew>(F_BTN_NEW)(btn.b, id, strlen(id), &l);
    if (st.variant >= 0 && g_btn_variant > 0) btn.b[g_btn_variant] = (uint8_t)st.variant;
    if (st.scale >= 0 && g_btn_scale > 0) btn.b[g_btn_scale] = (uint8_t)st.scale;
    if (st.icon >= 0 && g_btn_icon > 0) { uint16_t ic = (uint16_t)st.icon; memcpy(btn.b + g_btn_icon, &ic, 2); }
    set_callback(btn.b, kButtonSlot, kClickVtable, action);
    DivBuf t;
    fn<DivChild>(F_CHILD_BTN)(t.b, parent.b, btn.b);
    memcpy(parent.b, t.b, kDiv);
}

// "showTimestamps" -> "Show Timestamps" (Vencord's wordsToTitle).
std::string title_of(const char* key) {
    std::string r;
    for (const char* c = key; *c; c++) {
        if (c == key) r += (char)toupper((unsigned char)*c);
        else if (isupper((unsigned char)*c) && !isupper((unsigned char)c[-1])) { r += ' '; r += *c; }
        else r += *c;
    }
    return r;
}

// The plugin's own name for a setting ("ID List"), else one made from its key.
std::string title_of(const PluginOption& o) { return o.title && *o.title ? o.title : title_of(o.key); }

std::string json_text(const nlohmann::json& v) {
    if (v.is_string()) return v.get<std::string>();
    if (v.is_null()) return "";
    return v.dump();
}

const char* pooled(const std::string& s) { return intern(s).c_str(); }

void add_select_value(DivBuf& parent, const std::string& label, const char* now);

// A dropdown is one control among many: the pages stay, and show its value instead (add_select).
void no_dropdowns(const char* missing) {
    if (g_dropdowns) vp_log("native page: %s not usable on this build, dropdowns show their value only", missing);
    g_dropdowns = false;
}

// Discord's dropdown. Option values are their indexes ("0", "1", ...); picked < 0: none.
void add_select(DivBuf& parent, const std::string& id, const std::string& label,
                const std::vector<const char*>& labels, int picked, Capture act) {
    if (!g_dropdowns) {
        add_select_value(parent, label, picked >= 0 && (size_t)picked < labels.size() ? labels[picked] : nullptr);
        return;
    }
    SelectBuf a, b;
    fn<SelNew>(F_SEL_NEW)(a.b, pooled(id), id.size());
    if (!label.empty()) {
        SStr l = sstr(pooled(label));
        fn<SelStr>(F_SEL_LABEL)(b.b, a.b, &l);
    } else {
        memcpy(b.b, a.b, kSelect);
    }
    size_t n = labels.size();
    uint8_t* buf = (uint8_t*)fn<Alloc>(F_ALLOC)(8, n * kSelOpt);
    for (size_t i = 0; i < n; i++) {
        const char* val = pooled(std::to_string(i));
        SStr cl = sstr(labels[i] ? labels[i] : "?");
        fn<SelOptNew>(F_SEL_OPT_NEW)(buf + i * kSelOpt, val, strlen(val), &cl);
    }
    RVec v{n, buf, n};
    fn<SelOptions>(F_SEL_OPTIONS)(a.b, b.b, &v);
    SStr pv{};
    if (picked >= 0 && (size_t)picked < n) pv = sstr(pooled(std::to_string(picked)));
    else pv.tag = 0xff;   // None
    fn<SelStr>(F_SEL_VALUE)(b.b, a.b, &pv);
    set_callback(b.b, kSelectSlot, kSelectVtable, act);
    AnyBuf any;
    fn<IntoAnyLoc>(F_SEL_INTO_ANY)(any.b, b.b, &kLoc);
    DivBuf t;
    fn<DivChild>(F_CHILD_ANY)(t.b, parent.b, any.b);
    memcpy(parent.b, t.b, kDiv);
}

// ------------------------------------------------------------------ page look
// Vencord's settings layout: section headings, outlined cards, the plugins as a two-column grid of
// cards (name, icon button and switch in the header, description below). Spacing is explicit:
// 8px from a heading to its content, 16px between groups, 20px around the lines between sections.
// Colours come from the active theme, read once per build, so the pages follow light/dark and
// Cinder themes; the fallbacks are Phoenix's dark theme.
struct Look { uint32_t text, muted, card, line, warn_bg, warn_line, warn_text; };
Look g_look{0xf3f3f4ff, 0xabacb2ff, 0x97979f14, 0x97979f33, 0xf8a30014, 0xfcb529ff, 0xfcb529ff};
void read_look(void* app) {
    g_look.text = themes_token(app, "text-default", 0xf3f3f4ff);
    g_look.muted = themes_token(app, "text-muted", 0xabacb2ff);
    g_look.card = themes_token(app, "card-muted-bg", 0x97979f14);
    g_look.line = themes_token(app, "border-normal", 0x97979f33);
    g_look.warn_bg = themes_token(app, "background-feedback-mod-warning", 0xf8a30014);
    g_look.warn_line = themes_token(app, "border-feedback-warning", 0xfcb529ff);
    g_look.warn_text = themes_token(app, "text-feedback-warning", 0xfcb529ff);   // the border's colour is too dark to read
}

// macOS writes only the StyleRefinement fields checked on its build (docs/mac-ui-abi.md: text
// colour, font size, padding) until native_tree_style_ok() says the rest are; text_style_of is for
// those three, style_of for everything else (nullptr there, so the write is skipped).
uint8_t* text_style_of(DivBuf& d) {
    uint8_t* inter = *(uint8_t**)(d.b + 8);
    return inter ? *(uint8_t**)(inter + kStyleBox) : nullptr;
}
uint8_t* style_of(DivBuf& d) {
#ifdef __APPLE__
    if (!native_tree_style_ok()) return nullptr;
#endif
    return text_style_of(d);
}
void st_text(DivBuf& d, float size, float weight, uint32_t color) {
    uint8_t* S = text_style_of(d);
    if (!S) return;
    if (size > 0) put_px(S + kFontSize, size);
    if (weight > 0 && style_of(d)) put_len(S + kFontWeight, 1, weight);
    uint32_t one = 1;
    memcpy(S + kTextColor, &one, 4);
    put_hsla(S + kTextColor + 4, color);
}
// Background (0: none), corner radius, padding top/bottom and left/right (< 0: unset).
void st_box(DivBuf& d, uint32_t bg, float radius, float py, float px) {
    uint8_t* S = text_style_of(d);
    if (!S) return;
    if (style_of(d)) {
        if (bg) { memset(S + kBackground, 0, 0x48); put_hsla(S + kBackground + 8, bg); }
        if (radius > 0) for (int i = 0; i < 4; i++) put_px(S + kRadius + i * 8, radius);
    }
    if (py >= 0) { put_px(S + kPadding, py); put_px(S + kPadding + 16, py); }
    if (px >= 0) { put_px(S + kPadding + 8, px); put_px(S + kPadding + 24, px); }
}
// Width: px, or a fraction of the parent (frac = true).
void st_width(DivBuf& d, float v, bool frac) { if (uint8_t* S = style_of(d)) put_len(S + kWidth, frac ? 2 : 0, frac ? v : v * ui_scale()); }
void st_justify_between(DivBuf& d) { if (uint8_t* S = style_of(d)) S[kJustify] = 6; }
// StyleRefinement on 2.0.101321 (docs/native-settings-plan.md): flex_grow Option<f32> at 0xf0,
// flex_shrink at 0xf8, border_widths Edges<Option<AbsoluteLength>> at 0x110, min_size at 0x1f8,
// flex_basis at 0x238, border_color Option<Hsla> at 0x250.
constexpr size_t kFlexGrow = 0xf0, kFlexShrink = 0xf8, kBorderWidths = 0x110, kMinSize = 0x1f8, kFlexBasis = 0x238,
                 kBorderColor = 0x250;
void st_border(DivBuf& d, uint32_t color) {
    uint8_t* S = style_of(d);
    if (!S) return;
    for (int i = 0; i < 4; i++) put_len(S + kBorderWidths + i * 8, 0, 1.0f);
    uint32_t one = 1;
    memcpy(S + kBorderColor, &one, 4);
    put_hsla(S + kBorderColor + 4, color);
}
// Take an equal share of the row (flex: 1 1 0, min-width 0 so long text wraps instead of widening it).
void st_grow(DivBuf& d) {
    uint8_t* S = style_of(d);
    if (!S) return;
    put_len(S + kFlexGrow, 1, 1.0f);
    put_len(S + kFlexBasis, 0, 0.0f);
    put_len(S + kMinSize, 0, 0.0f);
}
void st_no_shrink(DivBuf& d) { if (uint8_t* S = style_of(d)) put_len(S + kFlexShrink, 1, 0.0f); }
// Text on one line, the rest clipped (Vencord's plugin cards keep the name on one line instead of
// breaking it mid-word; no ellipsis here). The text style's white_space (Option<WhiteSpace>:
// Normal 0, Nowrap 1) at 0xcd (docs/native-settings-plan.md); macOS checks it in the map
// (style_text_white_space).
constexpr size_t kWhiteSpace = 0xcd;
bool st_nowrap(uint8_t* S) {
#ifdef __APPLE__
    static const bool ok = cinder_field("style_text_white_space", -1) == (int64_t)kWhiteSpace;
    if (!ok) return false;
#endif
    if (S) S[kWhiteSpace] = 1;
    return S != nullptr;
}
void st_one_line(DivBuf& d) {
    uint8_t* S = style_of(d);
    if (!st_nowrap(S)) return;
    S[kOverflowX] = 2;   // Overflow::Hidden
    S[kOverflowY] = 2;
}
void st_stretch(DivBuf& d) { if (uint8_t* S = style_of(d)) S[kAlignItems] = 6; }
// Scroll vertically (Overflow::Scroll needs an element id, which keeps the offset between frames);
// sid: a stable id of at most 23 bytes (an inline SmolStr, nothing to free). Clips when ids are unknown.
void st_scroll(DivBuf& d, const char* sid) {
    uint8_t* S = style_of(d);
    uint8_t* inter = S ? *(uint8_t**)(d.b + 8) : nullptr;
    if (!inter || !S) return;
    size_t n = strlen(sid);
    if (kElementId && n < 0x18 && inter[kElementId] == 0xff) {
        memset(inter + kElementId, 0, 0x20);
        inter[kElementId] = 2;
        inter[kElementId + 8] = (uint8_t)n;
        memcpy(inter + kElementId + 9, sid, n);
        S[kOverflowY] = 3;
    } else {
        // Without an id gpui doesn't scroll it: only clipped, and the wheel does nothing (scroll_id makes ids that fit)
        static std::atomic<bool> told{false};
        if (n >= 0x18 && !told.exchange(true)) vp_log("ui: a scrolling box's id is %zu bytes, too long to scroll it", n);
        S[kOverflowX] = 2;
        S[kOverflowY] = 2;
    }
}

// A scroll handle of Cinder's own for a scrolling box (one per id, kept for the session: Cinder
// holds a strong count, so Phoenix never frees it), from which the box's scrollbar is drawn.
struct ScrollState {
    uint8_t* h = nullptr;
    float built[3] = {0, 0, 0};   // offset, height, max offset of the last build
    bool live = false;            // in the last build of an open modal
    uint64_t seen = 0;            // plugin windows: the build of its window it was last in
};
std::unordered_map<std::string, ScrollState> g_scrolls;

// gpui's ScrollHandle::new() (symbol scroll_handle_new): the state comes from Phoenix itself, so it
// is laid out and initialised as this build expects; Cinder keeps its strong count.
using ScrollNew = uint8_t* (*)();
ScrollNew g_scroll_new = nullptr;

uint8_t* scroll_handle(ScrollState& s) {
    if (!s.h && kScrollHandle && g_scroll_new && g_ready) s.h = g_scroll_new();
    return s.h;
}

// offset (how far scrolled, >= 0), visible height, max offset; false while the box is unborrowable.
bool scroll_read(const uint8_t* h, float v[3]) {
    if (!h || *(const int64_t*)(h + 0x10) != 0) return false;
    const uint8_t* off = *(const uint8_t* const*)(h + 0x40);
    if (!off || *(const int64_t*)(off + 0x10) < 0) return false;
    float y, bh, my;
    memcpy(&y, off + 0x1c, 4);
    memcpy(&bh, h + 0x5c, 4);
    memcpy(&my, h + 0x64, 4);
    v[0] = (std::min)((std::max)(-y, 0.0f), (std::max)(my, 0.0f));
    v[1] = bh;
    v[2] = my;
    return true;
}

// Only change the offset while gpui has neither it nor its handle borrowed.
uint8_t* writable_scroll_offset(uint8_t* h) {
    if (!h || *(int64_t*)(h + 0x10) != 0) return nullptr;
    uint8_t* off = *(uint8_t**)(h + 0x40);
    return off && *(int64_t*)(off + 0x10) == 0 ? off : nullptr;
}

void scroll_to_top(uint8_t* h) {
    if (uint8_t* off = writable_scroll_offset(h)) memset(off + 0x18, 0, 8);
}

bool scroll_to_end(uint8_t* h) {
    uint8_t* off = writable_scroll_offset(h);
    if (!off) return false;
    // The last layout's maximum does not include the new question. At prepaint gpui
    // clamps this to the new end (zero if everything fits).
    const float y = -1'000'000.0f;
    memcpy(off + 0x1c, &y, sizeof y);
    return true;
}

// The box scrolls with the handle's offset; gpui fills in its bounds and max offset at prepaint.
void st_track(DivBuf& d, ScrollState& s) {
    uint8_t* inter = *(uint8_t**)(d.b + 8);
    uint8_t* h = scroll_handle(s);
    if (!inter || !h || *(uint8_t**)(inter + kScrollHandle)) return;
    ((uint64_t*)h)[0]++;
    *(uint8_t**)(inter + kScrollHandle) = h;
}
void st_scroll_tracked(DivBuf& d, const char* sid, ScrollState& s) {
    st_scroll(d, sid);
    st_track(d, s);
}

// A box (relative) holding the scrolling body and, when it overflows, a thin thumb on its right
// like Vencord's: drawn from the previous frame's bounds and max offset and the current offset.
void scroll_area(DivBuf& area, DivBuf& body, ScrollState& s, uint32_t thumb_color, float width = 8, float right = 3) {
    column(area, 0);
    if (uint8_t* S = style_of(area)) {
        S[kPosition] = 0;
        put_len(S + kFlexShrink, 1, 1.0f);
        put_len(S + kMinSize + 8, 0, 0.0f);
    }
    if (uint8_t* S = style_of(body)) { put_len(S + kFlexShrink, 1, 1.0f); put_len(S + kMinSize + 8, 0, 0.0f); }
    add_div(area, body);
    float v[3] = {0, 0, 0};
    s.live = true;
    if (!scroll_read(s.h, v)) return;
    memcpy(s.built, v, sizeof v);
    const ScrollThumb t = scroll_thumb(v[0], v[1], v[2]);
    if (!t.length) return;
    DivBuf thumb;
    fn<DivNew>(F_DIV)(thumb.b, &kLoc);
    st_box(thumb, thumb_color, width / 2, -1, -1);
    if (uint8_t* S = style_of(thumb)) {
        S[kPosition] = 1;
        put_len(S + kInset, 0, t.top);
        put_px(S + kInset + 8, right);
        put_px(S + kWidth, width);
        put_len(S + kHeight, 0, t.length);
    }
    add_div(area, thumb);
}

void gap_px(DivBuf& d, float px) {
    DivBuf t;
    fn<DivGap>(F_GAP)(t.b, d.b, px * ui_scale());
    memcpy(d.b, t.b, kDiv);
}
// A vertical stack with a fixed gap (px).
void stack(DivBuf& out, float gap) {
    column(out, 0);
    if (gap > 0) gap_px(out, gap);
}
// A horizontal row, items centred, fixed gap (px).
void hrow(DivBuf& out, float gap) {
    fn<DivNew>(F_DIV)(out.b, &kLoc);
    div_map(out, F_FLEX);
    div_map(out, F_ITEMS_CENTER);
    if (gap > 0) gap_px(out, gap);
}
// Empty vertical space.
void space(DivBuf& parent, float px) {
    DivBuf d;
    fn<DivNew>(F_DIV)(d.b, &kLoc);
    if (uint8_t* S = style_of(d)) put_px(S + kHeight, px);
    add_div(parent, d);
}

void add_label(DivBuf& parent, const char* s, float size, float weight, uint32_t color) {
    DivBuf span;   // its own box carries the text style; a column, so the text wraps
    column(span, 0);
    add_text(span, s);
    st_text(span, size, weight, color);
    add_div(parent, span);
}

// In a dropdown's place, on a build without them (add_select). now: the chosen label, or null.
void add_select_value(DivBuf& parent, const std::string& label, const char* now) {
    DivBuf d;
    stack(d, 2);
    if (!label.empty()) add_label(d, pooled(label), 15, 600, g_look.text);
    add_label(d, now ? now : "(nothing chosen)", 14, 0, g_look.text);
    add_label(d, "This dropdown is not available on this Discord version.", 13, 0, g_look.muted);
    add_div(parent, d);
}

// A section: heading, 8px, then the caller's content (returned stack, gap 8, added by section_end).
void section(DivBuf& sec, const char* name) {
    stack(sec, 8);
    add_label(sec, name, 16, 600, g_look.text);
}

// A thin full-width line (Vencord's Divider).
void rule(DivBuf& parent) {
    DivBuf d;
    fn<DivNew>(F_DIV)(d.b, &kLoc);
    if (uint8_t* S = style_of(d)) put_len(S + kHeight, 0, 1.0f);
    st_box(d, g_look.line, 0, -1, -1);
    add_div(parent, d);
}

// The line between sections, with 20px above and below.
void divider(DivBuf& root) {
    space(root, 20);
    rule(root);
    space(root, 20);
}

// An outlined card; pad: inner padding, gap between its children.
void card(DivBuf& c, float pad = 16, float gap = 4) {
    stack(c, gap);
    st_box(c, g_look.card, 8, pad, pad);
    st_border(c, g_look.line);
}

// A card with a title and lines of text (Vencord's "Plugin Management", "Warning").
void info_card(DivBuf& parent, const char* title, std::initializer_list<const char*> lines, bool warning = false) {
    DivBuf c;
    card(c, 16, 4);
    if (warning) { st_box(c, g_look.warn_bg, 0, -1, -1); st_border(c, g_look.warn_line); }
    add_label(c, title, 15, 600, g_look.text);
    for (const char* l : lines) add_label(c, l, 13, 0, g_look.text);
    add_div(parent, c);
}

// A row of equal cells (cards of a two-column grid), 12px apart, all as tall as the tallest.
void grid_row(DivBuf& r) {
    hrow(r, 12);
    st_stretch(r);
}
void grid_filler(DivBuf& r) {
    DivBuf e;
    column(e, 0);
    st_grow(e);
    add_div(r, e);
}

// Bold title over a description: a label above its control (plugin options).
void text_block(DivBuf& parent, const char* title, const char* desc) {
    DivBuf b;
    stack(b, 2);
    // The sizes of Phoenix's own switch rows, which stand between these.
    if (title && *title) add_label(b, title, 16, 600, g_look.text);
    if (desc && *desc) add_label(b, desc, 14, 0, g_look.muted);
    add_div(parent, b);
}

// The switch alone, without Phoenix's label and description.
// An icon that acts as a button, laid out at the icon's size like Vencord's bare cog. Linux has
// no press listener for plain divs yet, so the click is Phoenix's ghost button, centred in a
// small box that clips it: its padding takes no room and its hover stays a chip around the icon.
void icon_action(DivBuf& parent, const char* id, const char* icon, const char* fallback, Capture act) {
    BtnStyle st{BV_GHOST, BS_SMALL, phoenix_icon(icon), fallback};
    if (g_btn_icon <= 0) { add_button(parent, id, "", act, st); return; }
    DivBuf box;
    hrow(box, 0);
    st_no_shrink(box);
    st_width(box, 26, false);
    if (uint8_t* S = style_of(box)) {
        put_px(S + kHeight, 26.0f);
        S[kJustify] = 4;
        S[kOverflowX] = 2;
        S[kOverflowY] = 2;
        for (int k = 0; k < 4; k++) put_px(S + kRadius + k * 8, 6.0f);
    }
    add_button(box, id, "", act, st);
    add_div(parent, box);
}

void add_switch_only(DivBuf& parent, const char* id, bool checked, Capture action) {
    SwitchBuf a, b;
    fn<SwNew>(F_SW_NEW)(a.b, id, strlen(id), checked ? 1 : 0);
    SStr l = sstr(" ");   // a (blank) label makes Phoenix lay the switch out as a row, toggle at the end
    fn<SwStr>(F_SW_LABEL)(b.b, a.b, &l);
    set_callback(b.b, kSwitchSlot, kSwitchVtable, action);
    DivBuf row, box;
    fn<SwRow>(F_SW_ROW)(row.b, b.b);
    // Phoenix's switch keeps room for its label even when there is none. The row is made wider
    // than needed (the toggle sits at its right end) and shown through a toggle-sized box that
    // clips the rest; clipped parts take no clicks either.
    if (uint8_t* S = style_of(row)) put_px(S + kWidth, 120.0f);
    column(box, 0);
    st_no_shrink(box);
    st_width(box, 46, false);
    if (uint8_t* S = style_of(box)) { S[kAlignItems] = 3; S[kOverflowX] = 2; S[kOverflowY] = 2; }   // flex-end, hidden
    add_div(box, row);
    add_div(parent, box);
}

void select_box(DivBuf& parent, float w, bool frac, const std::string& id, const std::vector<const char*>& labels,
                int picked, Capture act) {
    DivBuf box;
    column(box, 0);
    add_select(box, id, std::string(), labels, picked, act);
    if (w > 0) st_width(box, w, frac);
    add_div(parent, box);
}

void add_select(DivBuf& parent, const PluginDef& p, size_t pi, const PluginOption& o, size_t oi) {
    std::vector<const char*> labels;
    nlohmann::json cur = option_value(p, o);
    int picked = -1;
    for (size_t i = 0; i < o.choices.size(); i++) {
        labels.push_back(o.choices[i].label);
        if (picked < 0 && o.choices[i].value == cur) picked = (int)i;
    }
    DivBuf b;
    stack(b, 8);
    text_block(b, pooled(title_of(o)), o.description);
    select_box(b, 0, false, std::string("cinder-op-") + p.name + "-" + o.key, labels, picked, {action(K_SELECT, pi, oi), p.revision});
    add_div(parent, b);
}

bool add_string_field(DivBuf& root, const PluginDef& p, const PluginOption& o, bool numeric = false);

void* g_app = nullptr;      // App*, from the current render
void* g_window = nullptr;   // Window*, from the current render

// A SLIDER's track: segments that each set their value when clicked, or when the mouse comes over them with the button
// still down (ui/slider_track.h). UI thread. g_tracks: the definition each drawn track was made from, by plugin and
// option; g_drag: the track a press began on.
std::unordered_map<uint64_t, uint64_t> g_tracks;
uint64_t g_drag = 0;
bool mouse_down() {
#ifdef _WIN32
    return (GetAsyncKeyState(GetSystemMetrics(SM_SWAPBUTTON) ? VK_RBUTTON : VK_LBUTTON) & 0x8000) != 0;
#else
    return false;   // clicks only
#endif
}

// False where boxes take no clicks: the - and + buttons are all there is then.
bool add_track(DivBuf& row, const PluginDef& p, size_t pi, const PluginOption& o, size_t oi) {
    if (!takes_presses()) return false;
    const std::vector<double> stops = slider_track::stops(o.markers, o.minimum && o.maximum);
    if (stops.size() < 2 || !slider_track::id(pi, oi, stops.size() - 1)) return false;
    const nlohmann::json v = option_value(p, o);
    const int handle = slider_track::handle_at(o.markers, stops.size(), v.is_number() ? v.get<double>() : o.markers.front());
    const uint32_t filled = themes_token(g_app, "background-brand", 0x5865f2ff);
    g_tracks[slider_track::id(pi, oi, 0)] = p.revision;
    DivBuf track;
    hrow(track, 0);
    st_grow(track);
    for (int i = 0; i < (int)stops.size(); i++) {
        DivBuf hit, bar;   // hit: as high as the handle, so the thin line is easy to click
        hrow(hit, 0);
        st_grow(hit);
        fn<DivNew>(F_DIV)(bar.b, &kLoc);
        st_width(bar, 1.0f, true);
        if (uint8_t* S = style_of(bar)) put_px(S + kHeight, i == handle ? 20.0f : 6.0f);
        st_box(bar, i == handle ? 0xffffffff : i < handle ? filled : 0x97979f55, i == handle ? 3.0f : 0, -1, -1);
        add_div(hit, bar);
        if (uint8_t* S = style_of(hit)) { put_px(S + kHeight, 24); S[kCursor] = 5; }   // pointer
        const uint64_t id = kPressTag | slider_track::id(pi, oi, (size_t)i);
        ui_inject_add_press(hit.b, id);
        ui_inject_add_hover(hit.b, id);
        add_div(track, hit);
    }
    add_div(row, track);
    return true;
}

void set_from_track(uint64_t link) {
    const size_t pi = slider_track::plugin_of(link), oi = slider_track::opt_of(link), at = slider_track::segment_of(link);
    const auto drawn = g_tracks.find(slider_track::id(pi, oi, 0));
    const auto p = plugin_at(pi);
    if (drawn == g_tracks.end() || !p) return;
    const PluginOption* o = option_at(p.get(), {action(K_INC, pi, oi), drawn->second}, OptionType::Number);
    if (!o || o->markers.empty()) return;
    const std::vector<double> stops = slider_track::stops(o->markers, o->minimum && o->maximum);
    if (at >= stops.size()) return;
    const nlohmann::json v = option_value(*p, *o);
    if (v.is_number() && v.get<double>() == stops[at]) return;
    cinder_setting_set_number(p->name, o->key, stops[at]);
    option_changed(p.get(), o);
#ifdef _WIN32
    modal_refresh_change_soon();   // (no App here: the open window's view is cached)
#endif
    native_page_request_page_redraw();
}

// One option, as in Vencord's plugin modal: switches as a row, everything else a label over its control.
void add_option(DivBuf& root, const PluginDef& p, size_t pi, const PluginOption& o, size_t oi, bool disabled) {
    std::string title = title_of(o);
    std::string id = std::string("cinder-op-") + p.name + "-" + o.key;
    if (disabled) {
        // Vencord greys the control out; here the value is shown as muted text, with no control. One that isn't on
        // Cinder says that instead, and what is saved for it: that counts again on the day it works.
        nlohmann::json v = option_value(p, o);
        std::string shown = v.is_boolean() ? (v.get<bool>() ? "On" : "Off") : json_text(v);
        for (const SelectChoice& c : o.choices) if (c.value == v) shown = c.label;
        DivBuf b;
        stack(b, 8);
        text_block(b, pooled(title), o.description);
        if (shown.empty()) shown = "(empty)";
        if (o.unavailable) shown = cinder_setting(p.name, o.key).is_null() ? "Unavailable" : "Unavailable (saved: " + shown + ")";
        else shown += " (disabled)";
        add_label(b, pooled(shown), 14, 0, g_look.muted);
        add_div(root, b);
        return;
    }
    switch (o.type) {
        case OptionType::Boolean: {
            nlohmann::json v = option_value(p, o);
            add_switch(root, pooled(id), v.is_boolean() && v.get<bool>(), pooled(title), o.description, {action(K_BOOL, pi, oi), p.revision});
            return;
        }
        case OptionType::Select:
            if (!o.choices.empty()) { add_select(root, p, pi, o, oi); return; }
            break;
        default: break;
    }
    DivBuf b;
    stack(b, 8);
    text_block(b, pooled(title), o.description);
    bool numeric = o.type == OptionType::Number;
    if (numeric && !o.markers.empty()) {
        DivBuf c;
        hrow(c, 8);
        add_button(c, pooled(id + "-dec"), "-", {action(K_DEC, pi, oi), p.revision});
        const bool track = add_track(c, p, pi, o, oi);
        if (track) add_button(c, pooled(id + "-inc"), "+", {action(K_INC, pi, oi), p.revision});
        DivBuf now;   // always as wide, so + stays where it is while the value changes
        hrow(now, 0);
        st_width(now, 48, false);
        st_no_shrink(now);
        if (uint8_t* S = style_of(now)) S[kJustify] = 4;   // center
        add_label(now, pooled(json_text(option_value(p, o))), 14, 600, g_look.text);
        add_div(c, now);
        if (!track) add_button(c, pooled(id + "-inc"), "+", {action(K_INC, pi, oi), p.revision});
        add_div(b, c);
        // A slider with bounds also accepts values between markers. Reuse the number editor's validation.
        if (o.minimum && o.maximum) add_string_field(b, p, o, true);
    } else if ((o.type == OptionType::String || o.type == OptionType::Select || numeric) && add_string_field(b, p, o, numeric)) {
        // the text field (a plain NUMBER is a text field too, as in Vencord)
    } else {
        std::string v = json_text(option_value(p, o));
        add_label(b, pooled(v.empty() ? "(empty)" : v), 14, 0, g_look.muted);
    }
    add_div(root, b);
}

// Plugin search: Phoenix's text field. Its state (an Entity<FieldState>, a 0x20-byte handle) is
// created once and kept for the session; the text is read back every frame.
alignas(16) uint8_t g_search[0x20];
bool g_search_made = false;

// Copies a SharedString's text out (inline, static or Arc<str>).
std::string sstr_text(const SStr& s) {
    if (s.tag < 0x18) return std::string((const char*)&s + 1, s.tag);
    if (s.tag == 0x18) return std::string(s.ptr, s.len);
    if (s.tag == 0x19 && s.ptr) return std::string(s.ptr + 0x10, s.len);   // ArcInner {strong, weak, data}
    return std::string();
}

std::string search_text() {
    if (!g_text_fields || !g_search_made || !g_app) return std::string();
    uint32_t id_lo, id_hi;
    memcpy(&id_lo, g_search, 4);
    memcpy(&id_hi, g_search + 4, 4);
    void* field = fn<EntityGet>(F_ENTITY_GET)((uint8_t*)g_app + 0x28, id_lo, id_hi);
    if (!field) return std::string();
    SStr t{};
    fn<FieldText>(F_FIELD_TEXT)(&t, field, g_app);
    std::string r = sstr_text(t);
    cinder_smolstr_drop(&t);   // the field makes a new one for every caller
    return r;
}

// String options: one Phoenix text field each, made the first time the option is shown and kept
// for the session (like the search field). The field starts with the stored value, set through
// Discord's own FieldState::set_value closure; after that every frame compares the field's text
// with the last value synced: a change there is typing and is saved, while a stored value that
// changed elsewhere (an import, a plugin) is pushed into the field.
// synced: the field's text when last looked at; stored: the setting's text then. Typing changes
// the first, an outside change the second, so a number half typed ("2.") is never overwritten.
struct alignas(16) StringField {
    uint8_t entity[0x20];
    std::string synced, stored;
    uint64_t revision = 0;
    bool refresh = false, invalid = false;
};
std::unordered_map<std::string, StringField*> g_string_fields;   // "plugin\0key" -> field (leaked)
const void* g_set_value_vtable = nullptr;

struct RustString { size_t cap; const char* ptr; size_t len; };
const char kFieldStateType[] = "mana_gpui::field_state::FieldState";

bool entity_field_set(void* app, const uint8_t* entity, const std::string& text) {
    if (!g_set_value_vtable) return false;
    // cap 0: Phoenix copies the bytes, never frees ours. 2.0.102180's closure reads 8 bytes behind the String
    // too (and does not use them): they are ours and zero. The patcher drops ui_update_entity if one reads more.
    struct { RustString s; uint64_t behind; } v{{0, text.data(), text.size()}, 0};
    uint8_t done = 0;
    struct { RustString* value; const void* field; uint8_t* done; } env{&v.s, entity, &done};
    fn<UpdateEntity>(F_UPDATE_ENTITY)(app, entity, kFieldStateType, sizeof kFieldStateType - 1, &env, g_set_value_vtable);
    return done == 1;
}
bool field_set(StringField& f, const std::string& text) { return entity_field_set(g_app, f.entity, text); }

// The text of a FieldState entity; false when the entity is gone.
bool entity_field_text(void* app, const uint8_t* entity, std::string& out) {
    uint32_t id_lo, id_hi;
    memcpy(&id_lo, entity, 4);
    memcpy(&id_hi, entity + 4, 4);
    void* field = fn<EntityGet>(F_ENTITY_GET)((uint8_t*)app + 0x28, id_lo, id_hi);
    if (!field) return false;
    SStr t{};
    fn<FieldText>(F_FIELD_TEXT)(&t, field, app);
    out = sstr_text(t);
    cinder_smolstr_drop(&t);   // the field makes a new one for every caller
    return true;
}
std::string field_text(const StringField& f) {
    std::string r;
    return entity_field_text(g_app, f.entity, r) ? r : f.synced;
}

#ifdef _WIN32
// Leyline's TextArea, the box of several lines: TextInput draws one line and doesn't take Enter, whatever its
// FieldState allows. All four or none. The finders refuse a TextArea whose size and places they don't know (the patcher, _win_text_area).
struct TextArea {
    static constexpr size_t kSize = 0x1c0;   // the largest: 0x1b0 until 2.0.102170
    // two Option<u8>, the least and the most: set or not, and the number. A map without the field is of an older build.
    size_t rows = (size_t)cinder_field_opt("ui_text_area_rows", 0x198);
    FieldNew state = (FieldNew)cinder_symbol_opt("ui_field_state_new_multi");
    InputNew make = (InputNew)cinder_symbol_opt("ui_text_area_new");
    InputStr placeholder = (InputStr)cinder_symbol_opt("ui_text_area_placeholder");
    DivChild child = (DivChild)cinder_symbol_opt("ui_child_text_area");
    explicit operator bool() const { return state && make && placeholder && child && rows >= 0x100 && rows + 4 <= kSize; }
};
static_assert(sizeof(InputBuf) >= TextArea::kSize, "InputBuf holds a TextArea too");
const TextArea& text_area() {
    static const TextArea t;
    return t;
}
// out: `box` with the field in it. From min_rows to 15 lines, as in Discord's own dialogs; then it scrolls.
void add_text_area(DivBuf& out, DivBuf& box, InputBuf& a, InputBuf& b, const void* entity, SStr& ph, uint8_t min_rows) {
    text_area().make(a.b, entity);
    text_area().placeholder(b.b, a.b, &ph);
    const uint8_t rows[] = {1, min_rows, 1, 15};
    memcpy(b.b + text_area().rows, rows, sizeof rows);
    text_area().child(out.b, box.b, b.b);
}
#endif

// Adds the option's text field; false when this build has no way to set a field's text.
bool add_string_field(DivBuf& root, const PluginDef& p, const PluginOption& o, bool numeric) {
    if (!g_text_fields || !g_set_value_vtable || !g_app || !g_window) return false;
    auto stored_text = [&] {
        nlohmann::json v = option_value(p, o);
        return v.is_string() ? v.get<std::string>() : v.is_null() ? std::string() : v.dump();
    };
    std::string stored = stored_text();
    std::string key = std::string(p.name) + '\0' + o.key;
    StringField*& f = g_string_fields[key];
    const bool created = !f;
    if (created) {
        f = new StringField{};
        FieldNew make = fn<FieldNew>(F_FIELD_NEW);
#ifdef _WIN32
        if (o.multiline) {
            if (text_area()) make = text_area().state;
            else vp_log("native page: no field of several lines on this build, %s.%s has one", p.name, o.key);
        }
#endif
        make(f->entity, g_app, g_window);
        WATCH_FIELD(f->entity);
    }
    const std::string cur = created ? std::string() : field_text(*f);
    if (created || f->refresh || f->revision != p.revision || (stored != f->stored && (numeric || cur == f->synced))) {
        // Do not write a draft back when the page reopens or another editor changed the setting.
        if (cur != stored && !field_set(*f, stored)) {
            f->refresh = true;
            vp_log("native page: could not fill %s.%s", p.name, o.key);
            return false;
        }
        f->synced = f->stored = stored;
        f->revision = p.revision;
        f->refresh = f->invalid = false;
    } else if (cur != f->synced) {
        double d = 0;
        f->invalid = numeric && !read_option_number(cur, o.minimum, o.maximum, d);
        if (!f->invalid) {
            if (numeric) cinder_setting_set_number(p.name, o.key, d);
            else cinder_setting_set_string(p.name, o.key, cur);
            option_changed(&p, &o);
            f->stored = stored_text();
        }
        f->synced = cur;
    }
    InputBuf a, b;
    SStr ph = sstr(!o.markers.empty() ? "Exact value" : o.placeholder ? o.placeholder : numeric ? "Enter a number" : "Enter a value");
    DivBuf t;
#ifdef _WIN32
    if (o.multiline && text_area()) {
        add_text_area(t, root, a, b, f->entity, ph, 3);
    } else
#endif
    {
        fn<InputNew>(F_INPUT_NEW)(a.b, f->entity);
        fn<InputStr>(F_INPUT_PLACEHOLDER)(b.b, a.b, &ph);
        fn<DivChild>(F_CHILD_INPUT)(t.b, root.b, b.b);
    }
    memcpy(root.b, t.b, kDiv);
    if (numeric && f->invalid) {
        add_label(root, pooled(option_number_hint(o.minimum, o.maximum) + ". Current value " + f->stored + "."), 14, 0, g_look.text);
    }
    return true;
}

// Test drivers (platform/mac/debug_mac.mm): search text to put in the field at the next build.
std::mutex g_debug_mu;
std::string g_debug_search;
bool g_debug_search_set = false;

void add_search(DivBuf& root) {
    if (!g_text_fields) return;
    if (!g_search_made) {
        fn<FieldNew>(F_FIELD_NEW)(g_search, g_app, g_window);
        WATCH_FIELD(g_search);
        g_search_made = true;
        vp_log("native page: search field created");
    }
    {
        std::lock_guard<std::mutex> lk(g_debug_mu);
        if (g_debug_search_set) {
            g_debug_search_set = false;
            vp_log("native page: debug: search of %zu bytes %s", g_debug_search.size(),
                   entity_field_set(g_app, g_search, g_debug_search) ? "set" : "NOT set");
        }
    }
    InputBuf a, b;
    fn<InputNew>(F_INPUT_NEW)(a.b, g_search);
    SStr ph = sstr("Search for a plugin...");
    fn<InputStr>(F_INPUT_PLACEHOLDER)(b.b, a.b, &ph);
    DivBuf t;
    fn<DivChild>(F_CHILD_INPUT)(t.b, root.b, b.b);
    memcpy(root.b, t.b, kDiv);
}

bool contains_ci(const char* hay, const std::string& needle) {
    if (needle.empty()) return true;
    if (!hay) return false;
    std::string h(hay);
    auto lower = [](std::string x) { for (auto& c : x) c = (char)tolower((unsigned char)c); return x; };
    return lower(h).find(lower(needle)) != std::string::npos;
}



// Vencord's Quick Actions: a card holding a grid of grey pills (icon and label), three to a row
// and each as wide as its column. The pills are Phoenix's secondary buttons, so their colours,
// hover and press are Phoenix's own (Vencord's pill is the secondary control colour too).
struct QuickAction { const char* id; const char* label; const char* icon; uint64_t act; };
void quick_actions(DivBuf& parent, const std::vector<QuickAction>& list, size_t most = 3) {
    size_t cols = (std::min)(list.size(), most);
    if (!cols) return;
    DivBuf c;
    card(c, 8, 8);
    for (size_t k = 0; k < list.size(); k += cols) {
        DivBuf r;
        hrow(r, 8);
        st_stretch(r);
        for (size_t j = 0; j < cols; j++) {
            if (k + j >= list.size()) { grid_filler(r); continue; }
            const QuickAction& q = list[k + j];
            DivBuf cell;   // the column; the button is stretched across it
            column(cell, 0);
            st_grow(cell);
            st_stretch(cell);
            add_button(cell, q.id, q.label, q.act, {BV_SECONDARY, -1, phoenix_icon(q.icon)});
            add_div(r, cell);
        }
        add_div(c, r);
    }
    add_div(parent, c);
}

std::string backup_status() {
#ifdef __APPLE__
    return mac_backup_status();   // platform/mac/backup_mac.mm
#else
    std::lock_guard<std::mutex> lk(g_backup_mu);
    return g_backup_status;
#endif
}

void add_slot(DivBuf& root, const std::string& slot);   // below

// Vencord's Backup & Restore tab, as a section: Cinder's settings category has no page left for it
// (it borrows Phoenix's three staff pages, two on macOS).
void build_backup(DivBuf& root, const std::string& warning) {
    DivBuf sec;
    section(sec, "Backup & Restore");
    const char* overwrite = "Importing a settings file will overwrite your current settings.";
    if (warning.empty()) info_card(sec, "Warning", {overwrite}, true);
    else info_card(sec, "Settings recovery", {pooled(warning), overwrite}, true);
    add_label(sec, "You can import and export your Cinder settings as a JSON file. This allows you to easily transfer your settings to another device, or recover your settings after reinstalling Cinder or Discord.",
              14, 0, g_look.text);
    add_label(sec, "A Vencord backup (Vencord's Backup & Restore > Export Settings) can be imported too. You see what a file would change first.",
              14, 0, g_look.muted);
    space(sec, 4);
    add_label(sec, "Settings Export contains:", 14, 600, g_look.text);
    {
        DivBuf l;
        stack(l, 2);
        add_label(l, "\xE2\x80\x94 Plugin Settings", 14, 0, g_look.text);
        if (themes_ready()) add_label(l, "\xE2\x80\x94 Enabled Themes", 14, 0, g_look.text);
        add_label(l, "\xE2\x80\x94 Notification Style", 14, 0, g_look.text);
        add_div(sec, l);
    }
    add_label(sec, "The file also has the keys that you saved for Translate and Last.fm in it, so don't share it.", 14, 0, g_look.text);
    space(sec, 4);
    DivBuf b;
    hrow(b, 8);
    add_button(b, "cinder-backup-import", "Import Settings", action(K_BACKUP, 0, 0), {BV_PRIMARY, BS_SMALL});
    add_button(b, "cinder-backup-export", "Export Settings", action(K_BACKUP, 0, 1), {BV_PRIMARY, BS_SMALL});
    add_div(sec, b);
    std::string st = backup_status();
    if (!st.empty()) add_label(sec, pooled(st), 14, 0, g_look.muted);
#ifdef __APPLE__
    // Nothing is imported unseen.
    if (!native_tree_style_ok() && ui_inject_slot("import:vencord"))
        add_label(sec, "This build can't show what the file would change, so nothing was imported.", 14, 0, g_look.muted);
#endif
    add_slot(sec, "import:vencord");
    add_div(root, sec);
}


std::atomic<bool> g_staff_visible{false};

// The second switch of Development mode, and what it needs.
void add_native_code(DivBuf& sec) {
    space(sec, 8);
    rule(sec);
    space(sec, 8);
    if (user_native::kUnavailable) return add_label(sec, user_native::kUnavailable, 14, 0, g_look.muted);
    const native_plugins::Checks c = native_plugins::checks();
    add_switch(sec, "cinder-native-code", native_plugins::wanted(), "Native code (C++)",
               "Plugins in your plugins folder can have C++ code. Cinder builds it on your computer and asks before it does. Such code can do anything on your PC, not only in Discord, and Cinder can't stop it.",
               action(K_NATIVE_CODE));
    if (c.running) add_label(sec, "Looking for a compiler...", 14, 0, g_look.muted);
    for (const auto& k : c.list) add_label(sec, pooled(k.name + ": " + k.text), 14, k.found ? 0 : 600, k.found ? g_look.muted : g_look.text);
    if (!c.running && !c.ready) add_label(sec, "This can be turned on when everything is there.", 14, 0, g_look.muted);
    if (!c.running) {
        DivBuf row;
        hrow(row, 8);
        add_button(row, "cinder-native-check", "Check Again", action(K_CPP, 0, 1), {BV_SECONDARY, BS_SMALL});
        space(sec, 4);
        add_div(sec, row);
    }
}

// Vencord's "Settings" section: its core switches, as rows (title and description on the left,
// the switch on the right) with a thin line between them. Cinder's core settings: NoTrack's
// "Block Discord Analytics" (Vencord shows the same option here) and, for accounts that see
// Discord's staff pages, keeping Experiments.
void build_core_settings(DivBuf& root) {
    struct Row { const char* id; bool on; const char* title; const char* desc; Capture act; };
    std::vector<Row> rows;
    const auto& ps = cinder_plugins();
    for (size_t i = 0; i < ps.size(); i++) {
        if (strcmp(ps[i].name, "NoTrack") != 0) continue;
        for (size_t k = 0; k < ps[i].options.size(); k++) {
            const PluginOption& o = ps[i].options[k];
            if (strcmp(o.key, "disableAnalytics") != 0 || o.type != OptionType::Boolean) continue;
            nlohmann::json v = option_value(ps[i], o);
            rows.push_back({"cinder-core-analytics", v.is_boolean() && v.get<bool>(), "Block Discord Analytics", o.description,
                            {action(K_BOOL, i, k), ps[i].revision}});
        }
    }
    if (g_staff_visible)
        rows.push_back({"cinder-keep-staff", cinder_setting_bool("Cinder", "keepStaffPage", false), "Keep Discord's Experiments page",
                        "Your account can see Discord's staff pages, and Cinder borrows them for its tabs. When enabled, Experiments stays and Themes gets a tab on this page. Restart Discord to apply.",
                        action(K_KEEP_STAFF)});
    rows.push_back({"cinder-privacy-notes", cinder_setting_bool("Cinder", "privacyNotes", true), "Show privacy notes",
                    "Shows at each plugin what it sends to others and what it keeps about people and messages. Security notes always show.",
                    action(K_PRIVACY_NOTES)});
    rows.push_back({"cinder-dev-mode", cinder_dev_mode(), "Development mode",
                    "For people who make plugins. Turning this on sets up your editor. New Plugin creates a starter plugin. Errors show the lines around them. When you turn this off, live reload stops. Loaded C++ stays active until Discord closes. Only the C++ part stays off at the next start.",
                    action(K_DEV_MODE)});
    DivBuf sec;
    section(sec, "Settings");
    add_label(sec, "Plugins and their settings are on the Plugins tab.", 14, 0, g_look.muted);
    space(sec, 8);
    for (size_t r = 0; r < rows.size(); r++) {
        if (r) { space(sec, 8); rule(sec); space(sec, 8); }
        add_switch(sec, rows[r].id, rows[r].on, rows[r].title, rows[r].desc, rows[r].act);
    }

    add_div(root, sec);
}

// Vencord's Notifications section. Of Vencord's notification settings only the style does
// anything in Cinder (in-app notifications are Phoenix's toasts, which place and time themselves),
// so it is shown here instead of behind a "Notification Settings" modal.
void build_notifications(DivBuf& root) {
    DivBuf sec;
    section(sec, "Notifications");
    add_label(sec, "Settings for notifications sent by Cinder. This does NOT include Discord notifications (messages, etc).",
              14, 0, g_look.text);
    space(sec, 4);
    add_label(sec, "Notification Style", 15, 600, g_look.text);
    add_label(sec, "Some plugins may show you notifications. Desktop notifications are your system's own (like when you get a ping); Cinder notifications are Discord's in-app toasts.",
              14, 0, g_look.muted);
    select_box(sec, 1.0f, true, "cinder-notif-style", {kNotifLabels[0], kNotifLabels[1], kNotifLabels[2]}, notif_style(),
               action(K_NOTIF_STYLE));
    add_div(root, sec);
}

// The Cinder mark (installer/build.py draw_icon: an ember flame in three layers), as SVG paths in
// its 256-unit square; drawn with the inline icon painter, one tinted layer at a time.
const char* const kFlamePaths[3] = {
    // outer
    "M128 36 132 41 136 45 140 50 144 55 148 59 151 64 155 69 158 73 161 78 165 82 168 87 170 92 173 "
    "96 176 101 178 106 181 110 183 115 185 120 187 124 189 129 190 134 192 138 193 143 194 148 195 "
    "152 196 157 196 162 197 166 196 171 196 176 195 180 194 185 193 189 190 194 188 199 184 203 179 "
    "208 173 213 165 217 153 222 103 222 91 217 83 213 77 208 72 203 68 199 66 194 63 189 62 185 61 "
    "180 60 176 60 171 59 166 60 162 60 157 61 152 62 148 63 143 64 138 66 134 67 129 69 124 71 120 "
    "73 115 75 110 78 106 80 101 83 96 86 92 88 87 91 82 95 78 98 73 101 69 105 64 108 59 112 55 116 "
    "50 120 45 124 41Z",
    // middle
    "M128 100 130 103 133 106 135 109 137 111 139 114 141 117 143 120 145 123 147 126 149 128 150 131 "
    "152 134 153 137 155 140 156 143 158 146 159 148 160 151 161 154 162 157 163 160 164 163 165 166 "
    "165 168 166 171 166 174 167 177 167 180 167 183 166 186 166 188 165 191 164 194 163 197 162 200 "
    "160 203 157 205 154 208 149 211 142 214 114 214 107 211 102 208 99 205 96 203 94 200 93 197 92 "
    "194 91 191 90 188 90 186 89 183 89 180 89 177 90 174 90 171 91 168 91 166 92 163 93 160 94 157 "
    "95 154 96 151 97 148 98 146 100 143 101 140 103 137 104 134 106 131 107 128 109 126 111 123 113 "
    "120 115 117 117 114 119 111 121 109 123 106 126 103Z",
    // core
    "M128 150 129 151 130 153 131 154 132 156 133 157 134 159 135 160 136 162 137 163 137 164 138 166 "
    "139 167 140 169 140 170 141 172 141 173 142 175 143 176 143 178 144 179 144 180 144 182 145 183 "
    "145 185 145 186 145 188 146 189 146 191 146 192 145 194 145 195 145 196 145 198 144 199 143 201 "
    "142 202 141 204 140 205 138 207 134 208 122 208 118 207 116 205 115 204 114 202 113 201 112 199 "
    "111 198 111 196 111 195 111 194 110 192 110 191 110 189 111 188 111 186 111 185 111 183 112 182 "
    "112 180 112 179 113 178 113 176 114 175 115 173 115 172 116 170 116 169 117 167 118 166 119 164 "
    "119 163 120 162 121 160 122 159 123 157 124 156 125 154 126 153 127 151Z",
};

const uint32_t kFlameColours[3] = {0xf26b2aff, 0xffbe5aff, 0xffecb4ff};   // as the installer's icon

// The flame in a dark disc (Vencord's card image sits in a 100px circle). Each layer is an inline
// icon marker (core/inline_icons.h) in a label of its own; the three labels are laid over each
// other, centred in the disc, so their markers (and the icons painted there) line up. Without
// the full element style (macOS before its layout is checked) only the outer flame is drawn;
// without the icon painter there is no image at all.
void cinder_mark(DivBuf& parent) {
    std::string marks[3];
    for (int i = 0; i < 3; i++) {
        std::string svg = std::string("<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"30 30 196 196\"><path d=\"") +
                          kFlamePaths[i] + "\"/></svg>";
        marks[i] = inline_icon_marker("", svg, kFlameColours[i], 60);
        if (marks[i].empty()) return;
    }
#ifdef __APPLE__
    if (!native_tree_style_ok()) {   // a plain label with the outer flame
        add_label(parent, pooled(marks[0]), 48, 0, kFlameColours[0]);
        return;
    }
#endif
    DivBuf disc;
    hrow(disc, 0);
    st_no_shrink(disc);
    uint8_t* S = style_of(disc);
    if (!S) return;   // not reached: Div::new always gives a style
    st_width(disc, 96, false);
    put_px(S + kHeight, 96.0f);
    st_box(disc, 0x1e1f22ff, 48, -1, -1);
    S[kPosition] = 0;   // relative: the layers are placed against it
    for (int i = 0; i < 3; i++) {
        DivBuf layer;
        hrow(layer, 0);
        if (uint8_t* L = style_of(layer)) {
            L[kPosition] = 1;
            for (int e = 0; e < 4; e++) put_len(L + kInset + e * 8, 0, 0.0f);
            L[kJustify] = 4;      // centre
            L[kAlignItems] = 4;
        }
        add_label(layer, pooled(marks[i]), 48, 0, kFlameColours[i]);
        add_div(disc, layer);
    }
    add_div(parent, disc);
}

// Vencord's "Support the Project" card at the top of its tab (SpecialCard: a coloured card, title
// and text on the left, a round image on the right, a button), as a Cinder card: no donations,
// the button opens Cinder's repository.
std::string path_text(const std::filesystem::path& p) {
#ifdef _WIN32
    std::wstring w = p.wstring();
    int n = WideCharToMultiByte(CP_UTF8, 0, w.data(), (int)w.size(), nullptr, 0, nullptr, nullptr);
    std::string out(n > 0 ? n : 0, '\0');
    if (n > 0) WideCharToMultiByte(CP_UTF8, 0, w.data(), (int)w.size(), out.data(), n, nullptr, nullptr);
    return out;
#else
    return p.string();
#endif
}

enum : uint8_t { AR_LINK = 5, AR_BUTTON = 18 };   // accesskit's roles
void spoken_as(DivBuf& d, uint8_t role, const std::string& eid, const std::string& label);   // (below: for screen readers)

// A name that is clicked, inside a line of text: a link in the text's own size. Where text takes no press listener (Windows
// ARM64, and builds whose listeners weren't found) it is one of Phoenix's grey buttons, which bring their own background:
// the ghost ones have the theme's colour for text, which on a dark theme is pale on Cinder's orange card.
void text_link(DivBuf& row, uint64_t link, const char* text, float weight, uint32_t color, uint32_t hover, const std::string& id, uint64_t act) {
    if (!takes_presses()) {
        add_button(row, pooled(id), text, act, {BV_SECONDARY, BS_SMALL, -1});
        return;
    }
    DivBuf d;
    column(d, 0);
    add_text(d, text);
    st_text(d, 14, weight, g_link_hover.load() == (int64_t)link ? hover : color);
    ui_inject_add_press(d.b, kPressTag | link);
    ui_inject_add_hover(d.b, kPressTag | link);
    if (uint8_t* S = style_of(d)) S[kCursor] = 5;   // pointer
    spoken_as(d, AR_LINK, id, text);
    add_div(row, d);
}

// "Made with ♥ by Inimi, nathan, Ray and SoulThread": each name opens that person's card.
void credits_line(DivBuf& parent, uint32_t text) {
    DivBuf row;
    hrow(row, 0);
    add_label(row, "Made with \xe2\x99\xa5 by ", 14, 0, text);
    for (size_t i = 0; i < kCreditCount; i++) {
        if (i) add_label(row, i + 1 == kCreditCount ? " and " : ", ", 14, 0, text);
        text_link(row, i, kCredits[i].name, 700, card::kLink, card::kLinkHover,
                  "cinder-credit-" + std::to_string(i), action(K_MODAL, i, M_CREDIT));
    }
    add_div(parent, row);
}

// A Cinder modal (Vencord's ModalRoot): a title and close button, a line, the body (scrolling when
// `scroll`), and a footer row of equal buttons pinned below it.
struct FooterButton { const char* id; const char* label; int variant; const char* icon; uint64_t act; };
void cinder_modal(DivBuf& root, const std::string& key, const char* title, uint64_t close, float width, bool tall,
                  const std::function<void(DivBuf&)>& body, const std::vector<FooterButton>& footer, bool scroll = true) {
    column(root, 0);
    st_box(root, themes_token(g_app, "background-surface-high", 0x393a41ff), 12, -1, -1);
    st_border(root, g_look.line);
    st_width(root, width, false);
    if (uint8_t* S = style_of(root)) {
        float vh = viewport_height(g_window);
        float h = vh > 0 ? (std::max)(240.0f, vh - 96.0f) : 640.0f;
        if (tall) put_len(S + kHeight, 0, (std::min)(h, 760.0f * ui_scale()));
        else put_len(S + kMaxHeight, 0, h);
        S[kOverflowX] = 2;
        S[kOverflowY] = 2;
    }
    DivBuf head, name, line, b, area;
    hrow(head, 8);
    st_box(head, 0, 0, 16, 24);
    st_no_shrink(head);
    stack(name, 0);
    st_grow(name);
    add_label(name, title, 20, 700, g_look.text);
    add_div(head, name);
    icon_action(head, pooled("cinder-close-" + key), "XLarge", "Close", close);
    add_div(root, head);
    rule(root);
    stack(b, 12);
    st_box(b, 0, 0, 16, 24);
    if (scroll) {
        ScrollState& s = g_scrolls[key];
        st_scroll_tracked(b, pooled(scroll_id("cinder-modal-", key)), s);
        body(b);
        scroll_area(area, b, s, themes_token(g_app, "scrollbar-thin-thumb", 0x1a1a1eff));
        st_grow(area);
        add_div(root, area);
    } else {
        body(b);
        add_div(root, b);
    }
    if (footer.empty()) return;
    rule(root);
    DivBuf foot;
    hrow(foot, 12);
    st_stretch(foot);
    st_box(foot, 0, 0, 16, 24);
    st_no_shrink(foot);
    for (const auto& f : footer) {
        DivBuf cell;
        column(cell, 0);
        st_grow(cell);
        st_stretch(cell);
        add_button(cell, f.id, f.label, f.act, {f.variant, -1, f.icon ? phoenix_icon(f.icon) : -1});
        add_div(foot, cell);
    }
    add_div(root, foot);
}

// Vencord's Notification Log: a card per notification, newest first. The title (the plugin's
// name, mostly) in capitals, the text under it, a close button to drop that one and the time.
void notif_modal(DivBuf& root) {
    std::vector<NotifEntry> list = notif_snapshot();
    cinder_modal(root, kNotifModal, "Notification Log", action(K_MODAL_CLOSE, 0, M_NOTIFS), 720, true, [&](DivBuf& b) {
        if (list.empty()) {
            space(b, 24);
            add_label(b, "No notifications yet.", 16, 600, g_look.text);
            add_label(b, "Notifications from plugins show up here, the newest 50. A plugin can leave its own out.", 14, 0, g_look.muted);
            return;
        }
        uint32_t bg = themes_token(g_app, "background-base-lower", 0x2b2d31ff);
        for (const auto& n : list) {
            DivBuf c, text, side, top;
            hrow(c, 16);
            st_stretch(c);
            st_box(c, bg, 8, 20, 24);
            stack(text, 4);
            st_grow(text);
            std::string title = n.title.empty() ? "Cinder" : n.title;
            for (auto& ch : title) ch = (char)toupper((unsigned char)ch);
            add_label(text, pooled(title), 14, 700, g_look.text);
            if (!n.body.empty()) add_label(text, pooled(n.body), 14, 0, g_look.text);
            add_div(c, text);
            column(side, 0);
            st_no_shrink(side);
            st_justify_between(side);
            if (uint8_t* S = style_of(side)) S[kAlignItems] = 3;   // flex-end: the right edge
            icon_action(side, pooled("cinder-notif-x-" + std::to_string(n.id)), "XLarge", "Remove", action(K_NOTIF_DEL, n.id));
            add_label(side, pooled(notif_time(n.ts)), 12, 0, g_look.muted);
            add_div(c, side);
            add_div(b, c);
        }
    }, {{"cinder-notif-settings", "Notification Settings", BV_PRIMARY, nullptr, action(K_MODAL_CLOSE, 0, M_NOTIFS)},
        {"cinder-notif-clear", "Clear Notification Log", 2 /* critical */, nullptr, action(K_NOTIF_CLEAR)}});
}

// Cinder Logs: the end of cindercore.log, oldest first, opened at the newest line.
void logs_modal(DivBuf& root) {
    std::vector<std::string> lines = logv_snapshot();
    cinder_modal(root, kLogsModal, "Cinder Logs", action(K_MODAL_CLOSE, 0, M_LOGS), 900, true, [&](DivBuf& b) {
        if (lines.empty()) { add_label(b, "The log is empty, or could not be read.", 14, 0, g_look.muted); return; }
        DivBuf l;
        stack(l, 2);
        // Oldest first, scrolled to the end, needs Cinder's own scroll handle (field
        // ui_scroll_handle). Without one the list starts at the top, so it is newest first instead.
        bool at_end = kScrollHandle && g_scroll_new;
        add_label(l, pooled("Last " + std::to_string(lines.size()) + " lines of " + path_text(log_path()) +
                            (at_end ? "" : ", newest first") + " (tokens are hidden)"), 12, 0, g_look.muted);
        if (at_end) for (const auto& s : lines) add_label(l, pooled(s), 12, 0, g_look.text);
        else for (auto it = lines.rbegin(); it != lines.rend(); ++it) add_label(l, pooled(*it), 12, 0, g_look.text);
        add_div(b, l);
    }, {{"cinder-logs-refresh", "Refresh", BV_SECONDARY, "Refresh", action(K_LOG_REFRESH)},
        {"cinder-logs-copy", g_log_copy.load(), BV_SECONDARY, "Copy", action(K_LOG_COPY)},
        {"cinder-logs-open", "Open Log File", BV_SECONDARY, "File", action(K_OPEN, 0, 3)}});
    // Open at the end: once gpui has laid the list out (its max offset known), scroll to it, until it is there or somebody
    // moved it (end_step). Not while gpui has the offset borrowed.
    ScrollState& s = g_scrolls[kLogsModal];
    float v[3];
    if (!kScrollHandle || !scroll_read(s.h, v)) return;
    uint8_t* off = *(uint8_t**)(s.h + 0x40);
    if (*(int64_t*)(off + 0x10) != 0) return;
    float put;
    bool more;
    {
        std::lock_guard<std::mutex> lk(g_logv_mu);
        put = end_step(g_logv_end, v[0], v[2]);
        more = g_logv_end.on && g_logv_nudges > 0;
        if (more) g_logv_nudges--;
    }
    if (put >= 0) {
        float y = -put;
        memcpy(off + 0x1c, &y, 4);
    }
    if (more) native_page_request_page_redraw();   // Linux builds again for it; Windows when the offset was seen to change
}

// Get Help: the two places to ask, and the report between them and the person's own words.
void help_modal(DivBuf& root) {
    std::vector<FooterButton> buttons = {{"cinder-help-server", "Discord Server", BV_SECONDARY, "LinkExternalSmall", action(K_MODAL, H_SERVER, M_HELP)},
                                         {"cinder-help-issue", "Report a Bug", BV_SECONDARY, "LinkExternalSmall", action(K_MODAL, H_ISSUE, M_HELP)}};
#ifdef __linux__
    std::string report;
    HelpReport state;
    {
        std::lock_guard<std::mutex> lk(g_help_mu);
        report = g_help_report;
        state = g_help_state;
    }
    const bool possible = help_report_possible();
    if (possible && state == HelpReport::there) buttons.push_back({"cinder-help-copy", g_help_copy.load(), BV_PRIMARY, "Copy", action(K_MODAL, H_COPY, M_HELP)});
#endif
    cinder_modal(root, kHelpModal, "Get Help", action(K_MODAL_CLOSE, 0, M_HELP), 600, false, [&](DivBuf& b) {
        add_label(b, "Do you have a question, or aren't you sure that it's a bug? Ask on our Discord server.", 14, 0, g_look.text);
        add_label(b, "Is something broken? Report it on GitHub, and say what you did and what happened. That page is public, so leave out names and private messages.", 14, 0, g_look.text);
#ifdef __linux__
        if (!possible) return;
        space(b, 4);
        add_label(b, "Support report", 16, 600, g_look.text);
        if (state == HelpReport::making) { add_label(b, "One moment...", 14, 0, g_look.muted); return; }
        if (state == HelpReport::failed) {
            add_label(b, "The report couldn't be made. Your bug report is useful without it too.", 14, 0, g_look.muted);
            return;
        }
        add_label(b, "Put this into your bug report, it helps us find the problem. It has no names, messages, folders or accounts, and doesn't say which plugins you use. Nothing is sent by itself: copy it when you have read it.", 14, 0, g_look.muted);
        DivBuf box;
        stack(box, 2);
        st_box(box, themes_token(g_app, "background-base-lower", 0x2b2d31ff), 8, 12, 16);
        std::istringstream lines(report);
        for (std::string line; std::getline(lines, line);) add_label(box, pooled(line), 12, 0, g_look.text);
        add_div(b, box);
#endif
    }, buttons);
}

// What js/cinder/credits.js has for a credit: a picture or a name as Discord shows it, in a box of its own.
// False: nothing (yet), box is as it was.
bool credit_look(DivBuf& box, size_t i, const char* what) {
    const std::string slot = std::string(kCreditPrefix) + std::to_string(i) + ":" + what;
    if (!ui_inject_slot(slot)) return false;
    column(box, 0);
    add_slot(box, slot);
    return true;
}

// A credit's card: who, their role, GitHub and website. The letter and the name are there at once, and stay if
// the background lookup could not load a credit.
void credit_modal(DivBuf& root, size_t i) {
    const Credit& c = kCredits[i];
    std::vector<FooterButton> buttons;
    // No "View Profile": Cinder can open a profile only from a menu item's click
    // (nav_open_user_profile), and it has no way to open a DM.
    if (c.github) buttons.push_back({pooled(std::string("cinder-credit-gh-") + c.name), "GitHub", BV_PRIMARY, "LinkExternalSmall", action(K_LINK, i, 0)});
    if (c.website) buttons.push_back({pooled(std::string("cinder-credit-web-") + c.name), "Website", BV_SECONDARY, "GlobeEarth", action(K_LINK, i, 1)});
    cinder_modal(root, credit_key(i), c.name, action(K_MODAL_CLOSE, i, M_CREDIT), 440, false, [&](DivBuf& b) {
        DivBuf row, who;
        hrow(row, 16);
        DivBuf disc;
        const bool avatar = credit_look(disc, i, "avatar");
        if (!avatar) hrow(disc, 0);
        st_no_shrink(disc);
        st_width(disc, 56, false);
        if (uint8_t* S = style_of(disc)) { put_px(S + kHeight, 56.0f); if (!avatar) S[kJustify] = 4; }
        if (!avatar) {   // the initial in a flame-coloured disc
            st_box(disc, card::kBack, 28, -1, -1);
            add_label(disc, pooled(std::string(1, c.name[0])), 24, 700, card::kTitle);
        }
        add_div(row, disc);
        stack(who, 2);
        st_grow(who);
        DivBuf name;
        if (credit_look(name, i, "name")) {
            st_text(name, 18, 700, g_look.text);   // for a name without colours of its own
            add_div(who, name);
        } else {
            add_label(who, c.name, 18, 700, g_look.text);
        }
        add_label(who, pooled(std::string(c.role) + (c.github ? std::string(" \xc2\xb7 github.com/") + c.github : std::string())), 14, 0, g_look.muted);
        add_div(row, who);
        add_div(b, row);
    }, buttons, false);
}

std::atomic<void (*)()> g_credits_cb{nullptr};
void cinder_banner(DivBuf& root) {
    static uint64_t told = 0;   // (the page is drawn again and again while it is open)
    if (const uint64_t now = plat::now_ms(); now - told >= 1000)
        if (auto* fn = g_credits_cb.load()) told = now, fn();
    DivBuf box, main;
    hrow(box, 16);
    st_box(box, card::kBack, 8, 16, 24);
    stack(main, 8);
    st_grow(main);
    add_label(main, "Thanks for using Cinder!", 17, 700, card::kTitle);
    add_label(main, "Cinder brings Vencord's plugins to Discord's new desktop app. It's free and open source: if something breaks or you have an idea, the code and the issues are on GitHub (View Source Code below).",
              14, 0, card::kText);
    space(main, 4);
    credits_line(main, card::kText);
    add_div(box, main);
    cinder_mark(box);
    add_div(root, box);
}

// On the pages where something can be done about it: why nothing of Cinder runs, and the way back.
void safe_mode_card(DivBuf& root) {
    if (!cinder_safe_start()) return;
    info_card(root, "Plugins and themes are off this time",
              {cinder_safe_mode() == SafeMode::Crashed ? "Discord closed right after its last starts with Cinder, so this start leaves them out."
                                                       : "You started Discord with Cinder's plugins off.",
               "Nothing you saved has changed. Turn off the plugin or theme you added or changed last, then restart Discord: the others are on again then."}, true);
    space(root, 12);
    if (relaunch_possible()) {
        quick_actions(root, {{"cinder-safe-relaunch", "Relaunch Discord", "Redo", action(K_RELAUNCH)}});
        space(root, 12);
    }
    space(root, 8);
}

// What isn't kept at the moment, on the pages where people change something. The notices of core/settings.cpp say it
// themselves when saving is paused; all: also the one about a damaged file, which is no hurry (the Cinder page).
void saving_cards(DivBuf& root, const std::string& warning, bool all) {
    const unsaved::Cards settings = unsaved::settings_cards(!warning.empty(), cinder_settings_paused(), all);
    const bool data = unsaved::failing(unsaved::kData) || unsaved::data_refused();
    if (!settings.notice && !settings.failing && !data) return;
#ifdef __APPLE__
    const std::filesystem::path dir = plat::data_dir();
#else
    const std::filesystem::path dir = wpath(native_page_cinder_dir());
#endif
    const char* folder = pooled(path_text(dir));
    const char* check = pooled(std::string("Check that your disk isn't full and that you may write in ") + folder + ". Cinder tries again by itself.");
    if (settings.notice) {
        info_card(root, "Settings recovery", {pooled(warning)}, true);
        space(root, 20);
    }
    if (settings.failing) {
        info_card(root, "Your changes aren't saved", {"Cinder can't write settings.json. What you change works, but it is gone when Discord closes.", check}, true);
        space(root, 20);
    }
    if (unsaved::data_refused()) {
        info_card(root, "Plugin data isn't saved", {"Cinder couldn't read datastore.json, where plugins keep their data, and couldn't set it aside either. So it leaves the file as it is: plugins have none of their data this time, and what they keep now is gone when Discord closes.",
                                                    pooled(std::string("Check that you may read and write the file in ") + folder + ", then restart Discord.")}, true);
        space(root, 20);
    } else if (data) {
        info_card(root, "Plugin data isn't saved", {"Cinder can't write datastore.json, where plugins keep their data. What is new in it is gone when Discord closes.", check}, true);
        space(root, 20);
    }
}

// The Cinder tab, laid out like Vencord's "Vencord" tab (src/components/settings/tabs/vencord):
// a Cinder banner, Quick Actions, Settings, Notifications, then what Vencord has on tabs of its
// own (Themes when there is no Themes page, Backup & Restore). Phoenix draws the page title above it.
void build_cinder(DivBuf& root) {
    const std::string warning = cinder_settings_warning();
    saving_cards(root, warning, true);
    safe_mode_card(root);
    cinder_banner(root);
    space(root, 20);
    {
        DivBuf sec;
        section(sec, "Quick Actions");
        // Vencord's order (it has Edit QuickCSS too: Phoenix has no CSS). The log viewers are
        // modals, so they need Phoenix's modal layer (not on macOS yet); Relaunch needs a way back
        // with Cinder (relaunch_possible). Folders open through the shell (Windows), xdg-open
        // (Linux) or Finder (macOS).
        std::vector<QuickAction> qa;
        if (modal_ready()) {
            qa.push_back({"cinder-notif-log", "Notification Log", "Bell", action(K_MODAL, 0, M_NOTIFS)});
            qa.push_back({"cinder-logs", "Cinder Logs", "ClipboardList", action(K_MODAL, 0, M_LOGS)});
        }
        if (relaunch_possible()) qa.push_back({"cinder-relaunch", "Relaunch Discord", "Redo", action(K_RELAUNCH)});
        qa.push_back({"cinder-open-dir", "Open Cinder Folder", "Folder", action(K_OPEN, 0, 0)});
        qa.push_back({"cinder-open-userplugins", "Open Plugins Folder", "Folder", action(K_OPEN, 0, 1)});
        qa.push_back({"cinder-add-plugin", "Add Plugin", "File", action(K_ADD)});
        if (modal_ready()) qa.push_back({"cinder-add-link", "Add from a Link", "Link", action(K_ADD, 0, 1)});

        qa.push_back({"cinder-source", "View Source Code", "LinkExternalSmall", action(K_SOURCE)});
        if (modal_ready()) qa.push_back({"cinder-help", "Get Help", "CircleQuestion", action(K_MODAL, H_OPEN, M_HELP)});
        quick_actions(sec, qa);
        add_div(root, sec);
    }
    divider(root);
    build_core_settings(root);
    divider(root);
    build_notifications(root);

    divider(root);
    build_backup(root, warning);
}

void build_tree(DivBuf& out, const nlohmann::json& n, int depth, void (*click)(uint8_t*, uint64_t));   // below

// What cinder/ui.js rendered into a slot of these pages; nothing while it is empty.
void add_slot(DivBuf& root, const std::string& slot) {
#ifdef __APPLE__
    // Element trees write StyleRefinement fields not all checked on macOS yet (docs/mac-ui-abi.md).
    if (!native_tree_style_ok()) return;
#endif
    auto tree = ui_inject_slot(slot);
    if (!tree || !tree->is_object()) return;
    native_tree_set_context(g_app, g_window);
    DivBuf d;
    build_tree(d, *tree, 0, &ui_inject_add_press);
    native_tree_set_context(nullptr, nullptr);
    add_div(root, d);
}

// A COMPONENT setting: the plugin's component, rendered into its slot while the plugin's settings
// are open.
void add_component(DivBuf& root, const PluginDef& p, const char* key) {
    add_slot(root, std::string("setting:") + p.name + ":" + key);
}

// What a plugin's definition says about security and privacy, a line each under its description.
void add_plugin_notes(DivBuf& d, const PluginDef& p, float size) {
    for (const char* t : p.security) add_label(d, t, size, 0, g_look.warn_text);
    if (cinder_setting_bool("Cinder", "privacyNotes", true))
        for (const char* t : p.privacy) add_label(d, t, size, 0, g_look.warn_text);
}

// A name is one line on its card: a plugin's own can be as long as it likes.
const char* shown_name(const PluginDef& p) { return pooled(plugin_notes::short_name(p.name)); }

// A plugin's card in the grid: name, a cog (plugins with settings) or info icon, and the switch,
// then the description.
void plugin_card(DivBuf& r, const PluginDef& p, size_t i, bool enabled) {
    DivBuf c, head, name;
    card(c, 12, 8);
    st_grow(c);
    hrow(head, 12);
    stack(name, 0);
    st_grow(name);
    if (g_btn_icon > 0) st_one_line(name);   // text buttons leave too little room for one line
    add_label(name, shown_name(p), 15, 700, g_look.text);
    add_div(head, name);
    bool has = !p.options.empty() || !p.components.empty();
    icon_action(head, pooled(std::string("cinder-ex-") + p.name), has ? "Settings" : "CircleInformation",
                has ? "Settings" : "Info", {action(K_EXPAND, i), p.revision});
    if (const auto fixed = p.fixed_enabled()) add_label(head, *fixed ? "Required" : "Off", 14, 600, g_look.muted);
    else add_switch_only(head, intern(std::string("cinder-pl-") + p.name).c_str(), enabled, {action(K_ENABLE, i), p.revision});
    add_div(c, head);
    if (p.off) add_label(c, p.off, 13, 600, g_look.text);
    if (p.unchecked) add_label(c, p.unchecked, 12, 0, g_look.warn_text);
    if (p.description && *p.description) add_label(c, p.description, 13, 0, g_look.muted);
    if (!p.off && p.part) add_label(c, p.part, 13, 600, g_look.muted);
    if (p.swap) add_label(c, p.swap, 13, 600, g_look.muted);
    add_plugin_notes(c, p, 12);
    add_div(r, c);
}

// An open plugin's details and settings, full width under its row of the grid (Vencord opens a modal).
void plugin_head(DivBuf& c, const PluginDef& p, size_t i) {
    DivBuf head, name;
    hrow(head, 8);
    if (uint8_t* S = style_of(head)) S[kAlignItems] = 2;   // flex-start: the X stays at the top beside a long description
    stack(name, 4);
    st_grow(name);
    add_label(name, shown_name(p), 20, 700, g_look.text);
    if (p.unchecked) add_label(name, p.unchecked, 13, 0, g_look.warn_text);
    if (p.description && *p.description) add_label(name, p.description, 14, 0, g_look.text);
    add_plugin_notes(name, p, 13);
    add_div(head, name);
    icon_action(head, pooled(std::string("cinder-cl-") + p.name), "XLarge", "Close", {action(K_EXPAND, i), p.revision});
    add_div(c, head);
}

// A plugin's authors. A name that came with a Discord id opens that profile when it is clicked; nothing is looked up before.
// Anybody can write any name and id into a plugin, so next to the ids of one that isn't Cinder's it says so.
void plugin_authors(DivBuf& parent, const PluginDef& p, size_t i) {
    const bool links = std::any_of(p.author_ids.begin(), p.author_ids.end(), [](uint64_t id) { return id != 0; });
    // Above the names, where they can't push it away.
    if (links && p.unchecked)
        add_label(parent, std::count_if(p.author_ids.begin(), p.author_ids.end(), [](uint64_t id) { return id != 0; }) == 1 ? "The plugin's own file names this profile. Cinder hasn't checked it."
                                                                                       : "The plugin's own file names these profiles. Cinder hasn't checked them.", 13, 0, g_look.muted);
    if (!links) {
        std::string names;
        for (const char* n : p.authors) names += (names.empty() ? "" : ", ") + std::string(n);
        add_label(parent, pooled(plugin_notes::short_text(names, 200, 1)), 14, 0, g_look.muted);
    }
    for (size_t at = 0, n; links && (n = authors_on_line(p.authors, at, 60)); at += n) {
        DivBuf row;
        hrow(row, 0);
        for (size_t k = at; k < at + n; k++) {
            const uint64_t link = p.author_ids[k] ? author_link(i, k) : 0;
            if (!link) add_label(row, p.authors[k], 14, 0, g_look.muted);
            else text_link(row, link, p.authors[k], 600, themes_token(g_app, "text-link", 0x76aff6ff), g_look.text,
                           "cinder-author-" + std::to_string(i) + "-" + std::to_string(k), action(K_AUTHOR, i, k));
            if (k + 1 < p.authors.size()) add_label(row, ", ", 14, 0, g_look.muted);
        }
        add_div(parent, row);
    }
    if (p.more_authors) add_label(parent, pooled("and " + std::to_string(p.more_authors) + " more"), 14, 0, g_look.muted);
    if (links) add_label(parent, "A name with a Discord ID opens that profile in your browser when you click it.", 13, 0, g_look.muted);
}

void plugin_body(DivBuf& c, const PluginDef& p, size_t i, uint8_t* scroll = nullptr) {
    bool reopened;
    { std::lock_guard<std::mutex> lk(g_expand_mu); reopened = g_pages.take_refresh(i); }
    if (reopened) {
        for (const PluginOption& o : p.options) {
            if (o.type != OptionType::Number) continue;
            auto it = g_string_fields.find(std::string(p.name) + '\0' + o.key);
            if (it != g_string_fields.end() && it->second) it->second->refresh = true;
        }
    }
    if (p.off) add_label(c, p.off, 14, 600, g_look.text);
    if (p.note) {
        std::istringstream lines(p.note);
        for (std::string line; std::getline(lines, line);) add_label(c, pooled(line), 14, 0, g_look.muted);
    }
    if (p.swap) {
        DivBuf box;
        stack(box, 8);
        add_label(box, p.swap, 14, 600, g_look.text);
        if (p.swap_button) {
            DivBuf row;
            hrow(row, 8);
            add_button(row, pooled(std::string("cinder-swap-") + p.name), p.swap_button, {action(K_SWAP, i, p.swap_mine ? 0 : 1), p.revision}, {BV_SECONDARY, BS_SMALL});
            add_div(box, row);
        }
        std::istringstream lines(p.swap_details ? p.swap_details : "");
        for (std::string line; std::getline(lines, line);) add_label(box, pooled(line), 13, 0, g_look.muted);
        add_div(c, box);
    }
    if (p.live >= 0)
        add_switch(c, pooled(std::string("cinder-live-") + p.name), p.live > 0, "I'm working on this plugin",
                   "Live reload: every change in its folder runs without asking, right after you save it.", {action(K_LIVE, i), p.revision});
    if (g_live_ask.plugin == i && !g_live_ask.matches(i, p)) g_live_ask = {};
    if (g_live_ask.matches(i, p)) {
        DivBuf ask;
        card(ask, 16, 8);
        st_border(ask, g_look.warn_line);
        add_label(ask, pooled(std::string("Working on ") + p.name + "?"), 16, 600, g_look.text);
        add_label(ask, "Every change in this folder runs without asking. Only do this with a plugin that you write yourself: whatever a program or another person puts into the folder runs too, and can read your messages and act as you.", 14, 0, g_look.text);
        add_label(ask, "It switches itself off after 14 days without a change.", 14, 0, g_look.text);
        DivBuf row;
        hrow(row, 8);
        add_button(row, pooled(std::string("cinder-live-no-") + p.name), "Keep Asking", {action(K_LIVE, i, 0), p.revision}, {});
        add_button(row, pooled(std::string("cinder-live-yes-") + p.name), "Run Every Change", {action(K_LIVE, i, 1), p.revision}, {BV_SECONDARY});
        add_div(ask, row);
        add_div(c, ask);
    }
    if (!p.authors.empty()) {
        DivBuf a;
        stack(a, 4);
        add_label(a, "Authors", 16, 600, g_look.text);
        if (p.unchecked && std::none_of(p.author_ids.begin(), p.author_ids.end(), [](uint64_t id) { return id != 0; }))
            add_label(a, "The plugin says this itself. Cinder hasn't checked it.", 13, 0, g_look.muted);   // (with profiles plugin_authors says it)
        plugin_authors(a, p, i);
        add_div(c, a);
    }
    if (p.unchecked) {
        DivBuf can;
        stack(can, 4);
        add_label(can, "What it can do", 16, 600, g_look.text);
        for (const char* t : plugin_notes::kPowers) add_label(can, t, 14, 0, g_look.muted);
        if (p.authors.empty()) add_label(can, "It doesn't say who made it.", 14, 0, g_look.muted);
        add_div(c, can);
    }
    if (p.cpp) {
        DivBuf box;
        stack(box, 4);
        add_label(box, "C++ code", 16, 600, g_look.text);
        std::istringstream lines(p.cpp);
        for (std::string line; std::getline(lines, line);) add_label(box, pooled(line), 14, 0, p.cpp_bad ? g_look.text : g_look.muted);
        if (p.cpp_button) {
            DivBuf row;
            hrow(row, 8);
            space(box, 4);
            // The no is where "Build" was: a double click is no yes.
            if (p.cpp_ask) add_button(row, pooled(std::string("cinder-cpp-no-") + p.name), "Don't Build It", action(K_CPP, i, 2), {BV_SECONDARY, BS_SMALL});
            add_button(row, pooled(std::string("cinder-cpp-") + p.name), p.cpp_button, action(K_CPP, i, p.cpp_ask ? 3 : 0), {BV_SECONDARY, BS_SMALL});
            add_div(box, row);
        }
        add_div(c, box);
    }
    if (!p.options.empty() || !p.components.empty()) {
        DivBuf box;
        stack(box, 16);
        add_label(box, "Settings", 16, 600, g_look.text);
        const auto st = option_states::read(p.name);
        for (size_t k = 0; k < p.options.size(); k++) {
            const auto& o = p.options[k];
            const bool hidden = st.hidden.count(o.key) != 0;
            const bool disabled = o.unavailable || st.disabled.count(o.key) != 0;
            if (hidden || disabled) {
                // A field can return with the same definition after another option changes.
                // Discard the old draft, including a keystroke the last paint did not consume.
                auto f = g_string_fields.find(std::string(p.name) + '\0' + o.key);
                if (f != g_string_fields.end() && f->second) f->second->refresh = true;
            }
            if (!hidden) add_option(box, p, i, o, k, disabled);
        }
        for (const char* key : p.components)
            if (!st.hidden.count(key)) add_component(box, p, key);
        add_div(c, box);
    } else {
        add_label(c, "There are no settings for this plugin.", 14, 0, g_look.muted);
    }
    if (p.file) {
        DivBuf box, row;
        stack(box, 8);
        add_label(box, "File", 16, 600, g_look.text);
        add_label(box, pooled(std::string(p.file) + " in your plugins folder"), 14, 0, g_look.muted);
        hrow(row, 8);
        if (p.link && modal_ready()) {
            add_label(box, pooled(std::string("From ") + p.link + ". Cinder looks for an update only when you click the button, and that server then sees your IP address."), 14, 0, g_look.muted);
            add_button(row, pooled(std::string("cinder-update-") + p.name), "Check for an Update", action(K_ADD, i, 2), {BV_SECONDARY, BS_SMALL});
        }
        add_button(row, pooled(std::string("cinder-remove-") + p.name), "Remove", action(K_REMOVE, i), {BV_SECONDARY, BS_SMALL});
        add_div(box, row);
        if (p.removal && p.removal == g_remove_ask.lock()) {
            add_label(box, pooled(std::string("Move ") + p.file + " to userplugins-removed?"), 16, 600, g_look.text);
            if (p.siblings) add_label(box, pooled(std::string("This also removes ") + p.siblings + "."), 14, 0, g_look.text);
            add_label(box, "Your settings stay. Erasing Cinder data during uninstall deletes removed plugins and their settings.", 14, 0, g_look.text);
            DivBuf choices;
            hrow(choices, 8);
            add_button(choices, pooled(std::string("cinder-keep-") + p.name), "Keep It", action(K_REMOVE, i, 2), {});
            add_button(choices, pooled(std::string("cinder-move-") + p.name), "Move Files", action(K_REMOVE, i, 1), {BV_SECONDARY});
            add_div(box, choices);
            if (g_remove_reveal && scroll_to_end(scroll)) g_remove_reveal = false;
        }
        add_div(c, box);
    }
}

void plugin_settings(DivBuf& parent, const PluginDef& p, size_t i) {
    DivBuf c;
    card(c, 20, 16);
    plugin_head(c, p, i);
    plugin_body(c, p, i);
    add_div(parent, c);
}

// The same details as the body of a Phoenix modal (the layer adds the backdrop and centres it).
// Header (name, description, close) stays put; the body scrolls when it is taller than the window.
void plugin_modal(DivBuf& root, const PluginDef& p, size_t i) {
    column(root, 0);
    st_box(root, themes_token(g_app, "background-surface-high", 0x393a41ff), 12, -1, -1);
    st_border(root, g_look.line);
    st_width(root, 600, false);
    if (uint8_t* S = style_of(root)) {
        // The modal layer's box has no definite height, so a fraction would not limit it: the
        // window's own height, less room for the backdrop above and below.
        float vh = viewport_height(g_window);
        if (vh > 0) put_len(S + kMaxHeight, 0, (std::max)(240.0f, vh - 96.0f));
        S[kOverflowX] = 2;
        S[kOverflowY] = 2;
    }
    DivBuf head, line, body, area;
    stack(head, 0);
    st_box(head, 0, 0, 20, 24);
    st_no_shrink(head);
    plugin_head(head, p, i);
    add_div(root, head);
    fn<DivNew>(F_DIV)(line.b, &kLoc);
    if (uint8_t* S = style_of(line)) put_len(S + kHeight, 0, 1.0f);
    st_box(line, g_look.line, 0, -1, -1);
    st_no_shrink(line);
    add_div(root, line);
    stack(body, 16);
    st_box(body, 0, 0, 20, 24);
    ScrollState& s = g_scrolls[modal_key(p)];
    st_scroll_tracked(body, "cinder-plugin-modal", s);
    plugin_body(body, p, i, s.h);
    scroll_area(area, body, s, themes_token(g_app, "scrollbar-thin-thumb", 0x1a1a1eff));
    add_div(root, area);
}

// In a start with plugins off a switch shows what is saved, which is what counts at the next start.
bool switch_on(const PluginDef& p) {
    if (auto fixed = p.fixed_enabled()) return *fixed;
    return cinder_safe_start() ? cinder_setting_bool(p.name, "enabled", p.enabledByDefault) : cinder_plugin_enabled(p.name, p.enabledByDefault);
}

// The files in the plugins folder that wait for an answer (core/user_questions.h), before everything else on the page.
void user_questions(DivBuf& root) {
    if (const auto review = cinder_download_review(); review.id) {
        if (review.id != g_review_shown) {
            g_review_shown = review.id;
            g_review_since = plat::now_ms();
        }
        DivBuf c, row;
        card(c, 16, 8);
        st_border(c, g_look.warn_line);
        add_label(c, pooled(review.title), 16, 600, g_look.text);
        for (const std::string& line : review.lines) add_label(c, pooled(line), 14, 0, g_look.text);
        add_label(c, "Only save a plugin you chose and trust. Saving puts the file in your plugins folder.", 14, 0, g_look.text);
        if (review.update) add_label(c, "This replaces the installed file. The old copy moves to userplugins-removed.", 14, 600, g_look.text);
        hrow(row, 8);
        const auto id = std::to_string(review.id);
        add_button(row, pooled("cinder-download-no-" + id), "Cancel", action(K_DOWNLOAD, review.id, 0), {});
        add_button(row, pooled("cinder-download-yes-" + id), "Save File", action(K_DOWNLOAD, review.id, 1), {BV_SECONDARY});
        add_div(c, row);
        add_div(root, c);
        space(root, 12);
    }
    for (const userplugins::Shown& q : cinder_user_questions()) {
        const std::string id = std::to_string(q.id);
        DivBuf c;
        card(c, 16, 8);
        st_box(c, g_look.warn_bg, 0, -1, -1);
        st_border(c, g_look.warn_line);
        add_label(c, pooled(q.title), 20, 600, g_look.text);
        for (const std::string& l : q.intro) add_label(c, pooled(l), 14, 0, g_look.text);
        for (const std::string& l : q.important) add_label(c, pooled(l), 14, 600, g_look.text);
        add_label(c, "Plugins from outside Cinder can", 14, 600, g_look.text);
        for (const std::string& l : q.can) add_label(c, pooled("\xE2\x80\xA2 " + l), 14, 0, g_look.text);
        add_label(c, pooled(q.trust), 14, 0, g_look.text);
        DivBuf row;
        hrow(row, 8);
        add_button(row, pooled("cinder-ask-no-" + id), q.replaces ? "Use Cinder's" : "Keep It Off", action(K_ANSWER, (size_t)q.id, 0), {});
        add_button(row, pooled("cinder-ask-yes-" + id), q.replaces ? "Use Mine" : "Allow", action(K_ANSWER, (size_t)q.id, 1), {BV_SECONDARY});
        add_div(c, row);
        add_div(root, c);
        space(root, 12);
    }
}

void build_plugins(DivBuf& root) {
    const auto& ps = cinder_plugins();
    std::vector<size_t> order;
    for (size_t i = 0; i < ps.size(); i++) if (!ps[i].gone) order.push_back(i);
    std::sort(order.begin(), order.end(), [&](size_t a, size_t b) { return _stricmp(ps[a].name, ps[b].name) < 0; });
    int filter = g_filter;
    bool icons = g_btn_icon > 0;
    // development: CINDER_DEV_EXPAND=<plugin> opens its settings once (in a modal when modals are ready)
    static size_t dev_pending = [&] {
        const char* e = getenv("CINDER_DEV_EXPAND");
        for (size_t i = 0; e && i < ps.size(); i++) if (!strcmp(ps[i].name, e)) return i;
        return (size_t)-1;
    }();
    if (dev_pending != (size_t)-1 && modal_ready()) {
        bool open = false;
        {
            std::lock_guard<std::mutex> lk(g_expand_mu);
            open = !ps[dev_pending].gone && g_pages.open(dev_pending);
        }
        if (open && modal_request_open(modal_key(ps[dev_pending]))) {
            std::lock_guard<std::mutex> lk(g_expand_mu);
            g_pages.show_modal(dev_pending);
        }
        vp_log("native page: dev expand %s (%s)", ps[dev_pending].file_name ? "a user plugin" : ps[dev_pending].name, open ? "modal requested" : "already open");
        dev_pending = (size_t)-1;
    }
    user_questions(root);
    saving_cards(root, cinder_settings_warning(), false);
    safe_mode_card(root);
    info_card(root, "Plugin Management", {icons ? "Press the cog wheel or info icon to get more info on a plugin." : "Press Settings or Info to get more info on a plugin.",
                                          icons ? "Plugins with a cog wheel have settings you can modify!" : "Plugins with a Settings button have settings you can modify!"});
    space(root, 20);
    {
        DivBuf sec;
        section(sec, "Filters");
        add_search(sec);
        select_box(sec, 0.5f, true, "cinder-pl-filter", {kFilters[0], kFilters[1], kFilters[2], kFilters[3]}, filter, action(K_FILTER));
        add_div(root, sec);
    }
    std::string query = search_text();
    std::vector<size_t> shown;
    for (size_t i : order) {
        const PluginDef& p = ps[i];
        bool enabled = switch_on(p);
        if ((filter == 1 && !enabled) || (filter == 2 && enabled) || (filter == 3 && p.options.empty() && p.components.empty())) continue;
        if (!contains_ci(p.name, query) && !contains_ci(p.description, query)) continue;
        shown.push_back(i);
    }
    space(root, 20);
    DivBuf sec;
    section(sec, "Plugins");
    if (shown.empty()) add_label(sec, "No plugins meet the search criteria.", 14, 0, g_look.muted);
    DivBuf grid;
    stack(grid, 12);
    for (size_t k = 0; k < shown.size(); k += 2) {
        DivBuf r;
        grid_row(r);
        bool open[2] = {false, false};
        for (size_t j = 0; j < 2; j++) {
            if (k + j >= shown.size()) { grid_filler(r); continue; }
            size_t i = shown[k + j];
            { std::lock_guard<std::mutex> lk(g_expand_mu); open[j] = g_pages.inline_open(i); }
            plugin_card(r, ps[i], i, switch_on(ps[i]));
        }
        add_div(grid, r);
        for (size_t j = 0; j < 2; j++) if (open[j]) plugin_settings(grid, ps[shown[k + j]], shown[k + j]);
    }
    add_div(sec, grid);
    add_div(root, sec);
}

// Themes as cards, two in a row. at: where the first of them is in themes_list().
void theme_cards(DivBuf& parent, const std::vector<ThemeInfo>& list, size_t at, size_t end) {
    DivBuf grid;
    stack(grid, 12);
    for (size_t k = at; k < end; k += 2) {
        DivBuf r;
        grid_row(r);
        for (size_t j = 0; j < 2; j++) {
            if (k + j >= end) { grid_filler(r); continue; }
            const ThemeInfo& t = list[k + j];
            DivBuf c, head, name;
            card(c, 12, 8);
            st_grow(c);
            hrow(head, 8);
            stack(name, 0);
            st_grow(name);
            add_label(name, pooled(t.name), 15, 700, g_look.text);
            add_div(head, name);
            add_switch_only(head, pooled("cinder-theme-" + t.file), t.enabled, {action(K_THEME, k + j), t.revision});
            add_div(c, head);
            if (!t.description.empty()) add_label(c, pooled(t.description), 13, 0, g_look.muted);
            if (t.ours) {   // (all there is to know; of its notes there is nothing the person could do about)
                if (t.only >= 0) add_label(c, t.only ? "Only for Discord's light theme" : "Only for Discord's dark themes", 12, 0, g_look.muted);
                add_div(r, c);
                continue;
            }
            std::string info = t.author.empty() ? "" : "by " + t.author + " \xC2\xB7 ";
            bool first = true;
            auto has = [&](int n, const char* one, const char* more) {
                info += (first ? "" : ", ") + std::to_string(n) + (n == 1 ? one : more);
                first = false;
            };
            if (t.colours || (!t.icons && !t.sounds && !t.peek && !t.boost_row)) has(t.colours, " colour", " colours");
            if (t.only >= 0) info += t.only ? ", only for Discord's light theme" : ", only for Discord's dark themes";
            if (t.icons) has(t.icons, " icon", " icons");
            if (t.sounds) has(t.sounds, " sound", " sounds");
            for (const auto& [there, what] : {std::pair{t.peek, "a boost character"}, {t.boost_row, "a boost row"}})
                if (there) info += (first ? "" : ", ") + std::string(what), first = false;
            for (const std::string& n : t.notes) info += ", " + n;
            if (const char* n = t.enabled ? theme_boost_note(t.peek, t.boost_row) : ""; *n) info += std::string(", ") + n;
            if (const char* n = theme_icons_note(t.icons > 0, t.tray, t.taskbar); *n) info += std::string(", ") + n;
            if (const char* n = t.home && t.enabled ? theme_home_note() : ""; *n) info += std::string(", ") + n;
            const char* no_sounds = t.sounds ? theme_sounds_note() : "";
            if (*no_sounds) info += std::string(", ") + no_sounds;
            add_label(c, pooled(info), 12, 0, g_look.muted);
            if (t.sounds && !*no_sounds) {
                DivBuf row, text;
                hrow(row, 8);
                stack(text, 0);
                st_grow(text);
                add_label(text, "Use this theme's sounds", 13, 0, g_look.text);
                add_div(row, text);
                add_switch_only(row, pooled("cinder-theme-sounds-" + t.file), t.sounds_on, {action(K_THEME, k + j, 1), t.revision});
                add_div(c, row);
            }
            add_div(r, c);
        }
        add_div(grid, r);
    }
    space(parent, 4);
    add_div(parent, grid);
}

void build_themes(DivBuf& root) {
    if (!themes_ready()) {
        add_label(root, "Themes are not available on this Discord build.", 14, 0, g_look.muted);
        return;
    }
    saving_cards(root, cinder_settings_warning(), false);
    safe_mode_card(root);
    info_card(root, "Find Themes", {"Put Phoenix theme files (.json) or Vencord-style themes (.css) into your themes folder, then press Reload Themes.",
                                    "From .css themes only the colour variables are used: Phoenix has no CSS, so layout rules do nothing."});
    const std::vector<ThemeInfo> list = themes_list();   // the person's own first, then those that come with Cinder
    if (themes_under_gradient(g_app) && std::any_of(list.begin(), list.end(), [](const ThemeInfo& t) { return t.enabled; })) {
        space(root, 12);
        info_card(root, "A Nitro theme is on", {"Discord draws its gradient over the server list, the channels and the chat, so your theme doesn't show there.",
                                                "To see all of your theme, choose a plain one, such as Dark, in Discord's Appearance settings."});
    }
    space(root, 20);
    size_t own = 0;
    while (own < list.size() && !list[own].ours) own++;
    DivBuf sec;
    section(sec, "Local Themes");
    quick_actions(sec, {{"cinder-open-themes", "Open Themes Folder", "Folder", action(K_OPEN, 0, 2)},
                        {"cinder-reload-themes", "Reload Themes", "Refresh", action(K_THEME_RELOAD)},
                        {"cinder-make-theme", "Make a Theme", "LinkExternalSmall", action(K_OPEN, 0, 4)}}, 2);   // three don't fit into a narrow window
    if (own) theme_cards(sec, list, 0, own);
    else add_label(sec, "Your themes folder has no themes yet.", 14, 0, g_look.muted);
    add_div(root, sec);
    if (own == list.size()) return;
    space(root, 20);
    DivBuf ours;
    section(ours, "Themes from Cinder");
    add_label(ours, "Ready to use. If more than one theme is on, the one you turned on last wins.", 14, 0, g_look.muted);
    theme_cards(ours, list, own, list.size());
    add_div(root, ours);
}


void build_development(DivBuf& root) {
    if (!cinder_dev_mode()) return;
    safe_mode_card(root);
    DivBuf sec;
    section(sec, "Development");
    add_label(sec, "Create a starter plugin or open your userplugins folder to edit its files.", 14, 0, g_look.muted);
    space(sec, 8);
    quick_actions(sec, {{"cinder-new-plugin", "New Plugin", "File", action(K_NEW_PLUGIN)},
                        {"cinder-dev-folder", "Open Plugins Folder", "Folder", action(K_OPEN, 0, 1)}});
    space(sec, 8);
    add_label(sec, "Open a local plugin on the Plugins tab to manage live reload. Turn off Development mode in General to stop live reload.", 14, 0, g_look.muted);
    add_native_code(sec);
    add_div(root, sec);
}

void build_tabs(DivBuf& root, CinderTab active, CinderTabLayout layout) {
    DivBuf row;
    hrow(row, 8);
    auto tab = [&](CinderTab which, const char* id, const char* title) {
        if (!layout.visible(which)) return;
        const bool current = which == active;
        const char* label = current && g_btn_variant <= 0 ? pooled(std::string(title) + " (selected)") : title;
        add_button(row, id, label, action(K_TAB, 0, (size_t)which), {current ? BV_PRIMARY : BV_SECONDARY, BS_SMALL});
    };
    tab(CinderTab::General, "cinder-tab-general", "General");
    tab(CinderTab::Plugins, "cinder-tab-plugins", "Plugins");
    tab(CinderTab::Themes, "cinder-tab-themes", "Themes");
    tab(CinderTab::Development, "cinder-tab-dev", "Development");
    add_div(root, row);
    space(root, 16);
}

bool build(int page, void* out) {
    read_look(g_app);
    DivBuf root;
    column(root, 0);   // spacing is explicit (space(), divider())
    const CinderTabLayout layout{kThemesTab, g_themes_inline, cinder_dev_mode()};
    const auto active = g_tabs.page(page, layout);
    if (layout.show_tabs(page)) build_tabs(root, active, layout);
    switch (active) {
        case CinderTab::General: build_cinder(root); break;
        case CinderTab::Plugins: build_plugins(root); break;
        case CinderTab::Themes: build_themes(root); break;
        case CinderTab::Development: build_development(root); break;
    }
    fn<DivIntoAny>(F_DIV_INTO_ANY)(out, root.b);
    return true;
}

// A fault inside a builder (a wrong guess about this build) turns the native pages off for the
// rest of the session instead of taking Discord down; the body is then rendered by Phoenix.
#ifndef __APPLE__
// A call of its own: with the page built inside build_guarded, gcc takes the page's locals for the guard's (core/seh.h).
__declspec(noinline) bool build_in_guard(int page, void* out) { return build(page, out); }

bool build_guarded(int page, void* out, DWORD* code) {
    SEH_TRY {
        return build_in_guard(page, out);
    } SEH_EXCEPT(*code = GetExceptionCode(), EXCEPTION_EXECUTE_HANDLER) {
        return false;
    }
    return false;   // not reached; the Linux SEH_EXCEPT is an else-if
}
#else
// macOS: the guard of platform/mac/guard_mac.cpp, armed on Phoenix's UI thread the first time.
bool build_guarded(int page, void* out, int* code) {
    static thread_local bool armed = mac_guard_thread();
    (void)armed;
    bool ok = false;
    if (mac_guarded([&] { ok = build(page, out); })) return ok;
    unsigned long long pc = 0, addr = 0;
    mac_guard_last_fault(code, &pc, &addr);
    vp_log("native page: fault at pc %#llx (image +%#llx), address %#llx", pc,
           pc - (unsigned long long)(uintptr_t)cinder_exe_base(), addr);
    return false;
}
#endif

#ifdef _WIN32
// 0x405 is only accepted with the window's validation token: `cmp rdx, [rcx + disp32]` (48 3B 91)
// followed by `jne` in the GPUI window procedure.
uint32_t find_token_offset(const uint8_t* wndproc) {
    for (int i = 0; i < 0x2000; i++)
        if (wndproc[i] == 0x48 && wndproc[i + 1] == 0x3B && wndproc[i + 2] == 0x91 &&
            wndproc[i + 7] == 0x0F && wndproc[i + 8] == 0x85) {
            uint32_t d;
            memcpy(&d, wndproc + i + 3, 4);
            return d < 0x10000 ? d : 0;
        }
    return 0;
}
#endif

std::atomic<int> g_builds{0};

// The FnMut vtable {drop, size 0x18, align 8, call_once, call_mut} whose call_mut is Discord's
// set_value closure. 2.0.101321 has it at 0x11b56348; otherwise .rdata is scanned for it.
const void* find_set_value_vtable(uint8_t* exe) {
    if (!g_fn[F_SET_VALUE_CALL] || !g_fn[F_UPDATE_ENTITY]) return nullptr;
    const uint64_t call = (uint64_t)g_fn[F_SET_VALUE_CALL];
    auto is_vt = [&](const uint64_t* q) { return q[1] == 0x18 && q[2] == 8 && q[4] == call; };
    const uint64_t* fixed = (const uint64_t*)(exe + 0x11b56348);
#if defined(__APPLE__)
    // macOS: the map has it (ui_field_set_value_vtable, in __DATA_CONST: its pointers are rebased
    // at load, so it is checked by shape instead of by its first bytes).
    (void)fixed;
    const uint64_t* q = (const uint64_t*)cinder_symbol_unchecked("ui_field_set_value_vtable");
    return q && is_vt(q) ? q : nullptr;
#elif !defined(_WIN32)
    (void)fixed;
    // Linux: the patcher finds it (in .data.rel.ro; its pointers are relocated at load) and
    // passes its address as a field; checked here in memory.
    int64_t rva = cinder_field("ui_field_set_value_vtable", -1);
    if (rva <= 0) return nullptr;
    const uint64_t* q = (const uint64_t*)(exe + rva);
    return is_vt(q) ? q : nullptr;
#else
    auto* dos = (IMAGE_DOS_HEADER*)exe;
    auto* nt = (IMAGE_NT_HEADERS64*)(exe + dos->e_lfanew);
    if (0x11b56348 + 0x28 <= nt->OptionalHeader.SizeOfImage && is_vt(fixed)) return fixed;
    auto* sec = IMAGE_FIRST_SECTION(nt);
    for (int i = 0; i < nt->FileHeader.NumberOfSections; i++, sec++) {
        if (memcmp(sec->Name, ".rdata", 6) != 0) continue;
        const uint64_t* q = (const uint64_t*)(exe + sec->VirtualAddress);
        size_t n = sec->Misc.VirtualSize / 8;
        for (size_t k = 0; k + 5 <= n; k++) if (q[k + 4] == call && is_vt(q + k)) return q + k;
    }
    return nullptr;
#endif
}
}  // namespace

bool native_page_window_size(const void* window, float& w, float& h) {
#ifdef _WIN32
    if (!kViewport) return client_size_win(w, h);
#endif
    if (!kViewport || !window) return false;
    SEH_TRY {
        memcpy(&w, (const uint8_t*)window + kViewport, 4);
        memcpy(&h, (const uint8_t*)window + kViewport + 4, 4);
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
    return true;
}

// Switch::label/description where the build inlined them into each caller (2.0.101652): the same
// steps with the inner part's setter (ui_switch_inner_*), which the patcher checked works on the
// 0x1e8-byte inner part at offset 0 of a 0x258-byte Switch.
namespace {
using SwInnerStr = void* (*)(void* out, void* self, SStr* s);
SwInnerStr g_sw_inner_label = nullptr, g_sw_inner_desc = nullptr;

void* sw_set(SwInnerStr inner, void* out, void* self, SStr* s) {
    alignas(16) uint8_t in[0x200], res[0x200];   // kSwitchInner <= 0x200 (native_page_init)
    memcpy(in, self, kSwitchInner);
    inner(res, in, s);
    memcpy(self, res, kSwitchInner);
    memcpy(out, self, kSwitch);
    return out;
}
void* sw_label_inlined(void* out, void* self, SStr* s) { return sw_set(g_sw_inner_label, out, self, s); }
void* sw_desc_inlined(void* out, void* self, SStr* s) { return sw_set(g_sw_inner_desc, out, self, s); }

#if !defined(__APPLE__) && !defined(_M_ARM64)
// Discord's row around a Switch (ui_switch_row) where a build no longer has it (canary 2.0.102219: its
// row takes a finished element): a relative Div as wide as its parent, with the Switch as its only child.
// Discord's row also sets a gap, which does nothing with one child. On Linux each page has the row built in
// since 2.0.102218. Up to 2.0.102204 the row has spacing(12) above and below, too.
DivChild g_child_switch = nullptr;
void* sw_row_built(void* out, void* sw) {
    DivBuf row;
    fn<DivNew>(F_DIV)(row.b, &kLoc);
    if (uint8_t* S = style_of(row)) S[kPosition] = 0;
#ifdef __linux__
    st_box(row, 0, 0, 12, -1);
#endif
    st_width(row, 1.0f, true);
    g_child_switch(out, row.b, sw);
    return out;
}
#endif

#ifndef _WIN32
// Optional: button style fields from the patcher (Linux: phxpatch._lx_button_style, macOS:
// mac_ui_symbols._button_style); plain text buttons without them.
void read_button_styles() {
    int64_t* const style[] = {&g_btn_variant, &g_btn_scale, &g_btn_icon};
    const char* const names[] = {"ui_button_variant", "ui_button_scale", "ui_button_icon"};
    for (int i = 0; i < 3; i++) {
        int64_t v = cinder_field(names[i], -1);
        *style[i] = v > 0 && (size_t)v + 2 <= kButton ? v : -1;
    }
}
#endif

#if !defined(_WIN32) && !defined(__APPLE__)
// Phoenix's Linux build allocates with the C allocator (Rust's dealloc is free(), see
// builtin_symbol in core/vpcore.cpp), so the Rc boxes and option vectors it frees come from it too.
void* lx_alloc(size_t align, size_t size) {
    if (align <= alignof(max_align_t)) return malloc(size);
    void* p = nullptr;
    return posix_memalign(&p, align, size) == 0 ? p : nullptr;
}

// The Linux build keeps only SelectOption::new(value: &str, label: &str); the label Cinder passes
// is a static SharedString, so its text is handed over as a &str (Phoenix copies it).
using SelOptNewStr = void* (*)(void* out, const char* v, size_t vn, const char* l, size_t ln);
SelOptNewStr g_sel_opt_str = nullptr;
void* lx_sel_opt_new(void* out, const char* v, size_t vn, SStr* l) { return g_sel_opt_str(out, v, vn, l->ptr, l->len); }

// Sizes and slots of this build's widgets, read by the patcher ("ui_*" fields). Each must fit the
// buffers above; a slot (Rc pointer + vtable) must lie inside its widget.
bool lx_dims() {
    struct Dim { const char* name; size_t* v; size_t max; };
    const Dim dims[] = {
        {"ui_style_box", &kStyleBox, 0x1000},
        {"ui_switch_size", &kSwitch, sizeof(SwitchBuf)},
        {"ui_switch_inner", &kSwitchInner, 0x200},
        {"ui_switch_slot", &kSwitchSlot, sizeof(SwitchBuf)},
        {"ui_button_size", &kButton, sizeof(ButtonBuf)},
        {"ui_button_slot", &kButtonSlot, sizeof(ButtonBuf)},
        {"ui_select_size", &kSelect, sizeof(SelectBuf)},
        {"ui_select_slot", &kSelectSlot, sizeof(SelectBuf)},
        {"ui_select_option_size", &kSelOpt, 0x1000},
    };
    int64_t eid = cinder_field("ui_element_id", -1);
    kElementId = eid > 0 && eid < 0x1000 ? (size_t)eid : 0;
    read_a11y();
    int64_t vp = cinder_field("ui_window_viewport", -1);
    kViewport = vp > 0 && vp < 0x40000 ? (size_t)vp : 0;
    int64_t sh = cinder_field("ui_scroll_handle", -1);
    kScrollHandle = sh >= 0x200 && sh < 0x1000 && sh % 8 == 0 ? (size_t)sh : 0;
    g_scroll_new = (ScrollNew)cinder_symbol_opt("scroll_handle_new");
    for (const Dim& d : dims) {
        int64_t v = cinder_field(d.name, -1);
        if (v <= 0 || (size_t)v > d.max) {
            if (page_part(d.name) == PagePart::kDropdowns) { no_dropdowns(d.name); continue; }
            vp_log("native page: %s %lld not usable on this build, native pages off", d.name, (long long)v);
            return false;
        }
        *d.v = (size_t)v;
    }
    if (kSwitchInner > kSwitch || kSwitchSlot + 16 > kSwitch || kButtonSlot + 16 > kButton) {
        vp_log("native page: widget sizes and slots disagree, native pages off");
        return false;
    }
    if (kSelectSlot + 16 > kSelect) no_dropdowns("ui_select_slot");
    read_button_styles();
    return true;
}
#endif
}  // namespace

#ifdef _WIN32
// Stand-ins where 2.0.101989 inlined gpui's helpers into every caller. Div::flex / flex_col write
// StyleRefinement's display (+0x277, Flex = 1) and flex_direction (+0x278, Column = 1), the bytes
// their own copies write on 2.0.101321 and 2.0.101652; the patcher checked the StyleRefinement
// layout is unchanged on 2.0.101989 (the same offsets written by every style() caller), and
// alloc_or_oom(align, size) is __rust_alloc(size, align) (field ui_style_box gives the box).
namespace {
using RustAlloc = void* (*)(size_t size, size_t align);
RustAlloc g_rust_alloc = nullptr;
void* win_alloc(size_t align, size_t size) { return size ? g_rust_alloc(size, align) : (void*)align; }
void* div_style_byte(void* out, void* self, size_t off, uint8_t v) {
    memcpy(out, self, kDiv);
    uint8_t* inter = *(uint8_t**)((uint8_t*)out + 8);
    if (uint8_t* S = inter ? *(uint8_t**)(inter + kStyleBox) : nullptr) S[off] = v;
    return out;
}
void* div_flex(void* out, void* self) { return div_style_byte(out, self, 0x277, 1); }
void* div_flex_col(void* out, void* self) { return div_style_byte(out, self, 0x278, 1); }

// The Interactivity layout: the style box and the element id from the map (fields ui_style_box
// and ui_element_id; 0x410 and 0x390 on 2.0.101321 and 2.0.101652, 0x448 and 0x3c8 on
// 2.0.101989). Off the baseline a map without the element id leaves element trees unscrolled (nor
// clipping what they would scroll).
bool win_dims() {
    int64_t box = cinder_field("ui_style_box", 0x410);
    if (box < 0x100 || box >= 0x1000 || box % 8) {
        vp_log("native page: the Div style box is unknown on this build, native pages off");
        return false;
    }
    kStyleBox = (size_t)box;
    // ElementId is 0x20 bytes (Option tag 0xff = None); it must not run into the style box. The
    // patcher finds it on every build checked; without it (0x390 on the baseline only) element
    // trees do not scroll.
    int64_t eid = cinder_field("ui_element_id", 0x390);
    if (eid >= 0x100 && eid < 0x1000 && (eid + 0x20 <= box || eid >= box + 8)) {
        kElementId = (size_t)eid;
    } else {
        kElementId = 0;
        if (eid == kNoField) vp_log("native page: the element id offset is unknown on this build, element trees do not scroll");
        else vp_log("native page: element id offset %#llx not usable (style box %#zx), element trees do not scroll", (long long)eid, kStyleBox);
    }
    read_a11y();
    // Scrollbars, on builds whose map has both. Without them everything scrolls as it did, unseen.
    int64_t sh = cinder_field_opt("ui_scroll_handle", 0);
    g_scroll_new = (ScrollNew)cinder_symbol_opt("scroll_handle_new");
    const bool apart = (sh + 8 <= box || sh >= box + 8) && (sh + 8 <= (int64_t)kElementId || sh >= (int64_t)kElementId + 0x20);
    kScrollHandle = g_scroll_new && sh >= 0x200 && sh < 0x1000 && sh % 8 == 0 && apart ? (size_t)sh : 0;
    if (!kScrollHandle) vp_log("native page: no scroll handle on this build, scrolling boxes have no scrollbar");
    // Widget sizes and callback slots: the patcher reads them off the code (fields ui_*, as on
    // Linux); 2.0.101989's Switch, Button and Select are larger than 2.0.101321's. The defaults
    // above are 2.0.101321's and 2.0.101652's: only there may a field be missing (2.0.101321's
    // Switch and Select have no finder). On any other build a missing field turns the widgets (or
    // only the dropdowns) off, since Phoenix would write a larger widget into a buffer sized by the default.
    const bool defaults_ok = cinder_is_baseline() || strcmp(cinder_build(), "phoenix-2.0.101652") == 0;
    struct Dim { const char* name; size_t* v; size_t max; };
    const Dim dims[] = {
        {"ui_switch_size", &kSwitch, sizeof(SwitchBuf)},
        {"ui_switch_inner", &kSwitchInner, 0x200},
        {"ui_switch_slot", &kSwitchSlot, sizeof(SwitchBuf)},
        {"ui_button_size", &kButton, sizeof(ButtonBuf)},
        {"ui_button_slot", &kButtonSlot, sizeof(ButtonBuf)},
        {"ui_select_size", &kSelect, sizeof(SelectBuf)},
        {"ui_select_slot", &kSelectSlot, sizeof(SelectBuf)},
        {"ui_select_option_size", &kSelOpt, 0x1000},
    };
    for (const Dim& d : dims) {
        int64_t v = cinder_field_opt(d.name, 0);
        if (!v) {   // not in the map: the default, on the builds it is right for
            if (defaults_ok) continue;
            v = -1;
        }
        if (v < 0 || (size_t)v > d.max) {
            if (page_part(d.name) == PagePart::kDropdowns) { no_dropdowns(d.name); continue; }
            vp_log("native page: %s %lld not usable on this build, settings pages and plugin modals off", d.name, (long long)v);
            g_widgets = false;
            continue;
        }
        *d.v = (size_t)v;
    }
    if (kSwitchInner > kSwitch || kSwitchSlot + 16 > kSwitch || kButtonSlot + 16 > kButton) {
        vp_log("native page: widget sizes and slots disagree, settings pages and plugin modals off");
        g_widgets = false;
    }
    if (kSelectSlot + 16 > kSelect) no_dropdowns("ui_select_slot");
    vp_log("native page: widgets Switch %#zx (inner %#zx, slot %#zx), Button %#zx (slot %#zx), Select %#zx (slot %#zx, option %#zx)",
           kSwitch, kSwitchInner, kSwitchSlot, kButton, kButtonSlot, kSelect, kSelectSlot, kSelOpt);
    return true;
}
}  // namespace
#endif

// Each function is taken from vp-symbols.json ("ui_<name>", found by the patcher for this build);
// Cinder's stand-ins fill the few a build inlines or does not have.
#ifndef __APPLE__
bool native_page_init(uint8_t* exe) {
    if (g_ready) return true;   // settings_entry and ui_inject both ask
#ifndef _WIN32
    if (!lx_dims()) return false;
#else
    if (!win_dims()) return false;
#endif
    int from_map = 0;
#if defined(_M_ARM64)
    // The thunks (abi_arm64.cpp, 64 for all of Cinder) are taken only after the loop, once every
    // function the pages need is known to be there: a map with gaps gives up here without using any.
    bool thunk[F_COUNT] = {};
#endif
    for (int i = 0; i < F_COUNT; i++) {
        char sym[64];
        snprintf(sym, sizeof sym, "ui_%s", kFns[i]);
        uint8_t* p = cinder_symbol_opt(sym);
        const bool phoenix = p != nullptr;   // Phoenix's own function (not a stand-in of Cinder's)
        if (p) {
            from_map++;
#ifndef _WIN32
        } else if (i == F_ALLOC) {
            p = (uint8_t*)&lx_alloc;
        } else if (i == F_SEL_OPT_NEW && (g_sel_opt_str = (SelOptNewStr)cinder_symbol_opt("ui_select_option_new_str"))) {
            p = (uint8_t*)&lx_sel_opt_new;
        } else if (i == F_SW_ROW && (g_child_switch = (DivChild)cinder_symbol_opt("ui_child_switch"))) {
            p = (uint8_t*)&sw_row_built;
        } else if (i == F_WNDPROC) {
            // No window procedure on Linux; redraws come from Phoenix's own refreshes.
#else
        } else if (i == F_FLEX) {
            p = (uint8_t*)&div_flex;
        } else if (i == F_FLEX_COL) {
            p = (uint8_t*)&div_flex_col;
        } else if (i == F_ALLOC && (g_rust_alloc = (RustAlloc)cinder_symbol_opt("rust_alloc"))) {
            p = (uint8_t*)&win_alloc;
#if !defined(_M_ARM64)
        } else if (i == F_SW_ROW && (g_child_switch = (DivChild)cinder_symbol_opt("ui_child_switch"))) {
            p = (uint8_t*)&sw_row_built;
#endif
#if defined(_M_ARM64)
        } else if (i == F_WNDPROC) {
            // Only the x64 baseline reads the redraw token off it; on ARM64 the redraws need the
            // map's fields (ui_redraw_msg, ui_redraw_token) and the pages work without them.
#endif
#endif
        } else if (i == F_SW_LABEL && (g_sw_inner_label = (SwInnerStr)cinder_symbol_opt("ui_switch_inner_label"))) {
            p = (uint8_t*)&sw_label_inlined;   // (ARM64: its thunk comes after the loop)
        } else if (i == F_SW_DESC && (g_sw_inner_desc = (SwInnerStr)cinder_symbol_opt("ui_switch_inner_description"))) {
            p = (uint8_t*)&sw_desc_inlined;
        } else if (i == F_SPACING) {
            vp_log("native page: spacing not found, using 4px steps, and Cinder's parts don't follow the zoom");
        } else if (i == F_DEFERRED_ANY) {
            vp_log("native page: deferred not found, zIndex ignored");
        } else if (i == F_UPDATE_ENTITY || i == F_SET_VALUE_CALL) {
            vp_log("native page: %s not found, text options read-only", kFns[i]);
        } else if (i == F_FIELD_NEW || i == F_FIELD_TEXT || i == F_INPUT_NEW || i == F_INPUT_PLACEHOLDER ||
                   i == F_CHILD_INPUT || i == F_ENTITY_GET) {
            vp_log("native page: %s not found, no text fields (search, text options)", kFns[i]);
        } else if (page_part(kFns[i]) == PagePart::kDropdowns) {
            no_dropdowns(kFns[i]);
#ifdef _WIN32
        } else if (page_part(kFns[i]) == PagePart::kWidgets) {
            // Widgets: only the settings pages and plugin modals use them; plugin elements go on.
            if (g_widgets) vp_log("native page: %s not found on this build, settings pages and plugin modals off", kFns[i]);
            g_widgets = false;
#endif
        } else {
            vp_log("native page: %s not found on this build, native pages off", kFns[i]);
#if defined(_M_ARM64)
            g_sw_inner_label = g_sw_inner_desc = nullptr;   // not thunked yet: never to be called as they are
            for (int k = 0; k < i; k++) g_fn[k] = nullptr;
#endif
            return false;
        }
#if defined(_M_ARM64)
        // Windows ARM64: Phoenix's functions return their value through x8 (as on macOS), the calls
        // here pass the out pointer first: a thunk in between. Not for the ones that return a plain
        // value (C ABI), nor the window procedure, which is only read.
        const bool c_abi = i == F_SPACING || i == F_ENTITY_GET || i == F_UPDATE_ENTITY || i == F_SET_VALUE_CALL ||
                           i == F_ALLOC || i == F_WNDPROC;
        thunk[i] = phoenix && !c_abi;
#else
        (void)phoenix;
#endif
        g_fn[i] = p;
    }
#if defined(_M_ARM64)
    {
        int want = (g_sw_inner_label ? 1 : 0) + (g_sw_inner_desc ? 1 : 0);
        for (int i = 0; i < F_COUNT; i++) want += thunk[i];
        const int left = arm64_sret_thunks_left();
        bool ok = want <= left;
        if (!ok) vp_log("native page: %d call thunks needed, %d left, native pages off", want, left);
        for (int i = 0; ok && i < F_COUNT; i++)
            if (thunk[i]) ok = (g_fn[i] = (uint8_t*)arm64_sret_thunk(g_fn[i])) != nullptr;
        if (ok && g_sw_inner_label) ok = (g_sw_inner_label = (SwInnerStr)arm64_sret_thunk((void*)g_sw_inner_label)) != nullptr;
        if (ok && g_sw_inner_desc) ok = (g_sw_inner_desc = (SwInnerStr)arm64_sret_thunk((void*)g_sw_inner_desc)) != nullptr;
        if (!ok) {
            if (want <= left) vp_log("native page: out of call thunks, native pages off");   // taken meanwhile
            for (int i = 0; i < F_COUNT; i++) g_fn[i] = nullptr;
            g_sw_inner_label = g_sw_inner_desc = nullptr;
            return false;
        }
    }
#endif
    vp_log("native page: %d of %d functions from the symbol map", from_map, (int)F_COUNT);
    g_text_fields = g_fn[F_FIELD_NEW] && g_fn[F_FIELD_TEXT] && g_fn[F_INPUT_NEW] && g_fn[F_INPUT_PLACEHOLDER] &&
                    g_fn[F_CHILD_INPUT] && g_fn[F_ENTITY_GET];
#ifdef _WIN32
    // TextInput is opaque here (InputBuf holds it); the finders prove where TextInput::new puts
    // the entity and the placeholder for each size they write. 0x310 when the map has no field
    // (maps made before the field existed); 0x328 on canary 2.0.102155 (grown at the end).
    if (g_text_fields) {
#if defined(_M_ARM64)
        int64_t ti = cinder_field_opt("ui_text_input_size", -1);   // no older maps here: the field or nothing
#else
        int64_t ti = cinder_field_opt("ui_text_input_size", (int64_t)kInput);
#endif
        if (!text_input_size_ok(ti)) {
            vp_log("native page: TextInput is %#llx bytes on this build, a size not proven, no text fields",
                   (unsigned long long)ti);
            g_text_fields = false;
        }
    }
#else
    if (const int64_t ti = cinder_field("ui_text_input_size", -1); g_text_fields && !text_input_size_ok(ti)) {
        vp_log("native page: TextInput is %#llx bytes on this build, a size not proven, no text fields", (unsigned long long)ti);
        g_text_fields = false;
    }
#endif
    g_set_value_vtable = find_set_value_vtable(exe);
    if (!g_set_value_vtable) vp_log("native page: set_value closure vtable not found, text options read-only");
#ifdef _WIN32
    if (g_widgets) probe_button_styles();
#endif
#ifdef _WIN32
    // The patcher reads both off the window procedure (fields ui_redraw_msg, ui_redraw_token).
    // Without them only the baseline is scanned here: posting a WM_USER message GPUI numbers
    // differently could do something else to the window, so other builds then get no redraws
    // (a scrolled modal body moves on the next frame Phoenix draws anyway).
    int64_t msg = cinder_field_opt("ui_redraw_msg", -1), tok = cinder_field_opt("ui_redraw_token", -1);
    if (msg > 0x400 && msg <= 0x414 && tok >= 0x1000 && tok < 0x10000) {
        g_redraw_msg = (uint32_t)msg;
        g_token_off = (uint32_t)tok;
    } else if (cinder_is_baseline()) {
        g_token_off = g_fn[F_WNDPROC] ? find_token_offset((const uint8_t*)g_fn[F_WNDPROC]) : 0;
    } else {
        g_token_off = 0;
        vp_log("native page: the window redraw message is unknown on this build, scrolled modals redraw late");
    }
    g_redraw_ready.store(true, std::memory_order_release);
    vp_log("native page: ready (redraw message %#x, token at +%#x)", g_redraw_msg, g_token_off);
#else
    vp_log("native page: ready");   // Linux redraws through modal_redraw_request
#endif
    user_look_init(fn<Alloc>(F_ALLOC));
    plat::start_thread(512 << 10, notif_preload);
    g_ui_spacing = (Spacing)g_fn[F_SPACING];
    g_ready = true;
    return true;
}
#else
// macOS: every function from the map (no fixed table). Phoenix's functions that return through
// x8 get a thunk that takes the out pointer as the first argument, so every call above keeps the
// Windows shape (see platform/mac/native_page_mac.cpp). C-ABI ones are called directly.
bool native_page_init(uint8_t* exe) {
    int from_map = 0;
    for (int i = 0; i < F_COUNT; i++) {
        if (i == F_WNDPROC) continue;   // no window procedure on macOS: redraws go through App::notify
        if (i == F_ALLOC) {             // __rust_alloc(size, align), wrapped into alloc_or_oom's shape
            if (!mac_alloc_init(cinder_symbol_opt("rust_alloc"))) {
                vp_log("native page: rust_alloc not found on this build, native pages off");
                return false;
            }
            g_fn[i] = (void*)&mac_alloc;
            from_map++;
            continue;
        }
        char sym[64];
        snprintf(sym, sizeof sym, "ui_%s", kFns[i]);
        uint8_t* p = cinder_symbol_opt(sym);
        if (p) {
            from_map++;
        } else if (i == F_SW_LABEL && (p = cinder_symbol_opt("ui_switch_inner_label"))) {
            g_sw_inner_label = (SwInnerStr)mac_sret_thunk(p);
            if (!g_sw_inner_label) return false;
            g_fn[i] = (void*)&sw_label_inlined;
            continue;
        } else if (i == F_SW_DESC && (p = cinder_symbol_opt("ui_switch_inner_description"))) {
            g_sw_inner_desc = (SwInnerStr)mac_sret_thunk(p);
            if (!g_sw_inner_desc) return false;
            g_fn[i] = (void*)&sw_desc_inlined;
            continue;
        } else if (i == F_SPACING) {
            vp_log("native page: spacing not found, using 4px steps, and Cinder's parts don't follow the zoom");
            continue;
        } else if (i == F_DEFERRED_ANY) {
            vp_log("native page: deferred not found, zIndex ignored");
            continue;
        } else if (i == F_UPDATE_ENTITY || i == F_SET_VALUE_CALL) {
            vp_log("native page: %s not found, text options read-only", kFns[i]);
            continue;
        } else if (i == F_FIELD_NEW || i == F_FIELD_TEXT || i == F_INPUT_NEW || i == F_INPUT_PLACEHOLDER ||
                   i == F_CHILD_INPUT || i == F_ENTITY_GET) {
            vp_log("native page: %s not found, no text fields (search, text options)", kFns[i]);
            continue;
        } else if (page_part(kFns[i]) == PagePart::kDropdowns) {
            no_dropdowns(kFns[i]);
            continue;
        } else {
            vp_log("native page: %s not found on this build, native pages off", kFns[i]);
            return false;
        }
        bool c_abi = i == F_SPACING || i == F_ENTITY_GET || i == F_UPDATE_ENTITY || i == F_SET_VALUE_CALL;
        g_fn[i] = c_abi ? (void*)p : mac_sret_thunk(p);
        if (!g_fn[i]) { vp_log("native page: out of call thunks, native pages off"); return false; }
    }
    vp_log("native page: %d of %d functions from the symbol map", from_map, (int)F_COUNT - 1);
    g_text_fields = g_fn[F_FIELD_NEW] && g_fn[F_FIELD_TEXT] && g_fn[F_INPUT_NEW] && g_fn[F_INPUT_PLACEHOLDER] &&
                    g_fn[F_CHILD_INPUT] && g_fn[F_ENTITY_GET];
    g_set_value_vtable = find_set_value_vtable(exe);
    if (!g_set_value_vtable) vp_log("native page: set_value closure vtable not found, text options read-only");
    read_button_styles();
    if (!button_styles()) vp_log("native page: button style fields not in the map, text buttons");
    vp_log("native page: ready (redraw %s)", mac_redraw_init() ? "through App::notify" : "off: ui_app_notify not found");
    plat::start_thread(512 << 10, notif_preload);
    g_ui_spacing = (Spacing)g_fn[F_SPACING];
    g_ready = true;
    return true;
}
#endif

bool native_page_ready() { return g_ready; }
bool native_page_widgets() { return g_ready && g_widgets; }

void native_page_set_themes_inline(bool inline_) { g_themes_inline = inline_; }
void native_page_set_staff_visible(bool visible) { g_staff_visible = visible; }

// Wraps an element in a vertical flex div (no gap): `decorate` gets the div before the element
// is added (e.g. to add a listener). `any` (an AnyElement) is replaced by the wrapper. UI thread,
// inside a render. The caller guards against faults.
bool native_page_wrap(void* any, void (*decorate)(uint8_t* div, void* ctx), void* ctx) {
    if (!g_ready || !any) return false;
    DivBuf d, t;
    column(d, 0);
    if (decorate) decorate(d.b, ctx);
    fn<DivChild>(F_CHILD_ANY)(t.b, d.b, any);
    fn<DivIntoAny>(F_DIV_INTO_ANY)(any, t.b);
    return true;
}

void native_hsla(uint8_t* p, uint32_t rgba) { put_hsla(p, rgba); }
uint8_t* native_div_background_at(uint8_t* div) {
    uint8_t* inter = g_ready && div ? *(uint8_t**)(div + 8) : nullptr;
    uint8_t* S = inter ? *(uint8_t**)(inter + kStyleBox) : nullptr;
    return S ? S + kBackground : nullptr;
}
bool native_div_background(uint8_t* div, uint32_t rgba) {
    uint8_t* inter = g_ready && div ? *(uint8_t**)(div + 8) : nullptr;
    uint8_t* S = inter ? *(uint8_t**)(inter + kStyleBox) : nullptr;
    if (!S) return false;
    memset(S + kBackground, 0, 0x48);   // Solid, sRGB, then the colour
    put_hsla(S + kBackground + 8, rgba);
    return true;
}

// Like native_page_wrap, for an element that is absolutely positioned (a plain wrapper would lay
// out at 0 x 0 and the element be placed against it): the wrapper is absolute too, at the bottom of
// the same parent, full width and `height` tall. `decorate` gets an overlay over the element (also
// absolute, inset 0) rather than the wrapper: painted after the element, its hitbox is the topmost
// one there, so it is "hovered" whenever the element is visible under the mouse (it does not
// occlude, so the element keeps its own hover and clicks), and not under a modal or popout.
// StyleRefinement on 2.0.101321 (see tree_style): position Option<Position> at 0x275 (Relative 0,
// Absolute 1, None 2), inset Edges<Option<Length>> at 0x1c8 (top, right, bottom, left; {u32 tag,
// f32}, tag 0 = px, 0xfffffffe = None), height at 0x1f0.
// Replaces one of Phoenix's Divs (kDiv bytes, in place) with a column holding it, so more can go
// under it with native_div_append. kDiv is checked by the caller against the build's size.
size_t native_div_bytes() { return kDiv; }
bool native_div_wrap_column(void* div) {
    if (!g_ready || !div) return false;
    DivBuf col, t;
    column(col, 0);
    fn<DivChild>(F_CHILD_DIV)(t.b, col.b, div);
    memcpy(div, t.b, kDiv);
    return true;
}

// Appends an AnyElement to a Div of Phoenix's in place (one a hooked builder call returned).
bool native_div_append(void* div, void* any) {
    if (!g_ready || !div || !any) return false;
    DivBuf t;
    fn<DivChild>(F_CHILD_ANY)(t.b, div, any);
    memcpy(div, t.b, kDiv);
    return true;
}

// Adds an empty layer to a Div of Phoenix's in place: full width, `height` tall, at the Div's bottom.
// It is absolutely positioned, so nothing in the Div moves, and does not occlude, so what is under
// it keeps its hover and clicks. `decorate` gets the layer. False: the Div is unchanged.
bool native_div_overlay_bottom(void* div, float height, void (*decorate)(uint8_t* div, void* ctx), void* ctx) {
    if (!g_ready || !div || !decorate) return false;
    DivBuf o, t;
    column(o, 0);
    uint8_t* S = style_of(o);
    if (!S) return false;
    S[kPosition] = 1;
    for (int e = 1; e < 4; e++) put_len(S + kInset + 8 * e, 0, 0.0f);   // right, bottom, left
    put_px(S + kHeight, height);
    decorate(o.b, ctx);
    fn<DivChild>(F_CHILD_DIV)(t.b, div, o.b);
    memcpy(div, t.b, kDiv);
    return true;
}

bool native_page_wrap_bottom(void* any, float height, void (*decorate)(uint8_t* div, void* ctx), void* ctx) {
    if (!g_ready || !any) return false;
    DivBuf d, t;
    column(d, 0);
    uint8_t* inter = *(uint8_t**)(d.b + 8);
    uint8_t* S = inter ? *(uint8_t**)(inter + kStyleBox) : nullptr;
    if (!S) return false;
    auto len = [&](size_t off, float v) { uint32_t tag = 0; memcpy(S + off, &tag, 4); memcpy(S + off + 4, &v, 4); };
    S[0x275] = 1;
    len(0x1c8 + 8, 0);    // right
    len(0x1c8 + 16, 0);   // bottom
    len(0x1c8 + 24, 0);   // left
    len(0x1f0, height * ui_scale());
    fn<DivChild>(F_CHILD_ANY)(t.b, d.b, any);
    if (decorate) {
        DivBuf o;
        column(o, 0);
        uint8_t* oi = *(uint8_t**)(o.b + 8);
        uint8_t* O = oi ? *(uint8_t**)(oi + kStyleBox) : nullptr;
        if (O) {
            S = O;
            S[0x275] = 1;
            for (int e = 0; e < 4; e++) len(0x1c8 + 8 * e, 0);
            decorate(o.b, ctx);
            add_div(t, o);
        }
    }
    fn<DivIntoAny>(F_DIV_INTO_ANY)(any, t.b);
    return true;
}

// Like native_page_wrap (the element stays in the flow, in a plain column the size of its content),
// plus a marker: a Div absolutely positioned at the wrapper's top left (inset top 0, left 0),
// exactly `size` x `size`, added after the element. Absolute, it takes no place in the layout, and
// its explicit size makes its hitbox a known one; it does not occlude, so the element keeps its own
// hover and clicks. `decorate` gets the marker.
int native_page_wrap_marker(void* any, float size, void (*decorate)(uint8_t* div, void* ctx), void* ctx) {
    if (!g_ready || !any || !decorate) return 0;
    DivBuf d, t, o;
    column(o, 0);
    uint8_t* oi = *(uint8_t**)(o.b + 8);
    uint8_t* S = oi ? *(uint8_t**)(oi + kStyleBox) : nullptr;
    // Before `any` is taken. `o` is left to leak (a Div has no drop here): -1 so the caller stops.
    if (!S) return -1;
    column(d, 0);
    fn<DivChild>(F_CHILD_ANY)(t.b, d.b, any);
    auto len = [&](size_t off, float v) { uint32_t tag = 0; memcpy(S + off, &tag, 4); memcpy(S + off + 4, &v, 4); };
    S[kPosition] = 1;
    len(kInset, 0);        // top
    len(kInset + 24, 0);   // left
    len(kWidth, size);
    len(kHeight, size);
    decorate(o.b, ctx);
    add_div(t, o);
    fn<DivIntoAny>(F_DIV_INTO_ANY)(any, t.b);
    return 1;
}

// A layer ("layer" in a node's style: gpui's deferred) can be drawn over what clips its parent.
// Whether a <textarea> gets a box of several lines here.
bool native_tree_large_text() {
#ifdef _WIN32
    return g_text_fields && text_area();
#else
    return false;
#endif
}

bool native_page_layers() { return g_ready && g_fn[F_DEFERRED_ANY] != nullptr; }

// Phoenix's global allocator (memory Phoenix frees with its own dealloc). nullptr if not ready.
void* native_alloc(size_t align, size_t size) {
    if (!g_ready) return nullptr;
    return fn<Alloc>(F_ALLOC)(align, size);
}

bool native_page_build(int page, void* out, void* window, void* cx) {
    if (!g_ready || !g_widgets || !cx) return false;
    g_app = *(void**)cx;
    g_window = window;
#ifdef __APPLE__
    mac_redraw_note_view(cx);   // the view this body belongs to: App::notify on it redraws the page
    int code = 0;
#else
    modal_capture(window, g_app);
#ifdef __linux__
    modal_redraw_note_view(cx);   // the view this body belongs to: App::notify on it redraws the page
#endif
    DWORD code = 0;
#endif
    bool ok = build_guarded(page, out, &code);
    int n = ++g_builds;
    if (!ok) {
        g_ready = false;
#ifdef __APPLE__
        vp_log("native page: building page %d faulted (exception %d), native pages off", page, code);
#else
        vp_log("native page: building page %d faulted (%#lx), native pages off", page, (unsigned long)code);
#endif
    } else if (n <= 3 || n % 100 == 0) {
        vp_log("native page: built page %d (#%d)", page, n);
    }
    return ok;
}

namespace {
bool build_modal(const std::string& key, void* out) {
    bool notifs = key == kNotifModal, logs = key == kLogsModal, help = key == kHelpModal;
    size_t credit = kCreditCount;
    if (key.compare(0, sizeof kCreditPrefix - 1, kCreditPrefix) == 0) credit = (size_t)atoi(key.c_str() + sizeof kCreditPrefix - 1);
    if (notifs || logs || help || credit < kCreditCount) {
        read_look(g_app);
        DivBuf root;
        if (notifs) notif_modal(root);
        else if (logs) logs_modal(root);
        else if (help) help_modal(root);
        else credit_modal(root, credit);
        fn<DivIntoAny>(F_DIV_INTO_ANY)(out, root.b);
        return true;
    }
    if (key.compare(0, 7, "plugin:") != 0) return false;
    const auto& ps = cinder_plugins();
    for (size_t i = 0; i < ps.size(); i++) {
        if (ps[i].gone || key.compare(7, std::string::npos, ps[i].name) != 0) continue;
        read_look(g_app);
        DivBuf root;
        plugin_modal(root, ps[i], i);
        fn<DivIntoAny>(F_DIV_INTO_ANY)(out, root.b);
        return true;
    }
    return false;
}
bool build_modal_guarded(const std::string& key, void* out, DWORD* code) {
    SEH_TRY {
        return build_modal(key, out);
    } SEH_EXCEPT(*code = GetExceptionCode(), EXCEPTION_EXECUTE_HANDLER) {
        return false;
    }
    return false;   // not reached; the Linux SEH_EXCEPT is an else-if
}
}  // namespace

// JS (Settings' showNotification, @api/Notifications): a notification for the Notification Log,
// {title, body, timestamp} as JSON; the log keeps the newest `limit`.
void cinder_notif_log_add(const std::string& json, int limit) {
    nlohmann::json e = nlohmann::json::parse(json, nullptr, false);
    if (!e.is_object()) return;
    NotifEntry n;
    if (e.contains("title") && e["title"].is_string()) n.title = e["title"].get<std::string>();
    if (e.contains("body") && e["body"].is_string()) n.body = e["body"].get<std::string>();
    n.ts = e.contains("timestamp") && e["timestamp"].is_number() ? e["timestamp"].get<int64_t>() : (int64_t)time(nullptr) * 1000;
    {
        std::lock_guard<std::mutex> lk(g_notif_mu);
        notif_load_locked();
        n.id = g_notif_next++;
        g_notifs.push_front(std::move(n));
        size_t max = (size_t)(std::max)(0, limit);
        while (g_notifs.size() > max) g_notifs.pop_back();
        notif_save_locked();
    }
    native_page_request_page_redraw();
}
// The log as Vencord's getNotificationLog returns it (newest first).
std::string cinder_notif_log_json() {
    std::lock_guard<std::mutex> lk(g_notif_mu);
    notif_load_locked();
    return notif_json_locked().dump(-1, ' ', false, nlohmann::json::error_handler_t::replace);
}

// A press or hover on one of the settings pages' own text links (ui/ui_inject.cpp, macOS
// platform/mac/ui_inject_mac.cpp, before JS sees it): true when the id was Cinder's.
bool native_page_press(uint64_t id, int button) {
    if ((id & kPressMask) != kPressTag) return false;
    const uint64_t link = id & ~kPressMask;
    if (button != 0) return true;
    if (slider_track::is(link)) {
        g_drag = link >> 8;
        set_from_track(link);
        return true;
    }
    if (is_author_link(link)) open_author(author_link_plugin(link), author_link_author(link));
    else open_credit((size_t)link);
    return true;
}
bool native_page_hover(uint64_t id, bool on) {
    if ((id & kPressMask) != kPressTag) return false;
    int64_t i = (int64_t)(id & ~kPressMask);
    if (slider_track::is((uint64_t)i)) {
        if (on && g_drag == (uint64_t)i >> 8) {
            if (mouse_down()) set_from_track((uint64_t)i);
            else g_drag = 0;
        }
        return true;
    }
    int64_t cur = g_link_hover.load();
    if (on) g_link_hover = i;
    else if (cur == i) g_link_hover = -1;
    if (g_link_hover.load() != cur) native_page_request_page_redraw();
    return true;
}

// A native modal body for key (ui/modal.cpp's render): "plugin:<name>" is that plugin's settings.
bool native_page_build_modal(const std::string& key, void* out, void* window, void* app) {
    if (!g_ready || !g_widgets || !app || !window) return false;
    g_app = app;
    g_window = window;
    DWORD code = 0;
    bool ok = build_modal_guarded(key, out, &code);
    if (!ok && code) {
        g_ready = false;
        vp_log("native page: building modal %s faulted (%#lx), native pages off", key.c_str(), (unsigned long)code);
    }
    return ok;
}

// The scrolling boxes of plugins' windows (build_tree), by window and the box's id. Their ids are new each time a window
// opens (js/cinder/ui.js), so a closed window's handles are kept for the next boxes instead of piling up.
struct TreeScrolls { uint64_t build = 0; std::unordered_map<std::string, ScrollState> boxes; };
static std::unordered_map<std::string, TreeScrolls> g_tree_scrolls;
static TreeScrolls* g_tree_window_scrolls = nullptr;   // of the window being built, null: not a window
static std::vector<uint8_t*> g_spare_scrolls;

// Only Cinder holds the handle and its offset: no element of an earlier frame does.
static bool scroll_unused(const uint8_t* h) {
    const int64_t* off = *(const int64_t* const*)(h + 0x40);
    return *(const int64_t*)h == 1 && *(const int64_t*)(h + 0x10) == 0 && off && off[0] == 1 && off[2] == 0;
}

void native_tree_set_window(const std::string* key) {
    g_tree_window_scrolls = key && kScrollHandle && g_scroll_new ? &g_tree_scrolls[*key] : nullptr;
    if (g_tree_window_scrolls) g_tree_window_scrolls->build++;
}

// The state of the box with this id, null: it gets no scrollbar.
static ScrollState* tree_scroll(const std::string& sid) {
    if (!g_tree_window_scrolls || sid.empty() || sid.size() >= 0x18) return nullptr;   // longer: tree_style gives it no id
    const uint64_t build = g_tree_window_scrolls->build;
    ScrollState& s = g_tree_window_scrolls->boxes[sid];
    if (s.seen == build) return nullptr;   // the same id twice in one window: they'd scroll together
    if (!s.h)
        if (auto it = std::find_if(g_spare_scrolls.begin(), g_spare_scrolls.end(), scroll_unused); it != g_spare_scrolls.end()) {
            s.h = *it;
            g_spare_scrolls.erase(it);
            memset(s.h + 0x50, 0, 0x18);   // bounds and max offset
            scroll_to_top(s.h);
        }
    if (!scroll_handle(s)) return nullptr;
    // It wasn't in the window's last build (another tab): it begins at the top again, as gpui has it for boxes of its own.
    if (s.seen && s.seen + 1 != build) scroll_to_top(s.h);
    s.seen = build;
    return &s;
}

static void tree_scrolls_closed(const std::string& key) {
    auto it = g_tree_scrolls.find(key);
    if (it == g_tree_scrolls.end()) return;
    for (auto& [sid, s] : it->second.boxes)
        if (s.h) g_spare_scrolls.push_back(s.h);
    g_tree_scrolls.erase(it);
}

// UI thread, each frame while a modal is open: whether a Cinder modal's scrollbar is out of date
// (scrolled, or resized since it was built). Phoenix's settings views are cached and do not
// repaint on a scroll by themselves, so the caller then refreshes the windows.
bool native_page_modal_scroll_stale() {
    if (!g_ready) return false;
    SEH_TRY {
        bool stale = false;   // inside the guard (core/seh.h): not valid after a fault
        auto look = [&stale](ScrollState& s) {
            float v[3];
            if (s.live && scroll_read(s.h, v) &&
                (std::fabs(v[0] - s.built[0]) > 0.25f || std::fabs(v[1] - s.built[1]) > 0.25f ||
                 std::fabs(v[2] - s.built[2]) > 0.25f)) {
                memcpy(s.built, v, sizeof v);   // one refresh per change, even if a rebuild is skipped
                stale = true;
            }
        };
        for (auto& [k, s] : g_scrolls) look(s);
        for (auto& [k, w] : g_tree_scrolls)
            for (auto& [sid, s] : w.boxes)
                if (s.seen == w.build) look(s);
        return stale;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

// Phoenix closed the modal of key (backdrop click, Escape, or Cinder's close).
void native_page_modal_closed(const std::string& key) {
    tree_scrolls_closed(key);
    if (key.starts_with(kCreditPrefix)) return;   // credits stay ready between visits
    if (key == kNotifModal || key == kLogsModal || key == kHelpModal) {   // reopens at the top (the logs then scroll to the end)
        if (auto it = g_scrolls.find(key); it != g_scrolls.end() && it->second.h) {
            it->second.live = false;
            scroll_to_top(it->second.h);
        }
        return;
    }
    const auto& ps = cinder_plugins();
    for (size_t i = 0; i < ps.size(); i++) {
        if (key != modal_key(ps[i])) continue;
        if (auto it = g_scrolls.find(key); it != g_scrolls.end() && it->second.h) {
            ScrollState& s = it->second;
            s.live = false;
            scroll_to_top(s.h);   // reopens at the top
        }
        bool was;
        {
            std::lock_guard<std::mutex> lk(g_expand_mu);
            was = g_pages.dismiss_modal(i);
        }
        if (was && g_expand_cb) g_expand_cb(ps[i].name, false);
    }
}

#ifdef _WIN32
static BOOL CALLBACK redraw_one(HWND h, LPARAM) {
    DWORD pid = 0;
    GetWindowThreadProcessId(h, &pid);
    if (pid != GetCurrentProcessId()) return TRUE;
    wchar_t cls[32];
    if (!GetClassNameW(h, cls, 32) || wcscmp(cls, L"Zed::Window") != 0) return TRUE;
    SEH_TRY {
        uintptr_t p = (uintptr_t)GetWindowLongPtrW(h, GWLP_USERDATA);
        if (!p) return TRUE;
        uintptr_t rc = *(uintptr_t*)p;
        if (!rc || rc == ~(uintptr_t)0 || *(size_t*)rc == 0) return TRUE;
        PostMessageW(h, g_redraw_msg, (WPARAM)*(uint64_t*)(rc + g_token_off), 0);
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {}
    return TRUE;
}

#endif

#ifndef __APPLE__   // macOS: platform/mac/native_page_mac.cpp
void native_page_request_redraw() {
#ifdef __linux__
    modal_redraw_request();   // forced frames, and a notify of the view Cinder draws in
#else
    if (!g_redraw_ready.load(std::memory_order_acquire) || !g_token_off) return;
    EnumWindows(redraw_one, 0);
#endif
}
#endif
void native_page_request_page_redraw() {
#ifdef __linux__
    modal_redraw_page();
#else
    native_page_request_redraw();
#endif
}

// ------------------------------------------------------------------ element trees
// Plugin elements in Phoenix's UI (ui/ui_inject.cpp): a description made by js/cinder/ui.js,
//   {"t":"div","dir":"row"|"col","st":{...},"click":id,"c":[...]} or {"t":"text","s":"...","st":{...}}
// built from the same Div functions as the pages.
namespace {

// Texts that are never freed: what Discord's own avatars and styled names in an element tree show (ui/user_look.h), and long
// texts on a build where SmolStr::new wasn't found. "" for a new one that there is no room for.
TextPool g_tree_texts{16 << 20};
const char* tree_kept(const std::string& s) {
    if (const char* p = g_tree_texts.get(s)) return p;
    static bool said = false;
    if (!said) vp_log("native page: plugins have shown so many different texts that new ones stay empty until Discord is restarted");
    said = true;
    return "";
}

// A plugin's text, for one element: made by Phoenix's own SmolStr::new and Phoenix's from then on. Up to 23
// bytes are inside it, a longer one is counted memory that goes with the last element or line layout that shows
// it, so a plugin can show another text every second for days. Call it only where the text is handed over at
// once: one that isn't is never freed.
SStr tree_text(const std::string& s) {
    const char* p = s.c_str();
    const size_t n = strlen(p);
    SStr t{};
    if (cinder_smolstr_make(&t, p, n)) return t;
    if (n < 0x18) {   // inside, as in the element ids below
        t.tag = (uint8_t)n;
        memcpy((char*)&t + 1, p, n);
        return t;
    }
    const char* kept = tree_kept(s);
    return *kept ? sstr(kept) : t;   // no room for it: none at all, which spoken_as tells from a text
}

// What a screen reader is told about an element that is clicked: its role (above) and its name; without a name the text in
// it counts. Phoenix makes an accessibility node only of an element with an id, which has to be this
// one's among those of its view, at most 23 bytes. Only over the "none" a new Div has there.
void spoken_as(DivBuf& d, uint8_t role, const std::string& eid, const std::string& label) {
    uint8_t* inter = *(uint8_t**)(d.b + 8);
    if (!kA11yRole || !inter || inter[kA11yRole] != 0xff || inter[kA11yLabel] != 0xff || eid.empty() || eid.size() >= 0x18) return;
    if (inter[kElementId] == 0xff) {
        memset(inter + kElementId, 0, 0x20);
        inter[kElementId] = 2;   // ElementId::Name, an inline SmolStr
        inter[kElementId + 8] = (uint8_t)eid.size();
        memcpy(inter + kElementId + 9, eid.data(), eid.size());
    }
    inter[kA11yRole] = role;
    const SStr l = tree_text(label);
    if (!l.tag) return;   // none, or no room for it: the text in it counts
    memcpy(inter + kA11yLabel, &l, sizeof l);
}

void bare_row(DivBuf& out) {
    fn<DivNew>(F_DIV)(out.b, &kLoc);
    div_map(out, F_FLEX);
    div_map(out, F_ITEMS_CENTER);
}

void set_gap(DivBuf& d, float px) {
    DivBuf t;
    fn<DivGap>(F_GAP)(t.b, d.b, px * ui_scale());
    memcpy(d.b, t.b, kDiv);
}

void tree_style(DivBuf& d, const nlohmann::json& st);   // below

// Text inputs in element trees ({"t":"input","id":..,"ph":..,"v":..}): one Phoenix text field per
// id, made the first time the id is drawn and kept (like the settings fields). Every build compares
// the field's text with the last text reported: a change is typing and goes to the listener (JS
// onChange); a "v" from JS that differs from both is pushed into the field (a controlled value).
// Needs the App and Window of the render (native_tree_set_context); without them the placeholder
// is drawn as text. "rows": the fewest lines of a box of several lines (native_tree_large_text; else one line).
// "sent" holds the last texts reported to JS: a "v" found there is JS catching up with typing that
// has gone further since, not a new value, and must not overwrite the field.
// "id" is the one it was drawn with last.
struct alignas(16) TreeInput { uint8_t entity[0x20]; std::string synced, pushed, listener, id; std::deque<std::string> sent; };
std::unordered_map<std::string, TreeInput*> g_tree_inputs;   // id -> field (leaked)
void* g_tree_app = nullptr;
void* g_tree_window = nullptr;
void* g_tree_app_last = nullptr;   // the App of the last render; it stays where it is
void (*g_tree_input_cb)(const std::string& id, const std::string& text) = nullptr;

// The field has this text now: the listener is told if that is new to it.
bool tree_input_report(TreeInput& f, const std::string& cur) {
    if (cur == f.synced) return false;
    f.synced = cur;
    f.sent.push_back(cur);
    if (f.sent.size() > 8) f.sent.pop_front();
    if (g_tree_input_cb) g_tree_input_cb(f.id, cur);
    return true;
}

void tree_input(DivBuf& out, const nlohmann::json& n) {
    static const nlohmann::json kEmpty = nlohmann::json::object();
    std::string id = n.value("id", std::string());
    std::string ph = n.value("ph", std::string());
    bool has_v = n.contains("v") && n["v"].is_string();
    std::string v = has_v ? n["v"].get<std::string>() : std::string();
    void* app = g_tree_app;
    if (id.empty() || !app || !g_tree_window || !g_text_fields) {
        if (!ph.empty() || !v.empty()) add_text(out, tree_text(v.empty() ? ph : v));
        return;
    }
    // A controlled input can keep one field across profiles. Its listener
    // changes on each switch, so pending edits belong to the previous form.
    const std::string field = has_v ? n.value("field", std::string()) : std::string();
    const int rows = native_tree_large_text() ? std::clamp(n.value("rows", 0), 0, 15) : 0;
    // A field's state is for one line or for several, so each kind has its own.
    TreeInput*& f = g_tree_inputs[(rows ? "\n" : "") + (field.empty() ? id : field)];
    const bool created = !f;
    if (created) {
        f = new TreeInput{};
        FieldNew make = fn<FieldNew>(F_FIELD_NEW);
#ifdef _WIN32
        if (rows) make = text_area().state;
#endif
        make(f->entity, app, g_tree_window);
        WATCH_FIELD(f->entity);
    }
    if (created || (!field.empty() && f->listener != id)) {
        f->sent.clear();
        if ((!created || !v.empty()) && !entity_field_set(app, f->entity, v) && !field.empty()) {
            // Never bind the previous profile's text to a new listener.
            if (!ph.empty() || !v.empty()) add_text(out, tree_text(v.empty() ? ph : v));
            return;
        }
        if (!field.empty()) f->listener = id;
        f->id = id;
        f->synced = f->pushed = v;
    } else {
        std::string cur;
        if (entity_field_text(app, f->entity, cur)) {
            bool echo = has_v && std::find(f->sent.begin(), f->sent.end(), v) != f->sent.end();
            if (has_v && !f->sent.empty() && v == f->sent.back()) f->sent.clear();   // JS caught up
            f->id = id;
            if (tree_input_report(*f, cur)) {
                if (has_v) f->pushed = v;
            } else if (has_v && v != f->pushed && v != cur && !echo) {
                entity_field_set(app, f->entity, v);
                f->synced = f->pushed = v;
                f->sent.clear();
            } else if (has_v) {
                f->pushed = v;
            }
        }
    }
    InputBuf a, b;
    SStr phs = tree_text(ph);
    DivBuf box, t;
    column(box, 0);
#ifdef _WIN32
    if (rows) add_text_area(t, box, a, b, f->entity, phs, (uint8_t)rows);
    else
#endif
    {
        fn<InputNew>(F_INPUT_NEW)(a.b, f->entity);
        fn<InputStr>(F_INPUT_PLACEHOLDER)(b.b, a.b, &phs);
        fn<DivChild>(F_CHILD_INPUT)(t.b, box.b, b.b);
    }
    memcpy(box.b, t.b, kDiv);
    const nlohmann::json& st = n.contains("st") && n["st"].is_object() ? n["st"] : kEmpty;
    tree_style(box, st);
    add_div(out, box);
}

void build_tree(DivBuf& out, const nlohmann::json& n, int depth, void (*click)(uint8_t*, uint64_t));   // below

// {"t":"look","id":..,"st":{..},"c":[..], what ui/user_look.cpp reads}: a person's avatar or name as Discord's own
// element, in a box with the node's style. "c" is Cinder's own still look: drawn where there is no such element, and
// under a new avatar while Discord loads its pictures. Nothing says when it has them, or that it can't get them: a picture
// that covers the whole avatar stays under it for good, so that the place is never empty. One that can be seen through, and
// a decoration, would shine through the moving one, so they go after a moment.
int g_tree_moving = 0;                 // in this tree
constexpr int kTreeMovingMost = 24;    // more of them stand still
void tree_look(DivBuf& out, const nlohmann::json& n, int depth, void (*click)(uint8_t*, uint64_t)) {
    static const nlohmann::json kEmpty = nlohmann::json::object();
    const nlohmann::json& st = n.contains("st") && n["st"].is_object() ? n["st"] : kEmpty;
    AnyBuf any;
    bool early = false;
    const bool moves = g_tree_moving < kTreeMovingMost;
    const std::string id = user_look_id(n, moves);
    // Without an id of its own every avatar here would share one frame number: then none is Discord's.
    static const bool named = [] {
        DivBuf d;
        column(d, 0);
        const uint8_t* inter = *(uint8_t**)(d.b + 8);
        return kElementId && inter && inter[kElementId] == 0xff;
    }();
    if (!named || id.empty() || !user_look_element(n, moves, tree_kept, any.b, &early)) { build_tree(out, n, depth, click); return; }
    g_tree_moving++;
    const float size = n.value("size", 0.0f);
    const bool face = !early && n.value("k", std::string()) == "avatar" && n.contains("c") && n["c"].is_array() && !n["c"].empty() &&
                      inline_image_solid(n.value("face", std::string()), size, size, size / 2);
    if (early) build_tree(out, n, depth, click);
    else if (face) build_tree(out, nlohmann::json{{"st", st}, {"c", nlohmann::json::array({n["c"][0]})}}, depth, click);
    else { column(out, 0); tree_style(out, st); }
    DivBuf own, t;
    column(own, 0);
    if (early || face) tree_style(own, nlohmann::json{{"pos", 1}, {"inset", {0, nullptr, nullptr, 0}}});
    // Discord calls the parts of every avatar the same ("face", "decoration") and keeps under those names which frame each is
    // at: the box around it tells them apart, by what they show
    uint8_t* inter = *(uint8_t**)(own.b + 8);
    memset(inter + kElementId, 0, 0x20);
    inter[kElementId] = 2;
    inter[kElementId + 8] = (uint8_t)id.size();
    memcpy(inter + kElementId + 9, id.data(), id.size());
    fn<DivChild>(F_CHILD_ANY)(t.b, own.b, any.b);
    memcpy(own.b, t.b, kDiv);
    add_div(out, own);
}

void build_tree(DivBuf& out, const nlohmann::json& n, int depth, void (*click)(uint8_t*, uint64_t)) {
    if (!depth) g_tree_moving = 0;
    static const nlohmann::json kEmpty = nlohmann::json::object();
    const nlohmann::json& st = n.contains("st") && n["st"].is_object() ? n["st"] : kEmpty;
    if (n.value("dir", std::string("col")) == "row") bare_row(out); else column(out, 0);
    if (st.contains("gap") && st["gap"].is_number()) set_gap(out, st["gap"].get<float>());
    if (n.contains("c") && n["c"].is_array() && depth < 24) {
        for (const auto& c : n["c"]) {
            if (!c.is_object()) continue;
            if (c.value("t", std::string()) == "text") {
                std::string s = c.value("s", std::string());
                if (s.empty()) continue;
                const nlohmann::json& cst = c.contains("st") && c["st"].is_object() ? c["st"] : kEmpty;
                if (cst.value("upper", 0)) for (auto& ch : s) ch = (char)toupper((unsigned char)ch);
                if (cst.empty()) { add_text(out, tree_text(s)); continue; }
                DivBuf span;   // styled text: its own box carrying the text style (a column, so
                column(span, 0);   // the text takes the parent's width and wraps)
                add_text(span, tree_text(s));
                tree_style(span, cst);
                add_div(out, span);
            } else if (c.value("t", std::string()) == "input") {
                tree_input(out, c);
            } else {
                DivBuf cd;
                if (c.value("t", std::string()) == "look") tree_look(cd, c, depth + 1, click);
                else build_tree(cd, c, depth + 1, click);
                add_layered(out, cd, c.contains("st") && c["st"].is_object() ? c["st"] : kEmpty);
            }
        }
    }
    uint64_t id = n.value("click", (uint64_t)0);
    // A scrolling box in a plugin's window gets a scrollbar: a box around it then has its place, size and background.
    ScrollState* scroll = st.value("scroll", 0) && kElementId ? tree_scroll(st.value("sid", std::string())) : nullptr;
    nlohmann::json outer = nlohmann::json::object(), inner = nlohmann::json::object();
    if (scroll) for (const auto& [k, v] : st.items()) (scroll_outer_style(k) ? outer : inner)[k] = v;
    tree_style(out, scroll ? inner : st);
    if (id && click) {
        // "ptr": onClick / onContextMenu (pointer cursor, mouse-down listener); "hv": onMouseEnter /
        // onMouseLeave (mouse-move listener). Older descriptions have neither: a click.
        bool ptr = n.value("ptr", 1) != 0, hv = n.value("hv", 0) != 0;
        if (ptr) {
            click(out.b, id);
            uint8_t* inter = *(uint8_t**)(out.b + 8);
            uint8_t* S = inter ? *(uint8_t**)(inter + kStyleBox) : nullptr;   // kStyleBox
            if (S) S[0x27d] = 5;   // kCursor: pointer
            // "ah": aria-hidden. Without a role and an id Phoenix tells a screen reader nothing about it.
            if (!n.value("ah", 0)) spoken_as(out, n.value("link", 0) ? AR_LINK : AR_BUTTON, "cinder-" + std::to_string(id), n.value("al", std::string()));
        }
        if (hv) ui_inject_add_hover(out.b, id);
#ifndef __APPLE__   // its click_actions.cpp is platform/mac/ui_inject_mac.cpp, which has none
        // "hbg": the background while the mouse is over it (ui/hover_colors.h).
        if (auto h = n.find("hbg"); h != n.end() && h->is_number() && ui_inject_hovered(id)) {
            if (scroll) outer["bg"] = *h;
            else tree_style(out, nlohmann::json{{"bg", *h}});
        }
#endif
    }
    if (!scroll) return;
    st_track(out, *scroll);
    if (uint8_t* S = style_of(out)) put_len(S + kFlexGrow, 1, 1.0f);   // as high as the box around it
    DivBuf area;
    scroll_area(area, out, *scroll, themes_token(g_tree_app, "scrollbar-thin-thumb", 0x1a1a1eff), 4, 2);   // thin: it lies over the content
    tree_style(area, outer);
    memcpy(out.b, area.b, kDiv);
}

bool num(const nlohmann::json& st, const char* k, float& out) {
    auto it = st.find(k);
    if (it == st.end() || !it->is_number()) return false;
    out = it->get<float>();
    return true;
}
void edges(uint8_t* S, size_t off, const nlohmann::json& st, const char* k) {
    auto it = st.find(k);
    if (it == st.end() || !it->is_array() || it->size() != 4) return;
    for (int i = 0; i < 4; i++) if ((*it)[i].is_number()) put_px(S + off + i * 8, (*it)[i].get<float>());
}

void tree_style(DivBuf& d, const nlohmann::json& st) {
#ifdef __APPLE__
    // macOS: only the StyleRefinement fields checked on this build (docs/mac-ui-abi.md): text
    // colour +0x88, font size +0x38, padding +0x198. The other keys are dropped.
    if (!native_tree_style_ok()) {
        nlohmann::json f = nlohmann::json::object();
        for (const char* k : {"color", "size", "p"})
            if (auto it = st.find(k); it != st.end()) f[k] = *it;
        if (f.size() < st.size()) { tree_style(d, f); return; }
    }
#endif
    uint8_t* inter = *(uint8_t**)(d.b + 8);
    uint8_t* S = inter ? *(uint8_t**)(inter + kStyleBox) : nullptr;
    if (!S) return;
    float v;
    if (num(st, "color", v)) { uint32_t one = 1; memcpy(S + kTextColor, &one, 4); put_hsla(S + kTextColor + 4, st["color"].get<uint32_t>()); }
    if (num(st, "size", v)) put_px(S + kFontSize, v);
    if (num(st, "weight", v)) put_len(S + kFontWeight, 1, v);   // Option<f32>: tag 1 = Some
    edges(S, kPadding, st, "p");
    edges(S, kMargin, st, "m");
    if (st.value("fullWidth", 0)) put_len(S + kWidth, 2, 1.0f);
    else if (num(st, "w", v)) put_px(S + kWidth, v);
    if (num(st, "h", v)) put_px(S + kHeight, v);
    if (num(st, "bg", v)) {
        memset(S + kBackground, 0, 0x48);   // Solid, sRGB, then the colour
        put_hsla(S + kBackground + 8, st["bg"].get<uint32_t>());
    }
    if (num(st, "radius", v)) for (int i = 0; i < 4; i++) put_px(S + kRadius + i * 8, v);
    if (st.value("center", 0)) {
        S[kJustify] = 4;
        S[kAlignItems] = 4;
#ifdef __linux__
        if (S[kTextAlign] == 0xff) S[kTextAlign] = 1;   // only over the "none" a new Div has there
#endif
    }
    // taffy's enums: JustifyContent start 0, end 1, flex-start 2, flex-end 3, center 4, stretch 5,
    // space-between 6, space-evenly 7, space-around 8; AlignItems ... center 4, baseline 5, stretch 6.
    float jv, av;
    if (num(st, "justify", jv) && jv >= 0 && jv <= 8) S[kJustify] = (uint8_t)jv;
    if (num(st, "align", av) && av >= 0 && av <= 6) S[kAlignItems] = (uint8_t)av;
    if (st.value("pointer", 0)) S[kCursor] = 5;
    if (num(st, "minh", v)) put_px(S + kMinSize + 8, v);
    if (num(st, "maxh", v)) put_px(S + kMaxHeight, v);
    if (st.value("fit", 0))
        if (const float most = window_max_height(viewport_height(g_tree_window)); most > 0) put_len(S + kMaxHeight, 0, most);
    if (st.value("fixed", 0)) put_len(S + kFlexShrink, 1, 0.0f);   // keeps its size where there is too little room
    if (num(st, "pos", v) && (v == 0 || v == 1)) S[kPosition] = (uint8_t)v;
    if (auto it = st.find("inset"); it != st.end() && it->is_array() && it->size() == 4)
        for (int i = 0; i < 4; i++) if ((*it)[i].is_number()) put_px(S + kInset + i * 8, (*it)[i].get<float>());
    if (st.value("nowrap", 0)) st_nowrap(S);
    if (st.value("clip", 0)) { S[kOverflowX] = 2; S[kOverflowY] = 2; }   // Overflow::Hidden
    // Scrolling (Overflow::Scroll on y) needs an element id; "sid" is a stable one from cinder/ui.js
    // (at most 23 bytes, so the SmolStr is inline and nothing needs freeing).
    std::string sid = st.value("sid", std::string());
    if (st.value("scroll", 0) && kElementId && !sid.empty() && sid.size() < 0x18) {
        if (inter[kElementId] == 0xff) {
            memset(inter + kElementId, 0, 0x20);
            inter[kElementId] = 2;
            inter[kElementId + 8] = (uint8_t)sid.size();
            memcpy(inter + kElementId + 9, sid.data(), sid.size());
        }
        S[kOverflowY] = 3;
    }
}

}  // namespace

// A new FieldState entity (a private, otherwise unused entity: backs Cinder's modals).
bool native_page_new_entity(void* out, void* app, void* window) {
    if (!g_ready || !g_text_fields || !app || !window) return false;
    fn<FieldNew>(F_FIELD_NEW)(out, app, window);
    return true;
}

// Reads the entity and does nothing with it. Inside a view's render this is what makes gpui draw that
// view again when the entity is notified: App::notify only reaches the windows that read it.
void native_page_read_entity(const void* entity, void* app) {
    if (!g_ready || !g_text_fields || !entity || !app) return;
    uint32_t id[2];
    memcpy(id, entity, sizeof id);
    fn<EntityGet>(F_ENTITY_GET)((uint8_t*)app + 0x28, id[0], id[1]);
}

// Forget the slot before a file with the same name can be registered again.
// JS has already removed its renderers. Only the native window may need closing.
void native_page_plugin_gone(const std::string& name) {
    const auto& ps = cinder_plugins();
    for (size_t i = 0; i < ps.size(); ++i) {
        if (!ps[i].gone || name != ps[i].name) continue;
        bool modal;
        {
            std::lock_guard<std::mutex> lk(g_expand_mu);
            modal = g_pages.close(i);
        }
        if (modal) modal_request_close(modal_key(ps[i]));
        return;
    }
}

void native_page_set_expand_listener(void (*fn)(const std::string& plugin, bool open)) { g_expand_cb = fn; }
// Keep the order of the native cards. IDs must reach JS as strings without rounding.
std::string native_page_credit_ids() {
    std::string ids;
#ifndef __APPLE__
    for (const auto& credit : kCredits) {
        if (!ids.empty()) ids += ',';
        ids += std::to_string(credit.user);
    }
#endif
    return ids;
}
void native_page_set_credits_listener(void (*fn)()) { g_credits_cb = fn; }
void native_page_set_setting_listener(void (*fn)(const std::string& plugin, const std::string& key)) { g_setting_cb = fn; }
// A plugin option changed elsewhere (the Cinder Settings window): same listener as this page's.
void native_page_setting_changed(const std::string& plugin, const std::string& key) { if (g_setting_cb) g_setting_cb(plugin, key); }
void native_page_set_option_state(const std::string& plugin, const std::vector<std::string>& hidden,
                                  const std::vector<std::string>& disabled) {
    if (option_states::update(plugin, hidden, disabled)) native_page_request_page_redraw();
}

// Test drivers (platform/mac/debug_mac.mm), so a test needs no clicks on the page: the Plugins
// page's search text (set at its next build) and a plugin's settings opened or closed as its
// Settings button does.
void native_page_debug_search(const std::string& text) {
    { std::lock_guard<std::mutex> lk(g_debug_mu); g_debug_search = text; g_debug_search_set = true; }
    native_page_request_redraw();
}
bool native_page_debug_expand(const std::string& plugin, bool open) {
    const auto& ps = cinder_plugins();
    for (size_t i = 0; i < ps.size(); i++) {
        if (ps[i].gone || plugin != ps[i].name) continue;
        { std::lock_guard<std::mutex> lk(g_expand_mu); if (open) g_pages.open(i); else g_pages.close(i); }
        if (g_expand_cb) g_expand_cb(ps[i].name, open);
        native_page_request_redraw();
        return true;
    }
    return false;
}
void native_tree_set_context(void* app, void* window) {
    g_tree_app = app;
    g_tree_window = window;
    if (app) g_tree_app_last = app;
}
// A window of Cinder's isn't built again for every key (modal.cpp), and fields are read when it is. So a click on Save
// right after typing came before the last letters: what is clicked asks for them first. UI thread, in an event.
void native_tree_report_typing() {
    if (!g_tree_app_last) return;
    for (auto& [key, f] : g_tree_inputs) {
        std::string cur;
        if (f && !f->id.empty() && entity_field_text(g_tree_app_last, f->entity, cur)) tree_input_report(*f, cur);
    }
}
void native_tree_set_input_listener(void (*fn)(const std::string& id, const std::string& text)) { g_tree_input_cb = fn; }

bool native_tree_build(const nlohmann::json& node, void* any_out, void (*click)(uint8_t* div, uint64_t id)) {
    if (!g_ready || !any_out || !node.is_object()) return false;
    DivBuf d;
    build_tree(d, node, 0, click);
    fn<DivIntoAny>(F_DIV_INTO_ANY)(any_out, d.b);
    return true;
}

// An empty box in any_out, also after a fault turned the native pages off: a modal that is open, or an
// element already in a message, still has to hand Phoenix an element then, and one it never got is
// memory nobody has set. Needs only the two functions every element begins and ends with.
bool native_empty_element(void* any_out) {
    if (!any_out || !g_fn[F_DIV] || !g_fn[F_DIV_INTO_ANY]) return false;
    DivBuf d;
    fn<DivNew>(F_DIV)(d.b, &kLoc);
    fn<DivIntoAny>(F_DIV_INTO_ANY)(any_out, d.b);
    return true;
}

// any = column [any, node] (after) or [node, any].
bool native_tree_wrap(void* any, const nlohmann::json& node, bool after, void (*click)(uint8_t* div, uint64_t id),
                      bool horizontal) {
    if (!g_ready || !any || !node.is_object()) return false;
    DivBuf d, t, ours;
    if (horizontal) {
        fn<DivNew>(F_DIV)(d.b, &kLoc);
        div_map(d, F_FLEX);
        div_map(d, F_ITEMS_CENTER);
    } else {
        column(d, 0);
    }
    build_tree(ours, node, 0, click);
    static const nlohmann::json kNone = nlohmann::json::object();
    const nlohmann::json& st = node.contains("st") && node["st"].is_object() ? node["st"] : kNone;
    if (!after) add_layered(d, ours, st);
    fn<DivChild>(F_CHILD_ANY)(t.b, d.b, any);
    memcpy(d.b, t.b, kDiv);
    if (after) add_layered(d, ours, st);
    fn<DivIntoAny>(F_DIV_INTO_ANY)(any, d.b);
    return true;
}
