// Plugin modals (Vencord's openModal) in Phoenix's own workspace modal layer. See docs/modal-research.md.
//
// Phoenix opens and closes modals through its hook table (static, RVA 0x1c6d73d8):
//   +0x658 open(&WeakEntity<Workspace>, String* key, ModalHandle* h, has_opts, opts_vt, App*)
//          updates the Workspace and stores key and handle (both moved).
//   +0x698 close(&WeakEntity<Workspace>, key ptr, key len, App*) closes the modal with that key.
// ModalHandle = {Entity (0x20), render fn, type name &str}; the layer calls render(out AnyElement*,
// h, Window*, App*) when it draws the modal. Cinder's render ignores the entity (a FieldState, made
// only to give the modal an owner) and builds the tree of slot "modal:<key>" (cinder/ui.js).
//
// Both calls update the Workspace, so they must not run inside a render (the chat bar hook is one):
// requests are queued and run from a Cinder message-only window, made on the UI thread, whose
// messages the UI thread's pump delivers between frames. The same window's timer notices modals
// Phoenix closed itself (a click on the backdrop): their backing entity is released.
#include <windows.h>
#include <atomic>
#include <cstdint>
#include <cstring>
#include <deque>
#include <functional>
#include <mutex>
#include <string>
#include <unordered_map>
#include <vector>
#include "json.hpp"
#include "MinHook.h"
#include "core/symbols.h"
#include "ui/native_page.h"

extern void vp_log(const char* fmt, ...);
extern uint8_t* cinder_exe_base();
std::shared_ptr<const nlohmann::json> ui_inject_slot(const std::string& name);   // ui/ui_inject.cpp
void ui_inject_add_press(uint8_t* div, uint64_t id);                             // ui/ui_inject.cpp
bool native_page_new_entity(void* out, void* app, void* window);                 // ui/native_page.cpp

namespace {
constexpr uintptr_t kHooksRva = 0x1c6d73d8, kOpenSlot = 0x658, kCloseSlot = 0x698;
constexpr uintptr_t kOpenFnRva = 0x649d330, kCloseFnRva = 0x649b6e0, kOptsVtRva = 0x11624c60;
constexpr UINT kMsgWork = WM_APP + 77;
constexpr UINT_PTR kPollTimer = 1, kRetryTimer = 2;
const char kModalType[] = "leyline::modal::ModalView";
const char kKeyPrefix[] = "cinder:";

// Modal keys are Phoenix's small string (0x18 bytes: inline below tag 0x18, else an Arc<str>), made
// with its own constructor 0xaefc9a9(out, ptr, len), which copies the bytes.
struct KeyStr { uint8_t b[0x18]; };
using KeyNewFn = void (*)(KeyStr* out, const char* ptr, size_t len);
constexpr uintptr_t kKeyNewRva = 0xaefc9a9;
constexpr uint8_t kKeyNewHead[16] = {0x41, 0x57, 0x41, 0x56, 0x56, 0x57, 0x53, 0x48, 0x83, 0xec, 0x40, 0x4c, 0x89, 0xc7, 0x48, 0x89};
KeyNewFn g_key_new = nullptr;
struct ModalHandle { uint8_t entity[0x20]; void* render; const char* type; size_t type_len; };
static_assert(sizeof(ModalHandle) == 0x38, "ModalHandle layout");
using OpenFn = void (*)(const void* workspace, KeyStr* key, ModalHandle* h, uint64_t has_opts, const void* opts_vt, void* app);
using CloseFn = void (*)(const void* workspace, const char* key, size_t len, void* app);

OpenFn g_open = nullptr;
CloseFn g_close = nullptr;
const void* g_opts_vt = nullptr;
std::atomic<void*> g_window{nullptr}, g_app{nullptr};
HWND g_msg_hwnd = nullptr;
void (*g_closed_listener)(const std::string& key) = nullptr;

std::mutex g_mu;
struct Request { bool open; std::string key; std::function<void(const void* ws, void* app, void* window)> fn; ULONGLONG until = 0; };
std::deque<Request> g_requests;
struct Open { std::string key; uint8_t entity[0x20]; };
std::unordered_map<uint64_t, Open> g_open_modals;   // backing entity id -> modal

// open's first argument is a borrowed handle to the window's Workspace entity: {u32 generation,
// u32 index, Weak<entity map>*, TypeId}. Phoenix keeps them in closures, not in the Window, so Cinder
// takes one from Phoenix's own lookup (0x697fcd6: handle -> Option<Entity<Workspace>>, used by every
// workspace action): the last handle it resolved is kept. Borrowed only, never dropped by Cinder.
constexpr uintptr_t kLookupRva = 0x697fcd6;
constexpr uint8_t kLookupHead[16] = {0x56, 0x57, 0x48, 0x83, 0xec, 0x68, 0x48, 0x89, 0xce, 0x48, 0x8d, 0x7c, 0x24, 0x20, 0x48, 0x89};
using LookupFn = void* (*)(void* out, const void* handle);

LookupFn g_lookup_orig = nullptr;
alignas(8) uint8_t g_ws[0x20];
std::atomic<bool> g_ws_ok{false};

void* lookup_hook(void* out, const void* handle) {
    void* r = g_lookup_orig(out, handle);
    if (out && handle && *(const uint32_t*)out != 0) {
        std::lock_guard<std::mutex> lk(g_mu);
        if (!g_ws_ok) vp_log("modal: workspace handle captured");
        memcpy(g_ws, handle, sizeof g_ws);
        g_ws_ok = true;
    }
    return r;
}

// Whether the entity of handle h is still alive: its slot in the entity map ({count, generation}
// per index, as Phoenix's own upgrade 0x9b93e00 reads it) still has its generation and a count.
// Read only; the map outlives every entity.
bool entity_alive(const uint8_t* h) {
    __try {
        uint32_t gen = *(const uint32_t*)h, idx = *(const uint32_t*)(h + 4);
        const uint8_t* map = *(const uint8_t* const*)(h + 8);
        if (!map || map == (const uint8_t*)~0ull) return false;
        const uint8_t* slots = *(const uint8_t* const*)(map + 0x20);
        uint64_t len = *(const uint64_t*)(map + 0x28);
        if (idx >= len) return false;
        const uint8_t* e = slots + (size_t)idx * 16;
        return *(const uint32_t*)(e + 8) == gen && *(const volatile uint64_t*)e > 0;
    } __except (EXCEPTION_EXECUTE_HANDLER) {
        return true;   // unknown: keep it, closeModal still works
    }
}

void* render_modal(void* out, const ModalHandle* h, void* window, void* app) {
    uint64_t id = 0;
    memcpy(&id, h->entity, 8);
    std::string key;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        auto it = g_open_modals.find(id);
        if (it != g_open_modals.end()) key = it->second.key;
    }
    // Always write an element: the layer draws whatever this returns.
    static const nlohmann::json empty = nlohmann::json::parse(R"({"t":"div","dir":"col","st":{},"c":[]})");
    std::shared_ptr<const nlohmann::json> tree;
    if (!key.empty()) tree = ui_inject_slot("modal:" + key);
    native_tree_set_context(app, window);   // text inputs in the modal
    if (!tree || !native_tree_build(*tree, out, &ui_inject_add_press)) native_tree_build(empty, out, &ui_inject_add_press);
    native_tree_set_context(nullptr, nullptr);
    return out;
}

void workspace(uint8_t (&ws)[0x20]) {
    std::lock_guard<std::mutex> lk(g_mu);
    memcpy(ws, g_ws, sizeof ws);
}

void open_now(const std::string& key) {
    void* w = g_window.load();
    void* app = g_app.load();
    if (!g_open || !g_key_new || !w || !app || !g_ws_ok) { vp_log("modal: cannot open %s (not ready)", key.c_str()); return; }
    ModalHandle h{};
    if (!native_page_new_entity(h.entity, app, w)) { vp_log("modal: no backing entity"); return; }
    h.render = (void*)&render_modal;
    h.type = kModalType;
    h.type_len = sizeof kModalType - 1;
    uint64_t id = 0;
    memcpy(&id, h.entity, 8);
    Open o{key, {}};
    memcpy(o.entity, h.entity, sizeof o.entity);
    std::string k = kKeyPrefix + key;
    KeyStr rk{};
    g_key_new(&rk, k.data(), k.size());
    alignas(8) uint8_t ws[0x20];
    workspace(ws);
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_open_modals[id] = o;
    }
    g_open(ws, &rk, &h, 1, g_opts_vt, app);
    SetTimer(g_msg_hwnd, kPollTimer, 250, nullptr);
    native_page_request_redraw();
}

void close_now(const std::string& key) {
    void* app = g_app.load();
    if (!g_close || !app || !g_ws_ok) return;
    std::string k = kKeyPrefix + key;
    alignas(8) uint8_t ws[0x20];
    workspace(ws);
    g_close(ws, k.data(), k.size(), app);
    native_page_request_redraw();
    // The poll reports it closed once Phoenix has released the modal.
}

// Modals whose backing entity is gone were closed (by Cinder or by Phoenix): report them.
void poll() {
    std::vector<std::string> closed;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        for (auto it = g_open_modals.begin(); it != g_open_modals.end();) {
            if (entity_alive(it->second.entity)) { ++it; continue; }
            closed.push_back(it->second.key);
            it = g_open_modals.erase(it);
        }
        if (g_open_modals.empty()) KillTimer(g_msg_hwnd, kPollTimer);
    }
    for (auto& k : closed) if (g_closed_listener) g_closed_listener(k);
}

LRESULT CALLBACK msg_proc(HWND hwnd, UINT m, WPARAM wp, LPARAM lp) {
    if (m == kMsgWork) {
        std::deque<Request> todo;
        {
            std::lock_guard<std::mutex> lk(g_mu);
            todo.swap(g_requests);
        }
        for (auto& r : todo) {
            if (r.fn) {
                void* w = g_window.load();
                void* app = g_app.load();
                if (!w || !app || !g_ws_ok) {
                    // The Workspace handle comes with Phoenix's next workspace action: wait for it a bit.
                    if (GetTickCount64() < r.until) {
                        static bool told = false;
                        if (!told) { told = true; vp_log("modal: UI request waits for the workspace handle (first navigation)"); }
                        std::lock_guard<std::mutex> lk(g_mu);
                        g_requests.push_back(std::move(r));
                        SetTimer(hwnd, kRetryTimer, 100, nullptr);
                    } else vp_log("modal: UI request dropped (no workspace handle yet)");
                    continue;
                }
                alignas(8) uint8_t ws[0x20];
                workspace(ws);
                r.fn(ws, app, w);
            } else r.open ? open_now(r.key) : close_now(r.key);
        }
        return 0;
    }
    if (m == WM_TIMER && wp == kPollTimer) { poll(); return 0; }
    if (m == WM_TIMER && wp == kRetryTimer) { KillTimer(hwnd, kRetryTimer); PostMessageW(hwnd, kMsgWork, 0, 0); return 0; }
    return DefWindowProcW(hwnd, m, wp, lp);
}

bool request(bool open, const std::string& key) {
    if (!g_msg_hwnd || key.empty()) return false;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_requests.push_back({open, key, nullptr});
    }
    return PostMessageW(g_msg_hwnd, kMsgWork, 0, 0) != 0;
}

}  // namespace

// From a render hook on the UI thread: the Window and App to open modals with, and (once) the
// message window, made here so that it belongs to the UI thread.
void modal_capture(void* window, void* app) {
    if (!window || !app) return;
    g_window = window;
    g_app = app;
    if (g_msg_hwnd) return;
    static bool checked = false;
    if (checked) return;
    checked = true;   // the hook table is filled after Cinder installs: check it at the first render
    uint8_t* exe = cinder_exe_base();
    void* open = exe ? *(void**)(exe + kHooksRva + kOpenSlot) : nullptr;
    void* close = exe ? *(void**)(exe + kHooksRva + kCloseSlot) : nullptr;
    if (!exe || open != exe + kOpenFnRva || close != exe + kCloseFnRva) {
        vp_log("modal: modal hooks not as expected on this build, modals off");
        return;
    }
    g_open = (OpenFn)open;
    g_close = (CloseFn)close;
    g_opts_vt = exe + kOptsVtRva;
    WNDCLASSW wc{};
    wc.lpfnWndProc = msg_proc;
    wc.hInstance = GetModuleHandleW(nullptr);
    wc.lpszClassName = L"CinderModalMsg";
    RegisterClassW(&wc);
    g_msg_hwnd = CreateWindowExW(0, wc.lpszClassName, L"", 0, 0, 0, 0, 0, HWND_MESSAGE, nullptr, wc.hInstance, nullptr);
    vp_log("modal: %s", g_msg_hwnd ? "ready" : "no message window, modals off");
}

bool modal_ready() { return g_msg_hwnd && g_ws_ok; }
bool modal_request_open(const std::string& key) { return modal_ready() && request(true, key); }
bool modal_request_close(const std::string& key) { return request(false, key); }
void modal_set_closed_listener(void (*fn)(const std::string& key)) { g_closed_listener = fn; }
// The SmolStr constructor (symbol smol_str_new), resolved at install; null when absent.
void* modal_key_new() { return (void*)g_key_new; }

// Runs fn on the UI thread between frames (like modal open/close: not inside a render), with the
// window's Workspace handle (borrowed), the App and the Window.
bool modal_run_ui(std::function<void(const void* ws, void* app, void* window)> fn) {
    if (!g_msg_hwnd || !fn) return false;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_requests.push_back({false, std::string(), std::move(fn), GetTickCount64() + 2000});
    }
    return PostMessageW(g_msg_hwnd, kMsgWork, 0, 0) != 0;
}

// Hooks Phoenix's workspace lookup to learn the Workspace handle (see g_ws).
bool modal_install() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return false;
    uint8_t* p = cinder_symbol_opt("workspace_lookup");
    if (!p && memcmp(exe + kLookupRva, kLookupHead, sizeof kLookupHead) == 0) p = exe + kLookupRva;
    if (!p) { vp_log("modal: workspace lookup not found on this build, modals off"); return false; }
    MH_STATUS st = MH_CreateHook(p, (void*)&lookup_hook, (void**)&g_lookup_orig);
    if (st == MH_OK) st = MH_EnableHook(p);
    vp_log("modal: lookup hook @ +%#llx: %s", (unsigned long long)(p - exe), MH_StatusToString(st));
    uint8_t* kn = cinder_symbol_opt("smol_str_new");
    if (!kn && memcmp(exe + kKeyNewRva, kKeyNewHead, sizeof kKeyNewHead) == 0) kn = exe + kKeyNewRva;
    g_key_new = (KeyNewFn)kn;
    if (!kn) vp_log("modal: key constructor not found on this build, modals off");
    return st == MH_OK;
}
