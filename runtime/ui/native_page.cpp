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
#include <windows.h>
#include <algorithm>
#include <atomic>
#include <cstdint>
#include <cstring>
#include <mutex>
#include <string>
#include <unordered_set>
#include "core/plugins.h"
#include "core/settings.h"
#include "ui/native_page.h"
extern void vp_log(const char* fmt, ...);

namespace {

// ------------------------------------------------------------------ Phoenix functions

enum Fn {
    F_DIV, F_FLEX, F_FLEX_COL, F_GAP, F_SPACING, F_CHILD_DIV, F_CHILD_STR, F_DIV_INTO_ANY,
    F_SW_NEW, F_SW_LABEL, F_SW_DESC, F_SW_ROW, F_ALLOC, F_WNDPROC, F_COUNT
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
};

void* g_fn[F_COUNT] = {};
bool g_ready = false;
uint32_t g_token_off = 0;   // validation token offset in the GPUI window (wParam of 0x405)

// Sizes (bytes) of the values the builders move; buffers get slack on top.
constexpr size_t kDiv = 0x88, kSwitch = 0x258, kAny = 0x20;

struct alignas(16) DivBuf { uint8_t b[0x100]; };
struct alignas(16) SwitchBuf { uint8_t b[0x280]; };
struct alignas(16) AnyBuf { uint8_t b[0x40]; };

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

// Rc<dyn Fn(&bool, &mut Window, &mut App)>: RcBox {strong, weak, capture}. Phoenix frees the box
// with its own allocator once the Switch is dropped, so it comes from alloc_or_oom.
struct Capture { uint64_t action; };
constexpr uint64_t kActionTest = 0, kActionPlugin = 1ull << 32;   // kActionPlugin | index

void __fastcall on_switch(Capture* self, uint8_t checked, void* window, void* app);
const void* const kSwitchVtable[6] = {nullptr, (void*)sizeof(Capture), (void*)8,
                                      (void*)&on_switch, (void*)&on_switch, (void*)&on_switch};
bool g_test_flag = false;

void set_on_change(uint8_t* sw, uint64_t action) {
    uint64_t* rc = (uint64_t*)fn<Alloc>(F_ALLOC)(8, 0x10 + sizeof(Capture));
    rc[0] = 1; rc[1] = 1; rc[2] = action;
    *(void**)(sw + 0x240) = rc;
    *(const void**)(sw + 0x248) = kSwitchVtable;
}

void __fastcall on_switch(Capture* self, uint8_t checked, void*, void*) {
    uint64_t a = self->action;
    if (a == kActionTest) {
        g_test_flag = checked != 0;
        vp_log("native page: test switch -> %d", (int)checked);
    } else if ((a & ~0xffffffffull) == kActionPlugin) {
        const auto& ps = cinder_plugins();
        size_t i = (size_t)(a & 0xffffffff);
        if (i < ps.size()) {
            bool ok = cinder_setting_set_bool(ps[i].name, "enabled", checked != 0);
            vp_log("native page: %s enabled -> %d%s", ps[i].name, (int)checked, ok ? "" : " (not saved)");
        }
    }
    native_page_request_redraw();
}

// ------------------------------------------------------------------ building

// div() + flex + flex_col (+ gap): a vertical stack.
void column(DivBuf& out, float gap_token) {
    DivBuf a, b;
    fn<DivNew>(F_DIV)(a.b, &kLoc);
    fn<DivMap>(F_FLEX)(b.b, a.b);
    fn<DivMap>(F_FLEX_COL)(a.b, b.b);
    if (gap_token > 0) {
        float px = fn<Spacing>(F_SPACING)((uint8_t)gap_token);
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
    set_on_change(b.b, action);
    DivBuf row;
    fn<SwRow>(F_SW_ROW)(row.b, b.b);
    add_div(parent, row);
}

void build_cinder(DivBuf& root) {
    add_text(root, "Cinder: plugins for Discord's new desktop app.");
    add_text(root, "Plugins and themes are in the pages below. Changes save at once.");
    add_switch(root, "cinder-native-test", g_test_flag, "Test switch", "Proves Cinder's native settings work.", kActionTest);
}

void build_plugins(DivBuf& root) {
    const auto& ps = cinder_plugins();
    std::vector<size_t> order(ps.size());
    for (size_t i = 0; i < order.size(); i++) order[i] = i;
    std::sort(order.begin(), order.end(), [&](size_t a, size_t b) { return _stricmp(ps[a].name, ps[b].name) < 0; });
    for (size_t i : order) {
        const PluginDef& p = ps[i];
        const std::string& id = intern(std::string("cinder-pl-") + p.name);
        bool on = cinder_plugin_enabled(p.name, p.enabledByDefault);
        add_switch(root, id.c_str(), on, p.name, p.description, kActionPlugin | i);
    }
}

void build_themes(DivBuf& root) {
    add_text(root, "Themes are coming soon.");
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

std::atomic<int> g_builds{0};
}  // namespace

bool native_page_init(uint8_t* exe) {
    for (int i = 0; i < F_COUNT; i++) {
        uint8_t* p = exe + kFns[i].rva;
        if (memcmp(p, kFns[i].head, sizeof kFns[i].head) != 0) {
            vp_log("native page: %s does not match this build, native pages off", kFns[i].name);
            return false;
        }
        g_fn[i] = p;
    }
    g_token_off = find_token_offset((const uint8_t*)g_fn[F_WNDPROC]);
    vp_log("native page: ready (redraw token at +%#x)", g_token_off);
    g_ready = true;
    return true;
}

bool native_page_ready() { return g_ready; }

bool native_page_build(int page, void* out) {
    if (!g_ready) return false;
    DWORD code = 0;
    bool ok = build_guarded(page, out, &code);
    int n = ++g_builds;
    if (!ok) {
        g_ready = false;
        vp_log("native page: building page %d faulted (%#lx), native pages off", page, code);
    } else if (n <= 3 || n % 100 == 0) {
        vp_log("native page: built page %d (#%d)", page, n);
    }
    return ok;
}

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
