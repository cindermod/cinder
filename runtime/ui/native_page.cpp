// Cinder's settings pages drawn natively: the page body is built from Phoenix's own GPUI/Mana
// widgets (Div, Switch, ...) inside the settings body dispatcher, so it looks and behaves like
// every other settings page. See docs/native-settings-plan.md for where each function comes from.
//
// Every Phoenix function used here is listed in kFns with the first bytes it has on the build it
// was read from. If any of them differ (another Discord build), the native pages stay off and the
// borrowed pages show an empty body, as before.
//
// Threading: everything here except native_page_request_redraw runs on Phoenix's UI thread, inside
// a render (the element arena is live). Elements are built and handed over in the same call.
#ifdef _WIN32
#include <windows.h>
#include <shellapi.h>
#include <shobjidl.h>
#else
#include "platform/mac/native_page_mac.h"
#endif
#include <fstream>
#include <sstream>
#include <algorithm>
#include <atomic>
#include <cstdint>
#include <cctype>
#include <cmath>
#include <cstring>
#include <memory>
#include <deque>
#include <algorithm>
#include <mutex>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include "core/plugins.h"
#include "core/settings.h"
#include "ui/native_page.h"
#include "core/symbols.h"
#include "ui/themes.h"
extern void vp_log(const char* fmt, ...);
extern std::wstring native_page_cinder_dir();   // %LOCALAPPDATA%\Cinder (core/vpcore.cpp)
extern int cinder_import_vencord(const std::string& text);   // core/import_vencord.cpp
#ifdef _WIN32
#pragma comment(lib, "ole32.lib")
#pragma comment(lib, "shell32.lib")
#endif

std::shared_ptr<const nlohmann::json> ui_inject_slot(const std::string& name);   // ui/ui_inject.cpp
void ui_inject_add_press(uint8_t* div, uint64_t id);                              // ui/ui_inject.cpp
void ui_inject_add_hover(uint8_t* div, uint64_t id);                              // ui/ui_inject.cpp

namespace {

// ------------------------------------------------------------------ Phoenix functions

enum Fn {
    F_DIV, F_FLEX, F_FLEX_COL, F_GAP, F_SPACING, F_CHILD_DIV, F_CHILD_STR, F_DIV_INTO_ANY,
    F_SW_NEW, F_SW_LABEL, F_SW_DESC, F_SW_ROW, F_ALLOC, F_WNDPROC,
    F_ITEMS_CENTER, F_CHILD_ANY, F_BTN_NEW, F_CHILD_BTN,
    F_SEL_NEW, F_SEL_LABEL, F_SEL_OPT_NEW, F_SEL_OPTIONS, F_SEL_VALUE, F_SEL_INTO_ANY,
    F_FIELD_NEW, F_INPUT_NEW, F_INPUT_PLACEHOLDER, F_CHILD_INPUT, F_ENTITY_GET, F_FIELD_TEXT, F_DEFERRED_ANY, F_UPDATE_ENTITY, F_SET_VALUE_CALL, F_COUNT
};

struct FnSpec { const char* name; uint32_t rva; uint8_t head[16]; };

// Discord Phoenix 2.0.101321.
const FnSpec kFns[F_COUNT] = {
    {"div", 0x9df0510, {0x55,0x56,0x57,0x48,0x81,0xec,0x40,0x05,0x00,0x00,0x48,0x8d,0xac,0x24,0x80,0x00}},
    {"flex", 0x9e16740, {0x55,0x56,0x48,0x83,0xec,0x38,0x48,0x8d,0x6c,0x24,0x30,0x48,0xc7,0x45,0x00,0xfe}},
    {"flex_col", 0x9e16ae0, {0x55,0x56,0x48,0x83,0xec,0x38,0x48,0x8d,0x6c,0x24,0x30,0x48,0xc7,0x45,0x00,0xfe}},
    {"gap", 0x94dd3f0, {0x55,0x56,0x48,0x83,0xec,0x48,0x48,0x8d,0x6c,0x24,0x40,0x0f,0x29,0x75,0xf0,0x48}},
    {"spacing", 0xd90866c, {0x0f,0xb6,0xc1,0xf3,0x0f,0x2a,0xc0,0xe9,0xd7,0x00,0x00,0x00,0x0f,0xb6,0xc1,0x48}},
    {"child_div", 0x9d6a570, {0x55,0x56,0x48,0x83,0xec,0x78,0x48,0x8d,0x6c,0x24,0x70,0x48,0xc7,0x45,0x00,0xfe}},
    {"child_str", 0x9d6a600, {0x55,0x56,0x48,0x83,0xec,0x78,0x48,0x8d,0x6c,0x24,0x70,0x48,0xc7,0x45,0x00,0xfe}},
    {"div_into_any", 0x9cd5020, {0x55,0x56,0x53,0x48,0x81,0xec,0x70,0x01,0x00,0x00,0x48,0x8d,0xac,0x24,0x80,0x00}},
    {"switch_new", 0xcf20c8e, {0x55,0x56,0x57,0x53,0x48,0x81,0xec,0x28,0x04,0x00,0x00,0x48,0x8d,0xac,0x24,0x80}},
    {"switch_label", 0x1fe1f4, {0x55,0x56,0x57,0x53,0x48,0x81,0xec,0x08,0x04,0x00,0x00,0x48,0x8d,0xac,0x24,0x80}},
    {"switch_description", 0x1fe050, {0x55,0x56,0x57,0x53,0x48,0x81,0xec,0x08,0x04,0x00,0x00,0x48,0x8d,0xac,0x24,0x80}},
    {"switch_row", 0x227776, {0x55,0x56,0x57,0x53,0x48,0x81,0xec,0x18,0x03,0x00,0x00,0x48,0x8d,0xac,0x24,0x80}},
    {"alloc_or_oom", 0x14f126, {0x56,0x57,0x48,0x83,0xec,0x28,0x48,0x89,0xce,0x48,0x85,0xd2,0x74,0x25,0x48,0x89}},
    {"gpui_wndproc", 0xd4361f0, {0x55,0x41,0x57,0x41,0x56,0x41,0x55,0x41,0x54,0x56,0x57,0x53,0xb8,0x18,0x6b,0x00}},
    {"items_center", 0x9a68ea0, {0x55,0x56,0x48,0x83,0xec,0x38,0x48,0x8d,0x6c,0x24,0x30,0x48,0xc7,0x45,0x00,0xfe}},
    {"child_any", 0x9a432b0, {0x55,0x56,0x48,0x83,0xec,0x78,0x48,0x8d,0x6c,0x24,0x70,0x48,0xc7,0x45,0x00,0xfe}},
    {"button_new", 0x84898bf, {0x48,0x89,0xc8,0x49,0x8b,0x49,0x10,0x48,0x89,0x88,0xe0,0x01,0x00,0x00,0x41,0x0f}},
    {"child_button", 0x8702b00, {0x55,0x56,0x48,0x83,0xec,0x78,0x48,0x8d,0x6c,0x24,0x70,0x48,0xc7,0x45,0x00,0xfe}},
    {"select_new", 0xd173465, {0x55,0x56,0x57,0x53,0x48,0x81,0xec,0x28,0x04,0x00,0x00,0x48,0x8d,0xac,0x24,0x80}},
    {"select_label", 0xd173c4b, {0x55,0x56,0x57,0x53,0x48,0x83,0xec,0x48,0x48,0x8d,0x6c,0x24,0x40,0x48,0xc7,0x45}},
    {"select_option_new", 0x78a57d7, {0x55,0x56,0x48,0x83,0xec,0x48,0x48,0x8d,0x6c,0x24,0x40,0x48,0xc7,0x45,0x00,0xfe}},
    {"select_options", 0xd1740a3, {0x55,0x56,0x57,0x53,0x48,0x83,0xec,0x58,0x48,0x8d,0x6c,0x24,0x50,0x48,0xc7,0x45}},
    {"select_value", 0xd173e4d, {0x55,0x56,0x57,0x53,0x48,0x83,0xec,0x58,0x48,0x8d,0x6c,0x24,0x50,0x48,0xc7,0x45}},
    {"select_into_any", 0x937be50, {0x56,0x48,0x81,0xec,0xf0,0x07,0x00,0x00,0x48,0x89,0xce,0x48,0x8d,0x4c,0x24,0x30}},
    {"field_state_new", 0x5c2b8bc, {0x55,0x41,0x56,0x56,0x57,0x53,0x48,0x81,0xec,0xb0,0x02,0x00,0x00,0x48,0x8d,0xac}},
    {"text_input_new", 0x8f83040, {0x56,0x48,0x83,0xec,0x20,0x48,0x89,0xce,0x48,0x81,0xc1,0x98,0x02,0x00,0x00,0xe8}},
    {"text_input_placeholder", 0x6679e5b, {0x55,0x56,0x57,0x53,0x48,0x83,0xec,0x48,0x48,0x8d,0x6c,0x24,0x40,0x48,0xc7,0x45}},
    {"child_text_input", 0xd1bb565, {0x55,0x56,0x57,0x53,0x48,0x83,0xec,0x78,0x48,0x8d,0x6c,0x24,0x70,0x48,0xc7,0x45}},
    {"entity_map_get", 0x9b5a4a0, {0x55,0x56,0x57,0x48,0x83,0xec,0x30,0x48,0x8d,0x6c,0x24,0x30,0x48,0xc7,0x45,0xf8}},
    {"field_state_text", 0x952f3f0, {0x55,0x41,0x57,0x41,0x56,0x56,0x57,0x53,0x48,0x81,0xec,0x88,0x00,0x00,0x00,0x48}},
    // AnyElement::new::<gpui::Deferred>(out, Deferred{child: AnyElement (0x20), priority: usize})
    {"deferred_into_any", 0x9e47dc0, {0x55,0x56,0x53,0x48,0x81,0xec,0xc0,0x00,0x00,0x00,0x48,0x8d,0xac,0x24,0x80,0x00}},
    // App::update_entity (dyn): (App*, const Entity*, type name, len, env, FnMut vtable)
    {"update_entity", 0x9b8cef0, {0x55,0x41,0x57,0x41,0x56,0x41,0x55,0x41,0x54,0x56,0x57,0x53,0x48,0x83,0xec,0x68}},
    // Discord's FieldState::set_value closure (call_mut); its vtable is found from it at init
    {"field_set_value_call", 0x45a7a10, {0x55,0x56,0x57,0x53,0x48,0x81,0xec,0x88,0x00,0x00,0x00,0x48,0x8d,0xac,0x24,0x80}},
};

void* g_fn[F_COUNT] = {};
bool g_ready = false;
bool g_text_fields = false;   // all of field_state_new/text, text_input_new/placeholder, child_text_input, entity_map_get
uint32_t g_token_off = 0;   // validation token offset in the GPUI window (wParam of 0x405)

// Sizes (bytes) of the values the builders move; buffers get slack on top.
constexpr size_t kDiv = 0x88, kSwitch = 0x258, kAny = 0x20, kButton = 0x330, kSelect = 0x470, kSelOpt = 0x138;

struct alignas(16) DivBuf { uint8_t b[0x100]; };
struct alignas(16) SwitchBuf { uint8_t b[0x280]; };
struct alignas(16) AnyBuf { uint8_t b[0x40]; };
struct alignas(16) ButtonBuf { uint8_t b[0x360]; };
struct alignas(16) SelectBuf { uint8_t b[0x4a0]; };
struct alignas(16) InputBuf { uint8_t b[0x340]; };
constexpr size_t kInput = 0x310;

// SharedString with tag 0x18: a &'static str, never freed by Phoenix.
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

// Strings handed to Phoenix as &'static str must outlive every frame: interned, never freed.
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
// The capture is an action: what to do, on which plugin and option. Plugin and option indexes are
// stable (the registry only grows at startup), so a click on an old frame's widget still lands.
struct Capture { uint64_t action; };
enum Kind : uint64_t { K_TEST, K_ENABLE, K_BOOL, K_EXPAND, K_DEC, K_INC, K_SELECT, K_FILTER, K_OPEN, K_THEME, K_THEME_RELOAD, K_NOTIF_STYLE, K_BACKUP };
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
const char* const kNotifLabels[3] = {"Only use Desktop notifications when Discord is not focused",
                                     "Always use Desktop notifications", "Always use Cinder notifications (Discord's toasts)"};
int notif_style() {
    nlohmann::json n = cinder_setting("Cinder", "notifications");
    std::string v = n.is_object() && n.contains("useNative") && n["useNative"].is_string() ? n["useNative"].get<std::string>() : "";
    for (int i = 0; i < 3; i++) if (v == kNotifStyles[i]) return i;
    return 0;
}
std::atomic<int> g_filter{0};   // Plugins page: 0 all, 1 enabled, 2 disabled, 3 with settings
const char* const kFilters[] = {"All plugins", "Enabled", "Disabled", "With settings"};
std::mutex g_expand_mu;
void (*g_expand_cb)(const std::string& plugin, bool open) = nullptr;
std::unordered_set<size_t> g_expanded;   // plugins whose settings are open

void set_callback(uint8_t* widget, size_t slot, const void* const* vtable, uint64_t action) {
    uint64_t* rc = (uint64_t*)fn<Alloc>(F_ALLOC)(8, 0x10 + sizeof(Capture));
    rc[0] = 1; rc[1] = 1; rc[2] = action;
    *(void**)(widget + slot) = rc;
    *(const void* const**)(widget + slot + 8) = vtable;
}

const PluginDef* plugin_at(size_t i) {
    const auto& ps = cinder_plugins();
    return i < ps.size() ? &ps[i] : nullptr;
}
const PluginOption* option_at(const PluginDef* p, size_t i) {
    return p && i < p->options.size() ? &p->options[i] : nullptr;
}

nlohmann::json option_value(const PluginDef& p, const PluginOption& o) {
    nlohmann::json v = cinder_setting(p.name, o.key);
    return v.is_null() ? o.def : v;
}

void __fastcall on_switch(Capture* self, uint8_t checked, void*, void* app) {
    uint64_t a = self->action;
    if (kind_of(a) == K_THEME) {   // plugin field: index into themes_list()
        std::vector<ThemeInfo> list = themes_list();
        size_t i = plugin_of(a);
        if (i < list.size()) {
            themes_set_enabled(list[i].file, checked != 0);
            vp_log("native page: theme %s -> %d", list[i].file.c_str(), (int)checked);
            themes_apply(app);
        }
        native_page_request_redraw();
        return;
    }
    const PluginDef* p = plugin_at(plugin_of(a));
    if (kind_of(a) == K_ENABLE && p) {
        bool ok = cinder_setting_set_bool(p->name, "enabled", checked != 0);
        vp_log("native page: %s enabled -> %d%s", p->name, (int)checked, ok ? "" : " (not saved)");
    } else if (kind_of(a) == K_BOOL && p) {
        if (const PluginOption* o = option_at(p, opt_of(a))) cinder_setting_set_bool(p->name, o->key, checked != 0);
    }
    native_page_request_redraw();
}

// ------------------------------------------------------------------ backup & restore

// Vencord's Backup & Restore page: settings as one JSON file. The export has Vencord's backup shape
// ({"settings": {...}}) plus "cinder": 1; an import of a Cinder backup replaces settings.json (which
// Cinder re-reads on change), a Vencord backup goes through the importer (same-name plugins get its
// enabled state and matching option values). The file dialogs run on their own thread.
#ifdef _WIN32
std::mutex g_backup_mu;
std::string g_backup_status;
std::atomic<bool> g_backup_busy{false};

void set_backup_status(const std::string& s) {
    { std::lock_guard<std::mutex> lk(g_backup_mu); g_backup_status = s; }
    vp_log("backup: %s", s.c_str());
    native_page_request_redraw();
}

std::string read_file(const std::wstring& path, bool* ok) {
    std::ifstream f(path, std::ios::binary);
    *ok = (bool)f;
    std::stringstream ss;
    if (f) ss << f.rdbuf();
    return ss.str();
}

bool write_file_atomic(const std::wstring& path, const std::string& data) {
    std::wstring tmp = path + L".tmp";
    {
        std::ofstream f(tmp, std::ios::binary | std::ios::trunc);
        if (!f) return false;
        f.write(data.data(), (std::streamsize)data.size());
        if (!f) return false;
    }
    return MoveFileExW(tmp.c_str(), path.c_str(), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH) != 0;
}

// A file picked in Windows' file dialog (IFileDialog), "" when cancelled or it failed.
std::wstring pick_file(bool save, const wchar_t* title, const wchar_t* default_name) {
    IFileDialog* dlg = nullptr;
    HRESULT hr = CoCreateInstance(save ? CLSID_FileSaveDialog : CLSID_FileOpenDialog, nullptr, CLSCTX_INPROC_SERVER,
                                  IID_PPV_ARGS(&dlg));
    if (FAILED(hr)) { vp_log("backup: file dialog unavailable (%08lx)", (unsigned long)hr); return L""; }
    COMDLG_FILTERSPEC types[] = {{L"JSON files", L"*.json"}, {L"All files", L"*.*"}};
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

DWORD WINAPI backup_thread(LPVOID param) {
    bool do_export = param != nullptr;
    HRESULT co = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);   // the file dialog is COM
    std::wstring settings = native_page_cinder_dir() + L"\\settings.json";
    if (do_export) {
        SYSTEMTIME t;
        GetLocalTime(&t);
        wchar_t name[64];
        swprintf(name, 64, L"cinder-settings-backup-%04u-%02u-%02u.json", t.wYear, t.wMonth, t.wDay);
        std::wstring file = pick_file(true, L"Export Cinder settings", name);
        if (!file.empty()) {
            bool ok;
            nlohmann::json cur = nlohmann::json::parse(read_file(settings, &ok), nullptr, false);
            if (!cur.is_object()) cur = nlohmann::json::object();
            nlohmann::json out = {{"cinder", 1}, {"settings", cur}};
            if (write_file_atomic(file, out.dump(4))) set_backup_status("Settings exported.");
            else set_backup_status("Could not write the file.");
        }
    } else {
        std::wstring file = pick_file(false, L"Import Cinder or Vencord settings", nullptr);
        if (!file.empty()) {
            bool ok;
            std::string text = read_file(file, &ok);
            nlohmann::json d = nlohmann::json::parse(text, nullptr, false);
            if (!ok || !d.is_object()) set_backup_status("That file is not a settings backup.");
            else if (d.contains("cinder") && d.contains("settings") && d["settings"].is_object() && d["settings"].contains("plugins")) {
                if (write_file_atomic(settings, d["settings"].dump(4))) set_backup_status("Settings imported.");
                else set_backup_status("Could not write settings.json.");
            } else {
                int n = cinder_import_vencord(text);
                if (n < 0) set_backup_status("That file is not a Cinder or Vencord settings backup.");
                else set_backup_status("Vencord settings imported into " + std::to_string(n) + " plugin(s).");
            }
        }
    }
    if (SUCCEEDED(co)) CoUninitialize();
    g_backup_busy = false;
    return 0;
}
#endif  // _WIN32 (backup & restore: not on macOS yet)

void __fastcall on_click(Capture* self, void*, void*, void* app) {
    uint64_t a = self->action;
#ifdef _WIN32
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
    if (kind_of(a) == K_THEME_RELOAD) {
        themes_reload();
        themes_apply(app);
        native_page_request_redraw();
        return;
    }
    size_t pi = plugin_of(a);
    const PluginDef* p = plugin_at(pi);
#ifdef _WIN32
    if (kind_of(a) == K_OPEN) {   // 0: Cinder folder, 1: user plugins folder, 2: themes folder
        std::wstring dir = native_page_cinder_dir();
        if (opt_of(a) == 1) dir += L"\\userplugins";
        if (opt_of(a) == 2) dir = themes_dir();
        CreateDirectoryW(dir.c_str(), nullptr);
        // Off the UI thread: Explorer can take a moment to answer.
        wchar_t* copy = _wcsdup(dir.c_str());
        HANDLE t = CreateThread(nullptr, 0, [](LPVOID d) -> DWORD {
            ShellExecuteW(nullptr, L"open", (wchar_t*)d, nullptr, nullptr, SW_SHOWNORMAL);
            free(d);
            return 0;
        }, copy, 0, nullptr);
        if (t) CloseHandle(t); else free(copy);
        return;
    }
#elif defined(__APPLE__)
    if (kind_of(a) == K_OPEN) { mac_open_dir(opt_of(a)); return; }   // platform/mac/backup_mac.mm
#endif
    if (kind_of(a) == K_EXPAND) {
        bool open;
        {
            std::lock_guard<std::mutex> lk(g_expand_mu);
            open = !g_expanded.erase(pi);
            if (open) g_expanded.insert(pi);
        }
        if (p && g_expand_cb) g_expand_cb(p->name, open);
    } else if ((kind_of(a) == K_DEC || kind_of(a) == K_INC) && p) {
        if (const PluginOption* o = option_at(p, opt_of(a))) {
            nlohmann::json v = option_value(*p, *o);
            double d = v.is_number() ? v.get<double>() : 0;
            bool up = kind_of(a) == K_INC;
            double next = d + (up ? 1 : -1);
            if (!o->markers.empty()) {
                // A slider: move to the next marker in that direction, staying on the slider's range.
                next = up ? o->markers.back() : o->markers.front();
                for (double m : o->markers)
                    if (up ? (m > d + 1e-9 && m < next) : (m < d - 1e-9 && m > next)) next = m;
            }
            cinder_setting_set_number(p->name, o->key, next);
        }
    }
    native_page_request_redraw();
}

// value: the picked option's value, which we set to its index ("0", "1", ...). Ours are static
// strings (tag 0x18); the callee owns the value, and a heap one (tag 0x19) is left to leak.
void __fastcall on_select(Capture* self, SStr* value, void*, void*) {
    uint64_t a = self->action;
    if (!value) return;
    std::string v;
    if (value->tag < 0x18) v.assign((const char*)value + 1, value->tag);
    else if (value->tag == 0x18) v.assign(value->ptr, value->len);
    size_t i = (size_t)atoi(v.c_str());
    if (kind_of(a) == K_FILTER) {
        if (!v.empty() && i < 4) g_filter = (int)i;
        native_page_request_redraw();
        return;
    }
    if (kind_of(a) == K_NOTIF_STYLE) {
        if (v.empty() || i >= 3) return;
        nlohmann::json n = cinder_setting("Cinder", "notifications");
        if (!n.is_object()) n = nlohmann::json::object();
        n["useNative"] = kNotifStyles[i];
        cinder_setting_set("Cinder", "notifications", n);
        vp_log("native page: notifications.useNative -> %s", kNotifStyles[i]);
        native_page_request_redraw();
        return;
    }
    const PluginDef* p = plugin_at(plugin_of(a));
    const PluginOption* o = option_at(p, opt_of(a));
    if (!o) return;
    if (v.empty() || i >= o->choices.size()) return;
    cinder_setting_set(p->name, o->key, o->choices[i].value);
    vp_log("native page: %s.%s -> choice %zu", p->name, o->key, i);
    native_page_request_redraw();
}

// ------------------------------------------------------------------ building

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

void add_text(DivBuf& parent, const char* s) {
    DivBuf t;
    SStr str = sstr(s);
    fn<DivChild>(F_CHILD_STR)(t.b, parent.b, &str);
    memcpy(parent.b, t.b, kDiv);
}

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

void add_switch(DivBuf& parent, const char* id, bool checked, const char* label, const char* desc, uint64_t action) {
    SwitchBuf a, b;
    fn<SwNew>(F_SW_NEW)(a.b, id, strlen(id), checked ? 1 : 0);
    SStr l = sstr(label);
    fn<SwStr>(F_SW_LABEL)(b.b, a.b, &l);
    if (desc && *desc) {
        SStr d = sstr(desc);
        fn<SwStr>(F_SW_DESC)(a.b, b.b, &d);
        memcpy(b.b, a.b, kSwitch);
    }
    set_callback(b.b, 0x240, kSwitchVtable, action);
    DivBuf row;
    fn<SwRow>(F_SW_ROW)(row.b, b.b);
    add_div(parent, row);
}

void div_map(DivBuf& d, Fn f) {
    DivBuf t;
    fn<DivMap>(f)(t.b, d.b);
    memcpy(d.b, t.b, kDiv);
}

// div() + flex: a horizontal row, items centred.
void row(DivBuf& out) {
    fn<DivNew>(F_DIV)(out.b, &kLoc);
    div_map(out, F_FLEX);
    div_map(out, F_ITEMS_CENTER);
    DivBuf t;
    fn<DivGap>(F_GAP)(t.b, out.b, spacing(4));
    memcpy(out.b, t.b, kDiv);
}

void add_button(DivBuf& parent, const char* id, const char* label, uint64_t action) {
    ButtonBuf btn;
    SStr l = sstr(label);
    fn<BtnNew>(F_BTN_NEW)(btn.b, id, strlen(id), &l);
    set_callback(btn.b, 0x2c0, kClickVtable, action);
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

std::string json_text(const nlohmann::json& v) {
    if (v.is_string()) return v.get<std::string>();
    if (v.is_null()) return "";
    return v.dump();
}

const char* pooled(const std::string& s) { return intern(s).c_str(); }

// Discord's dropdown. Option values are their indexes ("0", "1", ...); picked < 0: none.
void add_select(DivBuf& parent, const std::string& id, const std::string& label,
                const std::vector<const char*>& labels, int picked, uint64_t act) {
    SelectBuf a, b;
    fn<SelNew>(F_SEL_NEW)(a.b, pooled(id), id.size());
    SStr l = sstr(pooled(label));
    fn<SelStr>(F_SEL_LABEL)(b.b, a.b, &l);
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
    set_callback(b.b, 0x398, kSelectVtable, act);
    AnyBuf any;
    fn<IntoAnyLoc>(F_SEL_INTO_ANY)(any.b, b.b, &kLoc);
    DivBuf t;
    fn<DivChild>(F_CHILD_ANY)(t.b, parent.b, any.b);
    memcpy(parent.b, t.b, kDiv);
}

void add_select(DivBuf& parent, const PluginDef& p, size_t pi, const PluginOption& o, size_t oi) {
    std::string title = title_of(o.key);
    if (o.description && *o.description) title += ": " + std::string(o.description);
    std::vector<const char*> labels;
    nlohmann::json cur = option_value(p, o);
    int picked = -1;
    for (size_t i = 0; i < o.choices.size(); i++) {
        labels.push_back(o.choices[i].label);
        if (picked < 0 && o.choices[i].value == cur) picked = (int)i;
    }
    add_select(parent, std::string("cinder-op-") + p.name + "-" + o.key, title, labels, picked, action(K_SELECT, pi, oi));
}

bool add_string_field(DivBuf& root, const PluginDef& p, const PluginOption& o, bool numeric = false);

void add_option(DivBuf& root, const PluginDef& p, size_t pi, const PluginOption& o, size_t oi) {
    std::string title = title_of(o.key);
    switch (o.type) {
        case OptionType::Boolean: {
            nlohmann::json v = option_value(p, o);
            std::string id = std::string("cinder-op-") + p.name + "-" + o.key;
            add_switch(root, pooled(id), v.is_boolean() && v.get<bool>(), pooled(title), o.description, action(K_BOOL, pi, oi));
            break;
        }
        case OptionType::Number: {
            if (o.markers.empty()) {
                // A plain NUMBER: a text field, as in Vencord; text that is not a number is not saved.
                add_text(root, pooled(title));
                if (add_string_field(root, p, o, true)) {
                    if (o.description && *o.description) add_text(root, o.description);
                    break;
                }
            }
            DivBuf r;
            row(r);
            std::string id = std::string("cinder-op-") + p.name + "-" + o.key;
            add_button(r, pooled(id + "-dec"), "-", action(K_DEC, pi, oi));
            add_button(r, pooled(id + "-inc"), "+", action(K_INC, pi, oi));
            add_text(r, pooled(title + ": " + json_text(option_value(p, o))));
            add_div(root, r);
            if (o.description && *o.description) add_text(root, o.description);
            break;
        }
        case OptionType::Select:
            if (!o.choices.empty()) { add_select(root, p, pi, o, oi); break; }
            [[fallthrough]];
        case OptionType::String:
            add_text(root, pooled(title));
            if (add_string_field(root, p, o)) {
                if (o.description && *o.description) add_text(root, o.description);
                break;
            }
            [[fallthrough]];
        default: {
            std::string v = json_text(option_value(p, o));
            add_text(root, pooled(title + ": " + (v.empty() ? "(empty)" : v)));
            if (o.description && *o.description) add_text(root, o.description);
            break;
        }
    }
}

// Plugin search: Phoenix's text field. Its state (an Entity<FieldState>, a 0x20-byte handle) is
// created once and kept for the session; the text is read back every frame.
alignas(16) uint8_t g_search[0x20];
bool g_search_made = false;
void* g_app = nullptr;      // App*, from the current render
void* g_window = nullptr;   // Window*, from the current render

// Copies a SharedString's text out (inline, static or Arc<str>).
std::string sstr_text(const SStr& s) {
    if (s.tag < 0x18) return std::string((const char*)&s + 1, s.tag);
    if (s.tag == 0x18) return std::string(s.ptr, s.len);
    if (s.tag == 0x19 && s.ptr) return std::string(s.ptr + 0x10, s.len);   // ArcInner {strong, weak, data}
    return std::string();
}

// Drops our reference to an Arc-backed SharedString (tag 0x19). Phoenix's own drop is a tiny
// leaf function with many identical copies, so it cannot be found by pattern; instead the strong
// count is decremented here. The field keeps its own reference, so the count never reaches zero
// through us; if it would, the string is leaked rather than freed with Phoenix's allocator.
void sstr_release(SStr& s) {
    if (s.tag != 0x19 || !s.ptr) return;
#ifdef _WIN32
    volatile LONG64* strong = (volatile LONG64*)s.ptr;
    for (LONG64 c = *strong; c > 1;) {
        LONG64 seen = InterlockedCompareExchange64(strong, c - 1, c);
        if (seen == c) return;
        c = seen;
    }
#else
    int64_t* strong = (int64_t*)s.ptr;
    for (int64_t c = __atomic_load_n(strong, __ATOMIC_RELAXED); c > 1;)
        if (__atomic_compare_exchange_n(strong, &c, c - 1, false, __ATOMIC_RELEASE, __ATOMIC_RELAXED)) return;
#endif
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
    sstr_release(t);
    return r;
}

// String options: one Phoenix text field each, made the first time the option is shown and kept
// for the session (like the search field). The field starts with the stored value, set through
// Discord's own FieldState::set_value closure; after that every frame compares the field's text
// with the last value synced: a change there is typing and is saved, while a stored value that
// changed elsewhere (an import, a plugin) is pushed into the field.
// synced: the field's text when last looked at; stored: the setting's text then. Typing changes
// the first, an outside change the second, so a number half typed ("2.") is never overwritten.
struct alignas(16) StringField { uint8_t entity[0x20]; std::string synced, stored; };
std::unordered_map<std::string, StringField*> g_string_fields;   // "plugin\0key" -> field (leaked)
const void* g_set_value_vtable = nullptr;

struct RustString { size_t cap; const char* ptr; size_t len; };
const char kFieldStateType[] = "mana_gpui::field_state::FieldState";

bool entity_field_set(void* app, const uint8_t* entity, const std::string& text) {
    if (!g_set_value_vtable) return false;
    RustString s{0, text.data(), text.size()};   // cap 0: Phoenix copies the bytes, never frees ours
    uint8_t done = 0;
    struct { RustString* value; const void* field; uint8_t* done; } env{&s, entity, &done};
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
    sstr_release(t);
    return true;
}
std::string field_text(const StringField& f) {
    std::string r;
    return entity_field_text(g_app, f.entity, r) ? r : f.synced;
}

// Adds the option's text field; false when this build has no way to set a field's text.
bool add_string_field(DivBuf& root, const PluginDef& p, const PluginOption& o, bool numeric) {
    if (!g_text_fields || !g_set_value_vtable || !g_app || !g_window) return false;
    auto stored_text = [&] {
        nlohmann::json v = option_value(p, o);
        return v.is_string() ? v.get<std::string>() : v.is_null() ? std::string() : v.dump();
    };
    std::string stored = stored_text();
    auto save = [&](const std::string& text) {
        if (!numeric) { cinder_setting_set_string(p.name, o.key, text); return; }
        const char* s = text.c_str();
        char* end = nullptr;
        double d = strtod(s, &end);
        while (end && *end == ' ') end++;
        if (!text.empty() && end && *end == 0 && std::isfinite(d)) cinder_setting_set_number(p.name, o.key, d);
    };
    std::string key = std::string(p.name) + '\0' + o.key;
    StringField*& f = g_string_fields[key];
    if (!f) {
        f = new StringField{};
        fn<FieldNew>(F_FIELD_NEW)(f->entity, g_app, g_window);
        if (!stored.empty() && !field_set(*f, stored)) vp_log("native page: could not fill %s.%s", p.name, o.key);
        f->synced = f->stored = stored;
    } else {
        std::string cur = field_text(*f);
        if (cur != f->synced) {
            save(cur);
            f->synced = cur;
            f->stored = stored_text();
        } else if (stored != f->stored) {
            field_set(*f, stored);
            f->synced = f->stored = stored;
        }
    }
    InputBuf a, b;
    fn<InputNew>(F_INPUT_NEW)(a.b, f->entity);
    SStr ph = sstr(o.description && *o.description ? o.description : "");
    fn<InputStr>(F_INPUT_PLACEHOLDER)(b.b, a.b, &ph);
    DivBuf t;
    fn<DivChild>(F_CHILD_INPUT)(t.b, root.b, b.b);
    memcpy(root.b, t.b, kDiv);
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
        g_search_made = true;
        vp_log("native page: search field created");
    }
    {
        std::lock_guard<std::mutex> lk(g_debug_mu);
        if (g_debug_search_set) {
            g_debug_search_set = false;
            vp_log("native page: debug: search \"%s\" %s", g_debug_search.c_str(),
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

#if defined(_WIN32) || defined(__APPLE__)
void build_backup(DivBuf& root) {
    add_text(root, "Backup & Restore");
    add_text(root, "Import and export your Cinder settings as a JSON file. This allows you to easily transfer your settings to another device, or recover your settings after reinstalling Cinder or Discord.");
    add_text(root, "Importing a settings file will overwrite your current settings.");
    add_text(root, "A Vencord backup (Vencord's Backup & Restore > Export Settings) can be imported too: plugins with the same name get its settings.");
    DivBuf r;
    row(r);
    add_button(r, "cinder-backup-import", "Import Settings", action(K_BACKUP, 0, 0));
    add_button(r, "cinder-backup-export", "Export Settings", action(K_BACKUP, 0, 1));
    add_div(root, r);
    std::string st;
#ifdef _WIN32
    { std::lock_guard<std::mutex> lk(g_backup_mu); st = g_backup_status; }
#else
    st = mac_backup_status();   // platform/mac/backup_mac.mm
#endif
    if (!st.empty()) add_text(root, pooled(st));
}
#endif

void build_cinder(DivBuf& root) {
    add_text(root, "Cinder: plugins for Discord's new desktop app.");
    add_text(root, "Plugins and themes are in the pages below. Changes save at once.");
    {
        const auto& ps = cinder_plugins();
        size_t on = 0;
        for (const auto& p : ps) on += cinder_plugin_enabled(p.name, p.enabledByDefault);
        add_text(root, pooled(std::to_string(ps.size()) + " plugins, " + std::to_string(on) + " enabled."));
    }
#if defined(_WIN32) || defined(__APPLE__)
    DivBuf r;
    row(r);
    add_button(r, "cinder-open-dir", "Open Cinder folder", action(K_OPEN, 0, 0));
    add_button(r, "cinder-open-userplugins", "Open user plugins folder", action(K_OPEN, 0, 1));
    add_div(root, r);
#endif
    add_text(root, "Notifications");
    add_select(root, "cinder-notif-style", "Notification Style", {kNotifLabels[0], kNotifLabels[1], kNotifLabels[2]}, notif_style(),
               action(K_NOTIF_STYLE));
#if defined(_WIN32) || defined(__APPLE__)
    build_backup(root);
#endif
}

void build_tree(DivBuf& out, const nlohmann::json& n, int depth, void (*click)(uint8_t*, uint64_t));   // below

// A COMPONENT setting: the plugin's component, rendered by cinder/ui.js into its slot while the
// plugin's settings are open.
void add_component(DivBuf& root, const PluginDef& p, const char* key) {
#ifndef _WIN32
    // Element trees write StyleRefinement fields not all checked on macOS yet (docs/mac-ui-abi.md).
    if (!native_tree_style_ok()) return;
#endif
    auto tree = ui_inject_slot(std::string("setting:") + p.name + ":" + key);
    if (!tree || !tree->is_object()) return;
    native_tree_set_context(g_app, g_window);
    DivBuf d;
    build_tree(d, *tree, 0, &ui_inject_add_press);
    native_tree_set_context(nullptr, nullptr);
    add_div(root, d);
}

void build_plugins(DivBuf& root) {
    const auto& ps = cinder_plugins();
    std::vector<size_t> order(ps.size());
    for (size_t i = 0; i < order.size(); i++) order[i] = i;
    std::sort(order.begin(), order.end(), [&](size_t a, size_t b) { return _stricmp(ps[a].name, ps[b].name) < 0; });
    int filter = g_filter;
    add_search(root);
    std::string query = search_text();
    add_select(root, "cinder-pl-filter", "Show", {kFilters[0], kFilters[1], kFilters[2], kFilters[3]}, filter, action(K_FILTER));
    for (size_t i : order) {
        const PluginDef& p = ps[i];
        bool enabled = cinder_plugin_enabled(p.name, p.enabledByDefault);
        if ((filter == 1 && !enabled) || (filter == 2 && enabled) || (filter == 3 && p.options.empty() && p.components.empty())) continue;
        if (!contains_ci(p.name, query) && !contains_ci(p.description, query)) continue;
        const std::string& id = intern(std::string("cinder-pl-") + p.name);
        add_switch(root, id.c_str(), enabled, p.name, p.description, action(K_ENABLE, i));
        if (p.options.empty() && p.components.empty()) continue;
        bool open;
        { std::lock_guard<std::mutex> lk(g_expand_mu); open = g_expanded.count(i) != 0; }
        DivBuf r;
        row(r);
        add_button(r, pooled(std::string("cinder-ex-") + p.name), open ? "Hide settings" : "Settings", action(K_EXPAND, i));
        add_div(root, r);
        if (!open) continue;
        DivBuf box;
        column(box, 4);
        for (size_t k = 0; k < p.options.size(); k++) add_option(box, p, i, p.options[k], k);
        for (const char* key : p.components) add_component(box, p, key);
        add_div(root, box);
    }
}

void build_themes(DivBuf& root) {
    if (!themes_ready()) {
        add_text(root, "Themes are not available on this Discord build.");
        return;
    }
    add_text(root, "Themes recolour Discord. Put Phoenix theme files (.json) or Vencord-style themes (.css) in the themes folder.");
    add_text(root, "From .css themes only the colour variables are used: Phoenix has no CSS, so layout rules do nothing.");
    DivBuf r;
    row(r);
    add_button(r, "cinder-open-themes", "Open themes folder", action(K_OPEN, 0, 2));
    add_button(r, "cinder-reload-themes", "Reload themes", action(K_THEME_RELOAD));
    add_div(root, r);
    std::vector<ThemeInfo> list = themes_list();
    if (list.empty()) {
        add_text(root, "No themes yet.");
        return;
    }
    for (size_t i = 0; i < list.size(); i++) {
        const ThemeInfo& t = list[i];
        std::string desc = t.description;
        std::string by = t.author.empty() ? "" : "by " + t.author + " - ";
        std::string info = by + std::to_string(t.colours) + (t.colours == 1 ? " colour" : " colours");
        for (const std::string& n : t.notes) info += ", " + n;
        desc = desc.empty() ? info : desc + "\n" + info;
        add_switch(root, pooled("cinder-theme-" + t.file), t.enabled, pooled(t.name), pooled(desc), action(K_THEME, i));
    }
}


bool build(int page, void* out) {
    DivBuf root;
    column(root, 4);
    switch (page) {
        case 0: build_cinder(root); break;
        case 1: build_plugins(root); break;
        default: build_themes(root); break;
    }
    fn<DivIntoAny>(F_DIV_INTO_ANY)(out, root.b);
    return true;
}

// A fault inside a builder (a wrong guess about this build) turns the native pages off for the
// rest of the session instead of taking Discord down; the body is then rendered by Phoenix.
#ifdef _WIN32
bool build_guarded(int page, void* out, DWORD* code) {
    __try {
        return build(page, out);
    } __except (*code = GetExceptionCode(), EXCEPTION_EXECUTE_HANDLER) {
        return false;
    }
}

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

std::atomic<int> g_builds{0};

// The FnMut vtable {drop, size 0x18, align 8, call_once, call_mut} whose call_mut is Discord's
// set_value closure. 2.0.101321 has it at 0x11b56348; otherwise .rdata is scanned for it.
#ifdef _WIN32
const void* find_set_value_vtable(uint8_t* exe) {
    if (!g_fn[F_SET_VALUE_CALL] || !g_fn[F_UPDATE_ENTITY]) return nullptr;
    const uint64_t call = (uint64_t)g_fn[F_SET_VALUE_CALL];
    auto is_vt = [&](const uint64_t* q) { return q[1] == 0x18 && q[2] == 8 && q[4] == call; };
    const uint64_t* fixed = (const uint64_t*)(exe + 0x11b56348);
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
}
#else
// macOS: the map has it (ui_field_set_value_vtable, in __DATA_CONST: its pointers are rebased at
// load, so it is checked by shape instead of by its first bytes).
const void* find_set_value_vtable(uint8_t*) {
    if (!g_fn[F_SET_VALUE_CALL] || !g_fn[F_UPDATE_ENTITY]) return nullptr;
    const uint64_t* q = (const uint64_t*)cinder_symbol_unchecked("ui_field_set_value_vtable");
    if (q && q[1] == 0x18 && q[2] == 8 && q[4] == (uint64_t)(uintptr_t)g_fn[F_SET_VALUE_CALL]) return q;
    return nullptr;
}
#endif
}  // namespace

// Switch::label/description where the build inlined them into each caller (2.0.101652): the same
// steps with the inner part's setter (ui_switch_inner_*), which the patcher checked works on the
// 0x1e8-byte inner part at offset 0 of a 0x258-byte Switch.
namespace {
constexpr size_t kSwitchInner = 0x1e8;
using SwInnerStr = void* (*)(void* out, void* self, SStr* s);
SwInnerStr g_sw_inner_label = nullptr, g_sw_inner_desc = nullptr;

void* sw_set(SwInnerStr inner, void* out, void* self, SStr* s) {
    alignas(16) uint8_t in[kSwitchInner], res[kSwitchInner];
    memcpy(in, self, kSwitchInner);
    inner(res, in, s);
    memcpy(self, res, kSwitchInner);
    memcpy(out, self, kSwitch);
    return out;
}
void* sw_label_inlined(void* out, void* self, SStr* s) { return sw_set(g_sw_inner_label, out, self, s); }
void* sw_desc_inlined(void* out, void* self, SStr* s) { return sw_set(g_sw_inner_desc, out, self, s); }
}  // namespace

// Each function is taken from vp-symbols.json ("ui_<name>", found by pattern when the patcher
// ran on this build), else from the fixed table for 2.0.101321 when its first bytes still match.
#ifdef _WIN32
bool native_page_init(uint8_t* exe) {
    int from_map = 0;
    for (int i = 0; i < F_COUNT; i++) {
        char sym[64];
        snprintf(sym, sizeof sym, "ui_%s", kFns[i].name);
        uint8_t* p = cinder_symbol_opt(sym);
        if (p) {
            from_map++;
        } else if (memcmp(exe + kFns[i].rva, kFns[i].head, sizeof kFns[i].head) == 0) {
            p = exe + kFns[i].rva;
        } else if (i == F_SW_LABEL && (g_sw_inner_label = (SwInnerStr)cinder_symbol_opt("ui_switch_inner_label"))) {
            p = (uint8_t*)&sw_label_inlined;
        } else if (i == F_SW_DESC && (g_sw_inner_desc = (SwInnerStr)cinder_symbol_opt("ui_switch_inner_description"))) {
            p = (uint8_t*)&sw_desc_inlined;
        } else if (i == F_SPACING) {
            vp_log("native page: spacing not found, using 4px steps");
        } else if (i == F_DEFERRED_ANY) {
            vp_log("native page: deferred not found, zIndex ignored");
        } else if (i == F_UPDATE_ENTITY || i == F_SET_VALUE_CALL) {
            vp_log("native page: %s not found, text options read-only", kFns[i].name);
        } else if (i == F_FIELD_NEW || i == F_FIELD_TEXT || i == F_INPUT_NEW || i == F_INPUT_PLACEHOLDER ||
                   i == F_CHILD_INPUT || i == F_ENTITY_GET) {
            vp_log("native page: %s not found, no text fields (search, text options)", kFns[i].name);
        } else {
            vp_log("native page: %s not found on this build, native pages off", kFns[i].name);
            return false;
        }
        g_fn[i] = p;
    }
    vp_log("native page: %d of %d functions from the symbol map", from_map, (int)F_COUNT);
    g_text_fields = g_fn[F_FIELD_NEW] && g_fn[F_FIELD_TEXT] && g_fn[F_INPUT_NEW] && g_fn[F_INPUT_PLACEHOLDER] &&
                    g_fn[F_CHILD_INPUT] && g_fn[F_ENTITY_GET];
    g_set_value_vtable = find_set_value_vtable(exe);
    if (!g_set_value_vtable) vp_log("native page: set_value closure vtable not found, text options read-only");
    g_token_off = find_token_offset((const uint8_t*)g_fn[F_WNDPROC]);
    vp_log("native page: ready (redraw token at +%#x)", g_token_off);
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
        snprintf(sym, sizeof sym, "ui_%s", kFns[i].name);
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
            vp_log("native page: spacing not found, using 4px steps");
            continue;
        } else if (i == F_DEFERRED_ANY) {
            vp_log("native page: deferred not found, zIndex ignored");
            continue;
        } else if (i == F_UPDATE_ENTITY || i == F_SET_VALUE_CALL) {
            vp_log("native page: %s not found, text options read-only", kFns[i].name);
            continue;
        } else if (i == F_FIELD_NEW || i == F_FIELD_TEXT || i == F_INPUT_NEW || i == F_INPUT_PLACEHOLDER ||
                   i == F_CHILD_INPUT || i == F_ENTITY_GET) {
            vp_log("native page: %s not found, no text fields (search, text options)", kFns[i].name);
            continue;
        } else {
            vp_log("native page: %s not found on this build, native pages off", kFns[i].name);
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
    vp_log("native page: ready (redraw %s)", mac_redraw_init() ? "through App::notify" : "off: ui_app_notify not found");
    g_ready = true;
    return true;
}
#endif

bool native_page_ready() { return g_ready; }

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

// Like native_page_wrap, for an element that is absolutely positioned (a plain wrapper would lay
// out at 0 x 0 and the element be placed against it): the wrapper is absolute too, at the bottom of
// the same parent, full width and `height` tall. `decorate` gets an overlay over the element (also
// absolute, inset 0) rather than the wrapper: painted after the element, its hitbox is the topmost
// one there, so it is "hovered" whenever the element is visible under the mouse (it does not
// occlude, so the element keeps its own hover and clicks), and not under a modal or popout.
// StyleRefinement on 2.0.101321 (see tree_style): position Option<Position> at 0x275 (Relative 0,
// Absolute 1, None 2), inset Edges<Option<Length>> at 0x1c8 (top, right, bottom, left; {u32 tag,
// f32}, tag 0 = px, 0xfffffffe = None), height at 0x1f0.
bool native_page_wrap_bottom(void* any, float height, void (*decorate)(uint8_t* div, void* ctx), void* ctx) {
    if (!g_ready || !any) return false;
    DivBuf d, t;
    column(d, 0);
    uint8_t* inter = *(uint8_t**)(d.b + 8);
    uint8_t* S = inter ? *(uint8_t**)(inter + 0x410) : nullptr;
    if (!S) return false;
    auto len = [&](size_t off, float v) { uint32_t tag = 0; memcpy(S + off, &tag, 4); memcpy(S + off + 4, &v, 4); };
    S[0x275] = 1;
    len(0x1c8 + 8, 0);    // right
    len(0x1c8 + 16, 0);   // bottom
    len(0x1c8 + 24, 0);   // left
    len(0x1f0, height);
    fn<DivChild>(F_CHILD_ANY)(t.b, d.b, any);
    if (decorate) {
        DivBuf o;
        column(o, 0);
        uint8_t* oi = *(uint8_t**)(o.b + 8);
        uint8_t* O = oi ? *(uint8_t**)(oi + 0x410) : nullptr;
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

// Phoenix's global allocator (memory Phoenix frees with its own dealloc). nullptr if not ready.
void* native_alloc(size_t align, size_t size) {
    if (!g_ready) return nullptr;
    return fn<Alloc>(F_ALLOC)(align, size);
}

bool native_page_build(int page, void* out, void* window, void* cx) {
    if (!g_ready || !cx) return false;
    g_app = *(void**)cx;
    g_window = window;
#ifdef _WIN32
    DWORD code = 0;
#else
    mac_redraw_note_view(cx);   // the view this body belongs to: App::notify on it redraws the page
    int code = 0;
#endif
    bool ok = build_guarded(page, out, &code);
    int n = ++g_builds;
    if (!ok) {
        g_ready = false;
#ifdef _WIN32
        vp_log("native page: building page %d faulted (%#lx), native pages off", page, code);
#else
        vp_log("native page: building page %d faulted (exception %d), native pages off", page, code);
#endif
    } else if (n <= 3 || n % 100 == 0) {
        vp_log("native page: built page %d (#%d)", page, n);
    }
    return ok;
}

#ifdef _WIN32
static BOOL CALLBACK redraw_one(HWND h, LPARAM) {
    DWORD pid = 0;
    GetWindowThreadProcessId(h, &pid);
    if (pid != GetCurrentProcessId()) return TRUE;
    wchar_t cls[32];
    if (!GetClassNameW(h, cls, 32) || wcscmp(cls, L"Zed::Window") != 0) return TRUE;
    __try {
        uintptr_t p = (uintptr_t)GetWindowLongPtrW(h, GWLP_USERDATA);
        if (!p) return TRUE;
        uintptr_t rc = *(uintptr_t*)p;
        if (!rc || rc == ~(uintptr_t)0 || *(size_t*)rc == 0) return TRUE;
        PostMessageW(h, 0x405, (WPARAM)*(uint64_t*)(rc + g_token_off), 0);
    } __except (EXCEPTION_EXECUTE_HANDLER) {}
    return TRUE;
}

void native_page_request_redraw() {
    if (!g_token_off) return;
    EnumWindows(redraw_one, 0);
}
#endif  // _WIN32 (macOS: platform/mac/native_page_mac.cpp)

// ------------------------------------------------------------------ element trees
// Plugin elements in Phoenix's UI (ui/ui_inject.cpp): a description made by js/cinder/ui.js,
//   {"t":"div","dir":"row"|"col","st":{...},"click":id,"c":[...]} or {"t":"text","s":"...","st":{...}}
// built from the same Div functions as the pages.
namespace {

size_t g_tree_strings = 0;
const char* tree_text(const std::string& s) {
    // Every distinct text is kept for the session (Phoenix holds &'static str); a plugin that
    // renders ever-changing text stops getting new text past the cap instead of growing forever.
    if (g_tree_strings > 20000) return "";
    size_t before = g_pool_keys.size();
    const char* p = pooled(s);
    if (g_pool_keys.size() != before) g_tree_strings++;
    return p;
}

void bare_row(DivBuf& out) {
    fn<DivNew>(F_DIV)(out.b, &kLoc);
    div_map(out, F_FLEX);
    div_map(out, F_ITEMS_CENTER);
}

void set_gap(DivBuf& d, float px) {
    DivBuf t;
    fn<DivGap>(F_GAP)(t.b, d.b, px);
    memcpy(d.b, t.b, kDiv);
}

void tree_style(DivBuf& d, const nlohmann::json& st);   // below

// Text inputs in element trees ({"t":"input","id":..,"ph":..,"v":..}): one Phoenix text field per
// id, made the first time the id is drawn and kept (like the settings fields). Every build compares
// the field's text with the last text reported: a change is typing and goes to the listener (JS
// onChange); a "v" from JS that differs from both is pushed into the field (a controlled value).
// Needs the App and Window of the render (native_tree_set_context); without them the placeholder
// is drawn as text.
// "sent" holds the last texts reported to JS: a "v" found there is JS catching up with typing that
// has gone further since, not a new value, and must not overwrite the field.
struct alignas(16) TreeInput { uint8_t entity[0x20]; std::string synced, pushed; std::deque<std::string> sent; };
std::unordered_map<std::string, TreeInput*> g_tree_inputs;   // id -> field (leaked)
void* g_tree_app = nullptr;
void* g_tree_window = nullptr;
void (*g_tree_input_cb)(const std::string& id, const std::string& text) = nullptr;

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
    TreeInput*& f = g_tree_inputs[id];
    if (!f) {
        f = new TreeInput{};
        fn<FieldNew>(F_FIELD_NEW)(f->entity, app, g_tree_window);
        if (!v.empty()) entity_field_set(app, f->entity, v);
        f->synced = f->pushed = v;
    } else {
        std::string cur;
        if (entity_field_text(app, f->entity, cur)) {
            bool echo = has_v && std::find(f->sent.begin(), f->sent.end(), v) != f->sent.end();
            if (has_v && !f->sent.empty() && v == f->sent.back()) f->sent.clear();   // JS caught up
            if (cur != f->synced) {
                f->synced = cur;
                f->sent.push_back(cur);
                if (f->sent.size() > 8) f->sent.pop_front();
                if (g_tree_input_cb) g_tree_input_cb(id, cur);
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
    fn<InputNew>(F_INPUT_NEW)(a.b, f->entity);
    SStr phs = sstr(tree_text(ph));
    fn<InputStr>(F_INPUT_PLACEHOLDER)(b.b, a.b, &phs);
    DivBuf box, t;
    column(box, 0);
    fn<DivChild>(F_CHILD_INPUT)(t.b, box.b, b.b);
    memcpy(box.b, t.b, kDiv);
    const nlohmann::json& st = n.contains("st") && n["st"].is_object() ? n["st"] : kEmpty;
    tree_style(box, st);
    add_div(out, box);
}

void build_tree(DivBuf& out, const nlohmann::json& n, int depth, void (*click)(uint8_t*, uint64_t)) {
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
                build_tree(cd, c, depth + 1, click);
                add_layered(out, cd, c.contains("st") && c["st"].is_object() ? c["st"] : kEmpty);
            }
        }
    }
    uint64_t id = n.value("click", (uint64_t)0);
    tree_style(out, st);
    if (id && click) {
        // "ptr": onClick / onContextMenu (pointer cursor, mouse-down listener); "hv": onMouseEnter /
        // onMouseLeave (mouse-move listener). Older descriptions have neither: a click.
        bool ptr = n.value("ptr", 1) != 0, hv = n.value("hv", 0) != 0;
        if (ptr) {
            click(out.b, id);
            uint8_t* inter = *(uint8_t**)(out.b + 8);
            uint8_t* S = inter ? *(uint8_t**)(inter + 0x410) : nullptr;   // kStyleBox
            if (S) S[0x27d] = 5;   // kCursor: pointer
        }
        if (hv) ui_inject_add_hover(out.b, id);
    }
}

// CSS-like style on a box, written straight into the Div's StyleRefinement (gpui's Styled setters
// are inlined in Phoenix). Layout on 2.0.101321: Interactivity at *(div+8), its boxed base style at
// *(interactivity+0x410). Lengths are {u32 tag, f32}: tag 0 = px (2 = fraction); colours Hsla.
constexpr size_t kStyleBox = 0x410;
constexpr size_t kTextColor = 0x88, kFontWeight = 0x30, kFontSize = 0x38, kPadding = 0x198, kMargin = 0x218,
                 kWidth = 0x1e8, kHeight = 0x1f0, kBackground = 0x150, kRadius = 0x130, kJustify = 0x27c,
                 kAlignItems = 0x279, kCursor = 0x27d, kOverflowX = 0x270, kOverflowY = 0x271, kMaxHeight = 0x210;
// position: Option<Position> (taffy: Relative 0, Absolute 1; 2 = None); inset: Edges<Option<Length>>
// top, right, bottom, left (unset sides keep their None). Found by native_page_wrap_bottom's test:
// an absolute box with right/bottom/left 0 spans its parent's width at the bottom.
constexpr size_t kPosition = 0x275, kInset = 0x1c8;
// Interactivity: element_id (Option<ElementId>; tag byte 0xff = None, 2 = Name with a SmolStr at +8),
// seen in mana's Scroll component (0x98d8050), which gives its div the id "mana-scroll" when it has
// none. gpui keeps a scrolled element's offset in element state, which needs an id.
constexpr size_t kElementId = 0x390;

void put_len(uint8_t* p, uint32_t tag, float v) { memcpy(p, &tag, 4); memcpy(p + 4, &v, 4); }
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
bool num(const nlohmann::json& st, const char* k, float& out) {
    auto it = st.find(k);
    if (it == st.end() || !it->is_number()) return false;
    out = it->get<float>();
    return true;
}
void edges(uint8_t* S, size_t off, const nlohmann::json& st, const char* k) {
    auto it = st.find(k);
    if (it == st.end() || !it->is_array() || it->size() != 4) return;
    for (int i = 0; i < 4; i++) if ((*it)[i].is_number()) put_len(S + off + i * 8, 0, (*it)[i].get<float>());
}

void tree_style(DivBuf& d, const nlohmann::json& st) {
#ifndef _WIN32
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
    if (num(st, "size", v)) put_len(S + kFontSize, 0, v);
    if (num(st, "weight", v)) put_len(S + kFontWeight, 1, v);   // Option<f32>: tag 1 = Some
    edges(S, kPadding, st, "p");
    edges(S, kMargin, st, "m");
    if (st.value("fullWidth", 0)) put_len(S + kWidth, 2, 1.0f);
    else if (num(st, "w", v)) put_len(S + kWidth, 0, v);
    if (num(st, "h", v)) put_len(S + kHeight, 0, v);
    if (num(st, "bg", v)) {
        memset(S + kBackground, 0, 0x48);   // Solid, sRGB, then the colour
        put_hsla(S + kBackground + 8, st["bg"].get<uint32_t>());
    }
    if (num(st, "radius", v)) for (int i = 0; i < 4; i++) put_len(S + kRadius + i * 8, 0, v);
    if (st.value("center", 0)) { S[kJustify] = 4; S[kAlignItems] = 4; }
    // taffy's enums: JustifyContent start 0, end 1, flex-start 2, flex-end 3, center 4, stretch 5,
    // space-between 6, space-evenly 7, space-around 8; AlignItems ... center 4, baseline 5, stretch 6.
    float jv, av;
    if (num(st, "justify", jv) && jv >= 0 && jv <= 8) S[kJustify] = (uint8_t)jv;
    if (num(st, "align", av) && av >= 0 && av <= 6) S[kAlignItems] = (uint8_t)av;
    if (st.value("pointer", 0)) S[kCursor] = 5;
    if (num(st, "maxh", v)) put_len(S + kMaxHeight, 0, v);
    if (num(st, "pos", v) && (v == 0 || v == 1)) S[kPosition] = (uint8_t)v;
    if (auto it = st.find("inset"); it != st.end() && it->is_array() && it->size() == 4)
        for (int i = 0; i < 4; i++) if ((*it)[i].is_number()) put_len(S + kInset + i * 8, 0, (*it)[i].get<float>());
    if (st.value("clip", 0)) { S[kOverflowX] = 2; S[kOverflowY] = 2; }   // Overflow::Hidden
    // Scrolling (Overflow::Scroll on y) needs an element id; "sid" is a stable one from cinder/ui.js
    // (at most 23 bytes, so the SmolStr is inline and nothing needs freeing).
    std::string sid = st.value("sid", std::string());
    if (st.value("scroll", 0) && !sid.empty() && sid.size() < 0x18) {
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

void native_page_set_expand_listener(void (*fn)(const std::string& plugin, bool open)) { g_expand_cb = fn; }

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
        if (plugin != ps[i].name) continue;
        { std::lock_guard<std::mutex> lk(g_expand_mu); if (open) g_expanded.insert(i); else g_expanded.erase(i); }
        if (g_expand_cb) g_expand_cb(ps[i].name, open);
        native_page_request_redraw();
        return true;
    }
    return false;
}
void native_tree_set_context(void* app, void* window) { g_tree_app = app; g_tree_window = window; }
void native_tree_set_input_listener(void (*fn)(const std::string& id, const std::string& text)) { g_tree_input_cb = fn; }

bool native_tree_build(const nlohmann::json& node, void* any_out, void (*click)(uint8_t* div, uint64_t id)) {
    if (!g_ready || !any_out || !node.is_object()) return false;
    DivBuf d;
    build_tree(d, node, 0, click);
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
