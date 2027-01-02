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
// requests are queued and run between frames on the UI thread. Windows: a Cinder message-only
// window, made on the UI thread, whose messages the UI thread's pump delivers between frames.
// Linux: a detour on GPUI's per-frame closure (symbol window_request_frame), which runs before
// anything renders, in each frame Phoenix draws. At rest it draws none for up to a minute, so a request
// also wakes the UI thread (ui/frame_wake.h, platform/linux/ui_task.cpp), which then does the same.
// Both also poll for modals Phoenix closed itself (a click on the backdrop): their backing entity is
// released.
#include <windows.h>
#include "core/seh.h"
#include <atomic>
#include <chrono>
#include <cstdint>
#include <cstring>
#include <deque>
#include <functional>
#include <mutex>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <vector>
#include "json.hpp"
#include "MinHook.h"
#include "core/symbols.h"
#include "ui/native_page.h"
#include "ui/modal_queue.h"
#include "ui/redraw_plan.h"
#include "ui/refresh_gate.h"
#include "ui/themes.h"
#ifndef _WIN32
#include "platform/linux/ui_task.h"
#include "ui/entity_slot.h"
#include "ui/frame_wake.h"
#endif

#include "core/log.h"
#include "core/hook_batch.h"
std::shared_ptr<const nlohmann::json> ui_inject_slot(const std::string& name);   // ui/ui_inject.cpp
void ui_inject_add_press(uint8_t* div, uint64_t id);                             // ui/ui_inject.cpp
bool native_page_new_entity(void* out, void* app, void* window);                 // ui/native_page.cpp
void native_page_read_entity(const void* entity, void* app);                      // ui/native_page.cpp
bool native_page_build_modal(const std::string& key, void* out, void* window, void* app);   // ui/native_page.cpp
void native_page_modal_closed(const std::string& key);                           // ui/native_page.cpp
bool native_page_modal_scroll_stale();                                            // ui/native_page.cpp

namespace {
constexpr uintptr_t kHooksRva = 0x1c6d73d8, kOpenSlot = 0x658, kCloseSlot = 0x698;
constexpr uintptr_t kOpenFnRva = 0x649d330, kCloseFnRva = 0x649b6e0, kOptsVtRva = 0x11624c60;
constexpr UINT kMsgWork = WM_APP + 77;
constexpr UINT_PTR kPollTimer = 1, kRetryTimer = 2, kClickTimer = 3, kRefreshTimer = 4, kViewsTimer = 5, kChannelsTimer = 6, kBarTimer = 7, kRowsTimer = 8;
constexpr UINT kMsgWheel = WM_APP + 78, kMsgClick = WM_APP + 79, kMsgRefresh = WM_APP + 80, kMsgViews = WM_APP + 81, kMsgChannels = WM_APP + 82, kMsgBar = WM_APP + 83, kMsgView = WM_APP + 84;
const char kModalType[] = "leyline::modal::ModalView";
const char kKeyPrefix[] = "cinder:";

// Modal keys are Phoenix's small string (0x18 bytes: inline below tag 0x18, else an Arc<str>), made
// with its own constructor 0xaefc9a9(out, ptr, len), which copies the bytes.
struct KeyStr { uint8_t b[0x18]; };
using KeyNewFn = void (*)(KeyStr* out, const char* ptr, size_t len);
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
void (*g_drawn_listener)(const std::string& key) = nullptr;

std::mutex g_mu;
struct Request { bool open; std::string key; std::function<void(const void* ws, void* app, void* window)> fn; ULONGLONG until = 0; };
std::deque<Request> g_requests;
struct Open { std::string key; uint8_t entity[0x20]; bool drawn = false; };
std::unordered_map<uint64_t, Open> g_open_modals;   // backing entity id -> modal
RedrawViews g_views;   // the same ids, for redraws (UI thread only: no g_mu inside Phoenix's updates)
std::unordered_set<std::string> g_broken;           // keys whose modal could not be drawn: closed, not opened again (UI thread)
bool request(bool open, const std::string& key);

// The between-frames hand-off (see the top). wake() asks for the queue to run at the next chance.
bool handoff_ok();
bool wake();
void start_poll();
void stop_poll();
void retry_soon();

// open's first argument is a borrowed handle to the window's Workspace entity: {u32 generation,
// u32 index, Weak<entity map>*, TypeId}. Phoenix keeps them in closures, not in the Window, so Cinder
// takes one from Phoenix's own lookup (0x697fcd6: handle -> Option<Entity<Workspace>>, used by every
// workspace action): the last handle it resolved is kept. Borrowed only, never dropped by Cinder.
using LookupFn = void* (*)(void* out, const void* handle);

LookupFn g_lookup_orig = nullptr;
alignas(8) uint8_t g_ws[0x20];   // under g_mu
std::atomic<uint64_t> g_ws_id{0};   // its entity id (first 8 bytes), for notify_drawer without g_mu
std::atomic<bool> g_ws_ok{false};
bool g_ws_hooked = false;   // Phoenix's lookup is hooked

// Before Phoenix's first workspace action Cinder has no handle from the lookup, so it finds the
// Workspace entity itself (on the UI thread, between frames). On 2.0.101321 App keeps its entities
// as a slot vector at App+0x30 (ptr) / +0x38 (len), 24 bytes a slot: a word (0 for the Workspace),
// then the Box<dyn Any> (data, vtable); App+0x68 is the entity ref-count map that handles point to. The
// Workspace's TypeId is the constant Phoenix's lookup compares handles with (its pcmpeqb operand).
// Found by matching a captured handle against App; checked live (a menu on the Friends page right
// after start, before any navigation). The same on Linux 2.0.101686 (the scan gave the handle
// Phoenix's lookup later resolved); should a build differ, lookup_hook logs it and takes Phoenix's.
// Liveness comes from the ref-count slot, not the entity slot (on Linux from both, ui/entity_slot.h). The handle made here is borrowed
// like a captured one: it is never dropped, so it takes no weak count.
constexpr size_t kAppEntities = 0x30, kAppEntitiesLen = 0x38, kAppRefCounts = 0x68, kSlot = 24;
uint8_t g_ws_type[16];
bool g_ws_type_ok = false;
bool g_ws_found = false;   // g_ws came from find_workspace (not yet confirmed by the lookup)
// type_id returns the 16-byte TypeId through a hidden out pointer on both Windows and Linux (Linux
// 2.0.101686, Workspace's: mov rax, rdi; movups xmm0, [TypeId]; movups [rdi], xmm0; ret), so the
// out pointer comes first and self second.
using TypeIdFn = void (*)(uint8_t* out16, const void* self);

void find_ws_type(const uint8_t* lookup) {
    // lookup+0x37: 66 0f 74 05 <disp32>  pcmpeqb xmm0, [rip+disp]
    for (int o = 0; o < 0x60; o++) {
        if (memcmp(lookup + o, "\x66\x0f\x74\x05", 4) != 0) continue;
        int32_t disp;
        memcpy(&disp, lookup + o + 4, 4);
        memcpy(g_ws_type, lookup + o + 8 + disp, 16);
        g_ws_type_ok = true;
        return;
    }
    vp_log("modal: Workspace type not found in the lookup, menus wait for the first navigation");
}

bool find_workspace(uint8_t (&out)[0x20]) {
    uint8_t* app = (uint8_t*)g_app.load();
    uint8_t* exe = cinder_exe_base();
    if (!app || !exe || !g_ws_type_ok) return false;
    SEH_TRY {
        uint8_t* end = cinder_exe_end();
        const uint8_t* ents = *(const uint8_t* const*)(app + kAppEntities);
        uint64_t len = *(const uint64_t*)(app + kAppEntitiesLen);
        uint8_t* refs = *(uint8_t* const*)(app + kAppRefCounts);
        if (!ents || !refs || len == 0 || len > 10000000) return false;
        const uint8_t* rslots = *(const uint8_t* const*)(refs + 0x20);
        uint64_t rlen = *(const uint64_t*)(refs + 0x28);
        for (uint64_t i = 0; i < len && i < rlen; i++) {
            const uint8_t* slot = ents + i * kSlot;
#ifndef _WIN32
            if (!entity_slot_taken(slot, rslots + i * 16)) continue;   // it keeps what it held, a closed Workspace too
#endif
            const void* data = *(const void* const*)(slot + 8);
            void* const* vt = *(void* const* const*)(slot + 16);
            if (!data || (uint8_t*)vt < exe || (uint8_t*)vt >= end) continue;
            // A Box<dyn Any> vtable is {drop, size, align, type_id}: check its shape before calling
            // type_id, in case an update moved these App fields to something else.
            uintptr_t size = (uintptr_t)vt[1], align = (uintptr_t)vt[2];
            if (size == 0 || size > (1u << 20) || align == 0 || align > 4096 || (align & (align - 1))) continue;
            uint8_t* f = (uint8_t*)vt[3];
            if (f < exe || f >= end) continue;
            uint8_t tid[16] = {};
            ((TypeIdFn)f)(tid, data);
            if (memcmp(tid, g_ws_type, 16) != 0) continue;
            const uint8_t* r = rslots + i * 16;
            uint32_t gen = *(const uint32_t*)(r + 8);
            if (*(const uint64_t*)r == 0) continue;   // no strong handle left: being released
            uint32_t idx = (uint32_t)i;
            memcpy(out, &gen, 4);
            memcpy(out + 4, &idx, 4);
            memcpy(out + 8, &refs, 8);
            memcpy(out + 16, g_ws_type, 16);
            return true;
        }
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        return false;
    }
    return false;
}

bool entity_alive(const uint8_t* h);   // below

// Makes sure g_ws is set (UI thread only). On Linux also that its window is still there: requests run
// between frames too, so with no window at all, when Discord lives on in the tray. The Window seen last
// is gone with that window, and what needs one waits for the next that is drawn.
bool ensure_ws() {
#ifndef _WIN32
    if (g_ws_ok) {
        uint8_t ws[0x20];
        {
            std::lock_guard<std::mutex> lk(g_mu);
            memcpy(ws, g_ws, sizeof ws);
        }
        if (entity_alive(ws)) return true;
        g_window = nullptr;
        g_ws_id.store(0, std::memory_order_relaxed);
        g_ws_ok = false;
        vp_log("modal: the workspace's window was closed");
    }
#endif
    if (g_ws_ok) return true;
    uint8_t h[0x20];
    if (!find_workspace(h)) return false;
    std::lock_guard<std::mutex> lk(g_mu);
    if (!g_ws_ok) {
        memcpy(g_ws, h, sizeof g_ws);
        g_ws_id.store(*(const uint64_t*)h, std::memory_order_relaxed);
        g_ws_ok = true;
        g_ws_found = true;
        vp_log("modal: workspace handle found in the app's entities");
    }
    return true;
}

void* lookup_hook(void* out, const void* handle) {
    void* r = g_lookup_orig(out, handle);
    if (out && handle && *(const uint32_t*)out != 0) {
        std::lock_guard<std::mutex> lk(g_mu);
        if (!g_ws_ok) vp_log("modal: workspace handle captured");
        else if (g_ws_found && memcmp(g_ws, handle, sizeof g_ws) != 0) {
            // The handle found in App's entities was not this one: those offsets are off on this build.
            vp_log("modal: the workspace handle found at start differs from Phoenix's, using Phoenix's");
        }
        g_ws_found = false;
#ifndef _WIN32
        // A new window's, and the old one was closed: what needs a Window waits for the next draw, as in ensure_ws.
        if (g_ws_ok && memcmp(g_ws, handle, 8) != 0 && !entity_alive(g_ws)) g_window = nullptr;
#endif
        memcpy(g_ws, handle, sizeof g_ws);
        g_ws_id.store(*(const uint64_t*)g_ws, std::memory_order_relaxed);
        g_ws_ok = true;
    }
    return r;
}

// Whether the entity of handle h is still alive: its slot in the entity map ({count, generation}
// per index, as Phoenix's own upgrade 0x9b93e00 reads it) still has its generation and a count.
// Read only; the map outlives every entity.
bool entity_alive(const uint8_t* h) {
    SEH_TRY {
        uint32_t gen = *(const uint32_t*)h, idx = *(const uint32_t*)(h + 4);
        const uint8_t* map = *(const uint8_t* const*)(h + 8);
        if (!map || map == (const uint8_t*)~0ull) return false;
        const uint8_t* slots = *(const uint8_t* const*)(map + 0x20);
        uint64_t len = *(const uint64_t*)(map + 0x28);
        if (idx >= len) return false;
        const uint8_t* e = slots + (size_t)idx * 16;
        return *(const uint32_t*)(e + 8) == gen && *(const volatile uint64_t*)e > 0;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) {
        return true;   // unknown: keep it, closeModal still works
    }
}

// 1 built, 0 not (native pages are off), -1 a fault.
int build_tree_guarded(const nlohmann::json* tree, void* out) {
    SEH_TRY {
        return native_tree_build(*tree, out, &ui_inject_add_press) ? 1 : 0;
    } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return -1; }
}
bool empty_guarded(void* out) {
    SEH_TRY { return native_empty_element(out); } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}

double g_build_ms = 0, g_build_max = 0;   // CINDER_DIAG: render_modal's own time (frame_diag)
uint32_t g_build_n = 0;
bool g_frame_diag = false;   // CINDER_DIAG (Linux: set in modal_install)
void* render_modal_inner(void* out, const ModalHandle* h, void* window, void* app);
std::chrono::steady_clock::time_point g_frame_t0, g_build_t0, g_build_t1;   // CINDER_DIAG
bool g_built_this_frame = false;
void* render_modal(void* out, const ModalHandle* h, void* window, void* app) {
    if (!g_frame_diag) return render_modal_inner(out, h, window, app);
    g_build_t0 = std::chrono::steady_clock::now();
    void* r = render_modal_inner(out, h, window, app);
    g_build_t1 = std::chrono::steady_clock::now();
    double ms = std::chrono::duration<double, std::milli>(g_build_t1 - g_build_t0).count();
    g_build_ms += ms; g_build_n++; if (ms > g_build_max) g_build_max = ms;
    g_built_this_frame = true;
    return r;
}
// The first time its content is in a frame.
void say_drawn(uint64_t id) {
    std::string key;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        auto it = g_open_modals.find(id);
        if (it == g_open_modals.end() || it->second.drawn) return;
        it->second.drawn = true;
        key = it->second.key;
    }
    if (g_drawn_listener) g_drawn_listener(key);
}
void* render_modal_inner(void* out, const ModalHandle* h, void* window, void* app) {
    // So that a notify reaches this view: Cinder's own (notify_views on Linux), and Phoenix's for its elements in
    // here when the mouse enters or leaves one (on Windows a switch kept its hover colour until something else drew it).
    native_page_read_entity(h->entity, app);
    uint64_t id = 0;
    memcpy(&id, h->entity, 8);
    std::string key;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        auto it = g_open_modals.find(id);
        if (it != g_open_modals.end()) key = it->second.key;
    }
    // Always write an element: the layer draws whatever this returns.
    if (!key.empty() && native_page_build_modal(key, out, window, app)) return out;
    std::shared_ptr<const nlohmann::json> tree;
    // A tree that faulted is not built again in the frames until its modal is closed.
    if (!key.empty() && !g_broken.count(key)) tree = ui_inject_slot("modal:" + key);
    native_tree_set_context(app, window);   // text inputs in the modal
    native_tree_set_window(tree ? &key : nullptr);
    int built = tree ? build_tree_guarded(tree.get(), out) : 0;
    native_tree_set_window(nullptr);
    native_tree_set_context(nullptr, nullptr);
    if (built == 1) { say_drawn(id); return out; }
    // An empty box over Discord helps nobody: this modal is closed, and the plugin hears of it as of
    // any other close. The others go on, unless the fault turned the native pages off.
    if (!key.empty() && (built < 0 || !native_page_ready()) && g_broken.insert(key).second) {
        vp_log("modal: %s %s, it is closed", key.c_str(), built < 0 ? "faulted" : "can't be drawn (the native pages are off)");
        request(false, key);   // queued: it runs after this frame
    }
    if (!empty_guarded(out)) {
        static bool told = false;
        if (!told) { told = true; vp_log("modal: an empty element faulted too"); }   // nothing valid to hand back
    }
    return out;
}

void workspace(uint8_t (&ws)[0x20]) {
    std::lock_guard<std::mutex> lk(g_mu);
    memcpy(ws, g_ws, sizeof ws);
}

// False when the modal could not be opened (drain reports it closed).
bool open_now(const std::string& key) {
    void* w = g_window.load();
    void* app = g_app.load();
    if (!g_open || !g_key_new || !w || !app || !g_ws_ok) { vp_log("modal: cannot open %s (not ready)", key.c_str()); return false; }
    if (!native_page_ready()) { vp_log("modal: %s is not opened, the native pages are off", key.c_str()); return false; }
    if (g_broken.count(key)) { vp_log("modal: %s is not opened, it could not be drawn before", key.c_str()); return false; }
    ModalHandle h{};
    if (!native_page_new_entity(h.entity, app, w)) { vp_log("modal: no backing entity"); return false; }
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
    g_views.opened(id);
    g_open(ws, &rk, &h, 1, g_opts_vt, app);
    start_poll();
    native_page_request_page_redraw();
    return true;
}

void close_now(const std::string& key) {
    void* app = g_app.load();
    if (!g_close || !app || !g_ws_ok) return;
    std::string k = kKeyPrefix + key;
    alignas(8) uint8_t ws[0x20];
    workspace(ws);
    g_close(ws, k.data(), k.size(), app);
    native_page_request_page_redraw();
    // The poll reports it closed once Phoenix has released the modal.
}

// Tells the native pages and JS that the modal of key is closed, unless another one of that key is open
// or about to be: a modal's close is noticed up to 250 ms late (poll), after the next one's open. UI
// thread, g_mu not held.
void report_closed(const std::string& key) {
    {
        std::lock_guard<std::mutex> lk(g_mu);
        if (modal_key_in_use(g_open_modals, g_requests, key)) return;
    }
    native_page_modal_closed(key);
    if (g_closed_listener) g_closed_listener(key);
}

// Modals whose backing entity is gone were closed (by Cinder or by Phoenix): report them.
void poll() {
    std::vector<std::string> closed;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        for (auto it = g_open_modals.begin(); it != g_open_modals.end();) {
            if (entity_alive(it->second.entity)) { ++it; continue; }
            closed.push_back(it->second.key);
            g_views.closed(it->first);
            it = g_open_modals.erase(it);
        }
        if (g_open_modals.empty()) stop_poll();
    }
    for (auto& k : closed) report_closed(k);
}

// An open request that could not be carried out: reported as a modal that closed, so the plugin
// card that asked for it (native_page) and JS do not think it is open. UI thread, g_mu not held.
void closed_unopened(const std::string& key) { report_closed(key); }

// Runs the queued requests (UI thread, between frames).
void drain() {
    {
        std::deque<Request> todo;
        {
            std::lock_guard<std::mutex> lk(g_mu);
            todo.swap(g_requests);
        }
        size_t requeued = 0;   // waiting opens put back in front this pass (modal_queue.h)
        for (auto& r : todo) {
            if (r.fn || r.open) {
                const bool ws_ok = ensure_ws();   // first: it forgets a Window that was closed
                void* w = g_window.load();
                void* app = g_app.load();
                if (!w || !app || !ws_ok) {
                    // The Workspace handle comes with Phoenix's next workspace action: wait for it a bit.
                    if (GetTickCount64() < r.until) {
                        static bool told = false;
                        if (!told) { told = true; vp_log("modal: UI request waits for the workspace handle (first navigation)"); }
                        std::lock_guard<std::mutex> lk(g_mu);
                        // A waiting open goes back in front, after those put back before it this pass:
                        // a close of its key queued meanwhile (JS thread) must come after it to cancel it.
                        if (r.fn) g_requests.push_back(std::move(r));
                        else modal_requeue_open(g_requests, requeued, std::move(r));
                        retry_soon();
                    } else {
                        static bool said = false;
                        if (!said) { said = true; vp_log("modal: UI request dropped (no workspace handle yet)"); }
                        if (!r.fn) closed_unopened(r.key);
                    }
                    continue;
                }
                if (!r.fn) {
                    if (!open_now(r.key)) closed_unopened(r.key);
                    continue;
                }
                alignas(8) uint8_t ws[0x20];
                workspace(ws);
                r.fn(ws, app, w);
            } else {
                // An open of this key still waiting for the Workspace handle would otherwise open
                // after this close: it is cancelled and reported closed.
                bool cancelled = false;
                {
                    std::lock_guard<std::mutex> lk(g_mu);
                    cancelled = modal_cancel_waiting_opens(g_requests, requeued, r.key);
                }
                if (cancelled) closed_unopened(r.key);
                ensure_ws();
                close_now(r.key);
            }
        }
    }
}

#ifdef _WIN32
// A wheel over an open modal moves its body's scroll offset, but Phoenix's settings views are
// cached and nothing repaints them, so the body looks stuck until something else redraws. (Linux
// sees the offset change from its frame hook, native_page_modal_scroll_stale; on Windows the poll timer
// asks that, for a scrollbar the last build couldn't place yet: the first layout's sizes.) Typing into a text field in a modal has the same problem: the field's
// text changes, but the cached view isn't redrawn until the next mouse move. So while a modal is
// open, each wheel or key message on Phoenix's UI thread asks for one redraw, coalesced: it is
// posted after the message, so gpui has applied the scroll or the keystroke by then.
// A click (a switch, a select, the +/- of a number) asks for redraws for a short while after the
// button comes up instead of one: what it changed can take a few frames to settle (a switch's knob
// and colour), and the forced frames keep coming until it has. See modal_refresh_from_event for the
// redraw of the modal's cached view itself.
std::atomic<bool> g_modal_open{false}, g_wheel_pending{false}, g_click_pending{false};
WheelRefresh g_wheel_refresh;   // UI thread
HHOOK g_wheel_hook = nullptr;
constexpr ULONGLONG kClickRedrawMs = 300;   // redraws after a click, every kClickTickMs
constexpr UINT kClickTickMs = 16;
ULONGLONG g_click_until = 0;   // UI thread
std::atomic<bool> g_settle{false};   // a switch moves with the next refresh of the modal (modal_refresh_change_soon)
bool g_click_changed = false;  // UI thread: the click changed something in the modal (modal_refresh_from_event)
LRESULT CALLBACK wheel_hook(int code, WPARAM wp, LPARAM lp) {
    if (code == HC_ACTION && wp == PM_REMOVE && g_modal_open.load(std::memory_order_relaxed)) {
        UINT m = ((const MSG*)lp)->message;
        bool wheel = m == WM_MOUSEWHEEL || m == WM_MOUSEHWHEEL || m == 0x024E /* WM_POINTERWHEEL */ ||
                     m == 0x024F /* WM_POINTERHWHEEL */;
        bool key = m == WM_KEYDOWN || m == WM_SYSKEYDOWN || m == WM_CHAR || m == WM_UNICHAR ||
                   m == WM_IME_COMPOSITION || m == WM_IME_CHAR;
        bool click = m == WM_LBUTTONUP || m == 0x0247 /* WM_POINTERUP */;
        if (wheel) g_wheel_refresh.note(GetTickCount64());
        if ((wheel || key) && !g_wheel_pending.exchange(true) && !PostMessageW(g_msg_hwnd, kMsgWheel, 0, 0))
            g_wheel_pending = false;
        if (click && !g_click_pending.exchange(true))
            PostMessageW(g_msg_hwnd, kMsgClick, 0, 0);
    }
    return CallNextHookEx(g_wheel_hook, code, wp, lp);
}

RefreshGate g_refresh_gate, g_views_gate, g_channels_gate, g_bar_gate{200};
void refresh_open_modal(HWND hwnd);   // below
void refresh_views(HWND hwnd);
void refresh_channels(HWND hwnd);
void refresh_bar(HWND hwnd);
void refresh_single();
LRESULT CALLBACK msg_proc(HWND hwnd, UINT m, WPARAM wp, LPARAM lp) {
    if (m == kMsgWork) { drain(); return 0; }
    if (m == kMsgRefresh) {
        // Posted refreshes can keep the lower priority poll timer from running.
        poll();
        refresh_open_modal(hwnd);
        return 0;
    }
    if (m == WM_TIMER && wp == kRefreshTimer) { KillTimer(hwnd, kRefreshTimer); refresh_open_modal(hwnd); return 0; }
    if (m == kMsgViews) { refresh_views(hwnd); return 0; }
    if (m == WM_TIMER && (wp == kViewsTimer || wp == kRowsTimer)) { KillTimer(hwnd, wp); refresh_views(hwnd); return 0; }
    if (m == kMsgChannels) { refresh_channels(hwnd); return 0; }
    if (m == WM_TIMER && wp == kChannelsTimer) { KillTimer(hwnd, kChannelsTimer); refresh_channels(hwnd); return 0; }
    if (m == kMsgBar) { refresh_bar(hwnd); return 0; }
    if (m == kMsgView) { refresh_single(); return 0; }
    if (m == WM_TIMER && wp == kBarTimer) { KillTimer(hwnd, kBarTimer); refresh_bar(hwnd); return 0; }
    if (m == kMsgWheel) {
        g_wheel_pending = false;
        if (!g_modal_open.load(std::memory_order_relaxed)) return 0;
        // A frame alone can reuse the modal from before the first turn.
        if (g_wheel_refresh.take() && !g_refresh_gate.wait(GetTickCount64())) refresh_open_modal(hwnd);
        else native_page_request_redraw();
        return 0;
    }
    if (m == kMsgClick) {   // a new click starts the while again
        g_click_pending = false;
        g_click_until = GetTickCount64() + kClickRedrawMs;
        native_page_request_redraw();
        SetTimer(hwnd, kClickTimer, kClickTickMs, nullptr);
        return 0;
    }
    if (m == WM_TIMER && wp == kClickTimer) {
        const bool open = g_modal_open.load(std::memory_order_relaxed);
        if (open && GetTickCount64() < g_click_until) { native_page_request_redraw(); return 0; }
        KillTimer(hwnd, kClickTimer);
        // The frames above draw the modal's cached view, which is from the moment the switch began to move: the last
        // one clicked kept looking as before. Built once more, now that it has settled.
        if (std::exchange(g_click_changed, false) && open) refresh_open_modal(hwnd);
        else native_page_request_redraw();
        return 0;
    }
    if (m == WM_TIMER && wp == kPollTimer) {
        poll();
        if (g_modal_open.load(std::memory_order_relaxed) && native_page_modal_scroll_stale()) refresh_open_modal(hwnd);
        return 0;
    }
    if (m == WM_TIMER && wp == kRetryTimer) { KillTimer(hwnd, kRetryTimer); PostMessageW(hwnd, kMsgWork, 0, 0); return 0; }
    return DefWindowProcW(hwnd, m, wp, lp);
}

bool handoff_ok() { return g_msg_hwnd != nullptr; }
bool wake() { return g_msg_hwnd && PostMessageW(g_msg_hwnd, kMsgWork, 0, 0) != 0; }
void start_poll() { g_modal_open = true; SetTimer(g_msg_hwnd, kPollTimer, 250, nullptr); }
void stop_poll() {
    g_modal_open = false;
    g_wheel_refresh = {};
    KillTimer(g_msg_hwnd, kPollTimer);
    KillTimer(g_msg_hwnd, kClickTimer);
    g_click_changed = false;
    g_settle = false;
    KillTimer(g_msg_hwnd, kRefreshTimer);
    g_refresh_gate.drop();
}

// A Cinder modal is drawn inside a cached view, which a forced frame redraws as it was unless
// something notified it. A setting changed in one of Cinder's callbacks (a switch, a select, the +/-
// of a number) notifies nothing, so the modal kept its old drawing (the switch flipped in
// settings.json, not on screen) until the next mouse move changed a hover. Linux notifies the
// modal's view (notify_drawer); Windows has no App::notify symbol, so App::refresh_windows, as the theme
// switches use from the same callbacks: every view renders again in the next frame.
using RefreshFn = void (*)(void* app);
RefreshFn g_refresh_win = nullptr;

bool refresh_guarded(void* app) {
    SEH_TRY { g_refresh_win(app); return true; } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}
// The same for what changes on its own while the modal is open (modal_refresh_soon): on the UI
// thread, between frames, as themes.cpp and tooltip.cpp refresh from there. The refresh is only
// pushed here; the frame asked for runs the update that applies it.
void refresh_open_modal(HWND hwnd) {
    if (!g_modal_open.load(std::memory_order_relaxed)) { g_refresh_gate.drop(); return; }
    const ULONGLONG now = GetTickCount64();
    if (const uint64_t wait = g_refresh_gate.wait(now)) { SetTimer(hwnd, kRefreshTimer, (UINT)wait, nullptr); return; }
    g_refresh_gate.begin(now);
    void* app = g_app.load();
    if (app && g_refresh_win && !refresh_guarded(app)) {
        g_refresh_win = nullptr;
        vp_log("modal: refreshing the windows faulted, an open modal redraws on input only");
    }
    // From this refresh on, which may have waited for its turn. Once: the last refresh does not ask again.
    if (g_settle.exchange(false)) {
        g_click_changed = true;
        if (!g_click_pending.exchange(true) && !PostMessageW(hwnd, kMsgClick, 0, 0)) g_click_pending = false;
    }
    native_page_request_redraw();
}
// App::notify(app, entity id low, high): draws anew every view that read the entity. Phoenix's server list and member
// list keep what they built through a refresh of all windows, so those are told by the entities they show.
using NotifyFn = void (*)(void* app, uint32_t lo, uint32_t hi);
NotifyFn g_notify = nullptr;
std::atomic<uint64_t> g_rail{0}, g_members{0}, g_channels{0};   // the views' ids, as last drawn; 0: not drawn yet
bool notify_guarded(void* app, uint64_t id) {
    SEH_TRY { g_notify(app, (uint32_t)id, (uint32_t)(id >> 32)); return true; } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { return false; }
}
void notify_view(void* app, const std::atomic<uint64_t>& at) {
    const uint64_t id = at.load(std::memory_order_relaxed);
    if (!id || !g_notify || notify_guarded(app, id)) return;
    g_notify = nullptr;
    vp_log("redraw: App::notify faulted, what plugins add to lists shows when Phoenix builds them again");
}
void notify_views(void* app) {
    for (std::atomic<uint64_t>* at : {&g_rail, &g_members, &g_channels}) notify_view(app, *at);
}
// The channel list alone (modal_redraw_channels): people type all the time, which is no reason to draw every view anew.
void refresh_channels(HWND hwnd) {
    const ULONGLONG now = GetTickCount64();
    if (const uint64_t wait = g_channels_gate.wait(now)) { SetTimer(hwnd, kChannelsTimer, (UINT)wait, nullptr); return; }
    g_channels_gate.begin(now);
    if (void* app = g_app.load()) notify_view(app, g_channels);
    native_page_request_redraw();
}
// The bar over a message (modal_refresh_bar). A frame is enough: Phoenix builds the bars in each.
void refresh_bar(HWND hwnd) {
    const ULONGLONG now = GetTickCount64();
    if (const uint64_t wait = g_bar_gate.wait(now)) { SetTimer(hwnd, kBarTimer, (UINT)wait, nullptr); return; }
    g_bar_gate.begin(now);
    native_page_request_redraw();
}
// Single views (modal_redraw_view).
SingleViews& g_redraw_views = *new SingleViews;
std::atomic<bool> g_view_asked{false};
void refresh_single() {
    g_view_asked = false;
    const std::vector<uint64_t> ids = g_redraw_views.take();
    void* app = g_app.load();
    if (!app || ids.empty()) return;
    for (uint64_t id : ids) notify_view(app, std::atomic<uint64_t>(id));
    native_page_request_redraw();
}
// Phoenix's own views too, with or without a modal (modal_refresh_views).
void refresh_views(HWND hwnd) {
    const ULONGLONG now = GetTickCount64();
    if (const uint64_t wait = g_views_gate.wait(now)) { SetTimer(hwnd, kViewsTimer, (UINT)wait, nullptr); return; }
    g_views_gate.begin(now);
    void* app = g_app.load();
    if (app && g_refresh_win && !refresh_guarded(app)) {
        g_refresh_win = nullptr;
        vp_log("modal: refreshing the windows faulted, what plugins add to rows shows when Phoenix draws them again");
    }
    if (app) notify_views(app);
    native_page_request_redraw();
}
void retry_soon() { SetTimer(g_msg_hwnd, kRetryTimer, 100, nullptr); }
#else
// GPUI's request-frame closure, FnMut::call_mut(self, &RequestFrameOptions): no entity is leased
// when it starts. The detour costs two relaxed loads a frame when Cinder has nothing to do.
using FrameFn = void (*)(void* self, void* opts);
FrameFn g_frame_orig = nullptr;
std::atomic<bool> g_frame_hooked{false}, g_work{false}, g_polling{false};
std::atomic<bool> g_poll_owed{false};   // a frame came too soon after the last poll()
std::atomic<uint64_t> g_retry_at{0};
uint64_t g_next_poll = 0;
using RefreshFn = void (*)(void* app);
RefreshFn g_refresh = nullptr;   // gpui App::refresh_windows
// gpui App::notify(app, entity id lo, hi): redraws the views that rendered the entity, and the views
// they are in (notify_front: which ones). Such a frame can still take longer than 16 ms
// (docs/modal-research.md §10), so it is asked for once per change.
using NotifyFn = void (*)(void* app, uint32_t lo, uint32_t hi);
NotifyFn g_notify = nullptr;

// Redraws on request and while typing (Linux). ui/redraw_plan.h says what each frame redraws:
// - Cinder's own page or modal (native_page_request_page_redraw): App::notify on the view it is
//   drawn in: a Cinder modal's own view and the Workspace around it, else the settings view.
//   Phoenix's other views are reused.
// - The chat bar's plugin elements (modal_redraw_pane): the chat panes; the server list's (modal_redraw_rail): its view.
// - Any draw at all, for what waits for a render (modal_redraw_any, a toast): the Workspace.
// - Everything (native_page_request_redraw): a forced frame (RequestFrameOptions' force_render,
//   field request_frame_force), as on macOS (platform/mac/frame_mac.mm).
// A request also asks g_wake for a frame, as an idle Phoenix draws none.
// Typing: Phoenix's text input notifies the field's entity on each key, but the views that draw
// Cinder's fields never observe those entities (Phoenix's own views do), so typed text showed only
// at the next redraw for some other reason. App::notify is hooked: a notify of one of Cinder's
// fields also asks for the view that draws it, in the next frame. Not at once: gpui draws a window
// that is out of date before it handles the next key, so each key of quick typing cost a whole draw
// that no frame ever showed (18 draws for 2 frames in one log). The hook costs a load when Cinder has
// no fields.
int64_t g_force_off = -1;
RedrawPlan g_redraw;
std::atomic<uint64_t> g_view{0};   // the settings view's entity id (lo | hi << 32), 0: none yet
// The chat panes' views (their bars hold the slot "chatbar-buttons"), two with a thread open beside its channel: weak
// handles as in g_ws (UI thread only). g_pane_known: there was one.
struct Pane { uint8_t view[0x20]; };
std::vector<Pane> g_panes;
std::atomic<bool> g_pane_known{false};
std::atomic<uint64_t> g_rail{0};   // the server list's (the slot "serverlist-above"), 0: none yet
std::atomic<bool> g_rail_due{false};
SingleViews& g_redraw_views = *new SingleViews;
constexpr int kMaxFields = 64;
uint64_t g_fields[kMaxFields];      // Cinder's text fields' entity ids (UI thread only)
int g_nfields = 0;
uint32_t g_ticks = 0, g_notifies = 0, g_field_notifies = 0, g_forced = 0, g_woken = 0;   // CINDER_DIAG

// What waits for a frame or for the UI thread, and the wake for it. Never destroyed (its thread).
bool waits_for_frame() { return g_redraw.waiting() || g_work.load() || g_poll_owed.load(); }
void wake_ui() { ui_task_post(); }
FrameWake& g_wake = *new FrameWake(&wake_ui, &waits_for_frame);

void notify_id(void* app, uint64_t id) {
    if (id && app && g_notify) g_notify(app, (uint32_t)id, (uint32_t)(id >> 32));
}
// UI thread, App not borrowed by Cinder: notifies the view Cinder's content is drawn in. No locks:
// App::notify runs inside Phoenix's updates. lookup_hook rewrites g_ws (under g_mu) whenever
// Phoenix resolves a Workspace handle, so the id is read from g_ws_id, never torn.
void notify_views(void* app, bool front_only) {
    g_views.each(front_only, g_polling.load(std::memory_order_relaxed), g_ws_id.load(std::memory_order_relaxed),
                 g_view.load(std::memory_order_relaxed), [app](uint64_t id) { notify_id(app, id); });
}
// An open Cinder modal and the settings page under it too (a plugin's settings open over the
// Plugins page).
void notify_drawer(void* app) { notify_views(app, false); }
// The same for a change in the front one only: typing, or a modal's own content.
void notify_front(void* app) { notify_views(app, true); }
// A scrolled modal's scrollbar.
void redraw_modal(void* app) {
    if (g_notify && g_ws_ok) notify_front(app);
    else g_refresh(app);
}

// The detour on App::notify (g_notify is the original once hooked).
void* g_notify_app = nullptr;   // UI thread only, as g_drew
bool g_drew = false;            // Phoenix asked for a frame
void notify_hook(void* app, uint32_t lo, uint32_t hi) {
    g_notify_app = app;
    g_notify(app, lo, hi);
    if (g_frame_diag) g_notifies++;
    int n = g_nfields;
    if (!n) return;
    uint64_t id = (uint64_t)lo | (uint64_t)hi << 32;
    for (int i = 0; i < n; i++) {
        if (g_fields[i] != id) continue;
        if (g_frame_diag) g_field_notifies++;
        if (g_frame_hooked) { g_redraw.want_front(); g_wake.ask(GetTickCount64()); }
        else notify_drawer(app);
        return;
    }
}

// CINDER_DIAG: the time of every frame that draws (> 1 ms), in four kinds: Phoenix's own with no
// Cinder modal open and with one, those Cinder asked for one view (a page, a modal, its scroll), and
// those it asked for the whole window; with render_modal's own time. Logged every 2 s that drew.
// A view notified from the frame hook is drawn by the next frame, so that frame is the one counted.
struct FrameDiag { uint32_t n[4] = {}, slow[4] = {}, split_n = 0; double ms[4] = {}, cpu[4] = {}, max[4] = {}, before = 0, after = 0; uint64_t since = 0; } g_fd;
// cpu: the UI thread's own time in the frame. Much less than the frame's: the machine was busy, or
// the frame waited (for the GPU, a lock).
double thread_cpu_ms() {
    timespec t;
    clock_gettime(CLOCK_THREAD_CPUTIME_ID, &t);
    return t.tv_sec * 1e3 + t.tv_nsec / 1e6;
}
void frame_diag(int k, double ms, double cpu) {
    if (g_built_this_frame) {   // where a frame that built the modal spent its time
        auto end = std::chrono::steady_clock::now();
        g_fd.before += std::chrono::duration<double, std::milli>(g_build_t0 - g_frame_t0).count();
        g_fd.after += std::chrono::duration<double, std::milli>(end - g_build_t1).count();
        g_fd.split_n++;
        g_built_this_frame = false;
    }
    if (ms > 1.0) {
        g_fd.n[k]++; g_fd.ms[k] += ms; g_fd.cpu[k] += cpu;
        if (ms > g_fd.max[k]) g_fd.max[k] = ms;
        if (ms > 16.0) g_fd.slow[k]++;
    }
    uint64_t now = GetTickCount64();
    if (!g_fd.since) g_fd.since = now;
    if (now - g_fd.since < 2000) return;
    static const char* const kind[4] = {"no modal", "modal open", "one view for Cinder", "whole window for Cinder"};
    for (int i = 0; i < 4; i++)
        if (g_fd.n[i])
            vp_log("diag: frames (%s): %u drawn, avg %.2f ms (cpu %.2f), max %.2f, %u over 16 ms", kind[i], g_fd.n[i],
                   g_fd.ms[i] / g_fd.n[i], g_fd.cpu[i] / g_fd.n[i], g_fd.max[i], g_fd.slow[i]);
    if (g_build_n)
        vp_log("diag: modal builds: %u (avg %.2f ms, max %.2f); frames with a build: %.2f ms before it, %.2f after",
               g_build_n, g_build_ms / g_build_n, g_build_max, g_fd.split_n ? g_fd.before / g_fd.split_n : 0.0,
               g_fd.split_n ? g_fd.after / g_fd.split_n : 0.0);
    vp_log("diag: frame hook: %u calls; App::notify %u (of Cinder's text fields %u); forced %u; woken %u",
           g_ticks, g_notifies, g_field_notifies, g_forced, g_woken);
    g_ticks = g_notifies = g_field_notifies = g_forced = g_woken = 0;
    g_build_ms = g_build_max = 0; g_build_n = 0;
    g_fd = FrameDiag{};
    g_fd.since = now;
}

// UI thread, outside Phoenix's updates: a frame soon, though nothing changed.
void ask_frame() {
    void* app = g_app.load();
    if (!app || !ensure_ws()) return;
    notify_id(app, g_ws_id.load(std::memory_order_relaxed));
    ui_update_end(app);
}

// UI thread, between frames: the requests and the poll that are due.
void run_waiting(uint64_t now) {
    if (g_work.load(std::memory_order_relaxed)) {
        const uint64_t retry = g_retry_at.load(std::memory_order_relaxed);
        if (retry == 0 || now >= retry) {
            g_work = false;
            g_retry_at = 0;
            drain();
        } else g_wake.look_at(retry);
    }
    if (!g_polling.load(std::memory_order_relaxed)) g_poll_owed.store(false, std::memory_order_relaxed);
    else if (now >= g_next_poll) {
        g_next_poll = now + 250;
        g_poll_owed.store(false, std::memory_order_relaxed);
        poll();
    } else {   // Phoenix's last frame may be the one in which it let go of a modal
        g_poll_owed.store(true, std::memory_order_relaxed);
        g_wake.look_at(g_next_poll);
    }
}
// g_wake's task: UI thread, App not borrowed, no frame on its way. What needs none is done here, and one
// is asked for when something waits for it.
void on_wake() {
    if (g_frame_diag) g_woken++;
    if (g_work.load(std::memory_order_relaxed) || g_poll_owed.load(std::memory_order_relaxed)) run_waiting(GetTickCount64());
    if (g_redraw.waiting()) ask_frame();
}

bool g_redraw_asked = false;   // the previous frame notified a view, which this one draws (frame_diag's kind 2)
void frame_hook(void* self, void* opts) {
    int kind = g_redraw_asked ? 2 : 0;
    g_redraw_asked = false;
    if (g_frame_diag) g_ticks++;
    g_wake.frame(GetTickCount64());
    // Before a chat or Cinder's own page was drawn, the App is known from App::notify; asked from the second frame on, as
    // the first has drawn with the theme then.
    void* shown = g_app.load(std::memory_order_relaxed);
    themes_look(shown ? shown : g_drew ? g_notify_app : nullptr);
    g_drew = true;
    if (RedrawFrame f = g_redraw.next(); f.any()) {
        if (f.window && g_force_off >= 0 && opts) {
            ((uint8_t*)opts)[g_force_off] = 1;   // the caller's options, moved into this call
            if (g_frame_diag) g_forced++;
        }
        void* app = g_app.load();
        if (f.page) notify_drawer(app);
        if (f.front) notify_front(app);
        if (f.pane)
            for (const Pane& p : g_panes)
                if (entity_alive(p.view)) notify_id(app, *(const uint64_t*)p.view);
        if (g_rail_due.exchange(false)) notify_id(app, g_rail.load(std::memory_order_relaxed));
        if (f.view) for (uint64_t id : g_redraw_views.take()) notify_id(app, id);
        if (f.workspace) notify_id(app, g_ws_id.load(std::memory_order_relaxed));
        if (f.window) kind = 3;
        else g_redraw_asked = true;
    }
    if (g_work.load(std::memory_order_relaxed) || g_polling.load(std::memory_order_relaxed)) {
        run_waiting(GetTickCount64());
        if (g_polling.load(std::memory_order_relaxed) && !kind) kind = 1;
        // Before the frame too: a scroll since the last frame is drawn a frame sooner.
        if (g_polling.load(std::memory_order_relaxed) && g_refresh && native_page_modal_scroll_stale())
            if (void* app = g_app.load()) { redraw_modal(app); g_redraw_asked = true; }
    }
    std::chrono::steady_clock::time_point t0;
    double cpu0 = 0;
    if (g_frame_diag) { g_frame_t0 = t0 = std::chrono::steady_clock::now(); cpu0 = thread_cpu_ms(); }
    g_frame_orig(self, opts);
    if (g_frame_diag)
        frame_diag(kind, std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count(),
                   thread_cpu_ms() - cpu0);
    // A modal is open: after the frame, whether its scrollbar is still out of date (see
    // native_page_modal_scroll_stale). Checked after, not before: a scroll already makes gpui redraw
    // the modal in that frame, and only what that frame left stale (the first layout's sizes, a
    // scroll after the build) needs one more, from the next frame.
    if (g_polling.load(std::memory_order_relaxed) && g_refresh && native_page_modal_scroll_stale())
        if (void* app = g_app.load()) { redraw_modal(app); ui_update_end(app); g_redraw_asked = true; }
    // The second frame of a request, or one asked for meanwhile: on its own Phoenix may draw none.
    if (g_redraw.waiting()) { ask_frame(); g_redraw_asked = true; }
}

bool handoff_ok() { return g_frame_hooked.load(); }
bool wake() {
    if (!g_frame_hooked) return false;
    g_work = true;
    g_wake.ask(GetTickCount64());
    return true;
}
void start_poll() { g_next_poll = GetTickCount64() + 250; g_polling = true; }
void stop_poll() { g_polling = false; }
void retry_soon() {
    const uint64_t at = GetTickCount64() + 100;
    g_retry_at = at;
    g_work = true;
    g_wake.look_at(at);
}
#endif

bool request(bool open, const std::string& key) {
    if (!handoff_ok() || key.empty()) return false;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        // An open waits up to 2 s for the Workspace handle, as modal_run_ui's requests do.
        g_requests.push_back({open, key, nullptr, open ? GetTickCount64() + 2000 : 0});
    }
    return wake();
}

}  // namespace

// The App last seen by a render hook (null before the first): for paint-time calls that need it
// (core/inline_icons.cpp on Linux, where paint_line is not passed one).
void* modal_app() { return g_app.load(); }

// From a render hook on the UI thread: the Window and App to open modals with, and (once) the
// message window, made here so that it belongs to the UI thread.
void modal_capture(void* window, void* app) {
    if (!window || !app) return;
    g_window = window;
    g_app = app;
    struct After { void* app; ~After() { themes_first_frame(app); } } after{app};   // it needs the message window made below
    if (handoff_ok() && g_open) return;
    static bool checked = false;
    if (checked) return;
    checked = true;   // the hook table is filled after Cinder installs: check it at the first render
    uint8_t* exe = cinder_exe_base();
    // The patcher finds the hooks by pattern and confirms them in Phoenix's hook table; without
    // those symbols, the fixed table address of 2.0.101321 is checked instead.
    void* open = cinder_symbol_opt("modal_open");
    void* close = cinder_symbol_opt("modal_close");
    const void* vt = nullptr;
    if (uint8_t* lea = cinder_symbol_opt("modal_opts_vtable_lea")) vt = lea + 7 + *(const int32_t*)(lea + 3);   // lea rcx, [rip+vt]
    if (open && close && vt) {
        vp_log("modal: hooks from the symbol map (open +%#llx, close +%#llx, options vtable +%#llx)",
               (unsigned long long)((uint8_t*)open - exe), (unsigned long long)((uint8_t*)close - exe),
               (unsigned long long)((const uint8_t*)vt - exe));
    } else {
#ifndef _WIN32
        vp_log("modal: modal symbols not found on this build, modals off");
        return;
#endif
        open = exe ? *(void**)(exe + kHooksRva + kOpenSlot) : nullptr;
        close = exe ? *(void**)(exe + kHooksRva + kCloseSlot) : nullptr;
        if (!exe || open != exe + kOpenFnRva || close != exe + kCloseFnRva) {
            vp_log("modal: modal hooks not as expected on this build, modals off");
            return;
        }
        vt = exe + kOptsVtRva;
        vp_log("modal: hooks from the fixed table");
    }
    g_open = (OpenFn)open;
    g_close = (CloseFn)close;
    g_opts_vt = vt;
#ifndef _WIN32
    vp_log("modal: %s", handoff_ok() ? "ready" : "no frame hook, modals off");
#else
    WNDCLASSW wc{};
    wc.lpfnWndProc = msg_proc;
    wc.hInstance = GetModuleHandleW(nullptr);
    wc.lpszClassName = L"CinderModalMsg";
    RegisterClassW(&wc);
    g_msg_hwnd = CreateWindowExW(0, wc.lpszClassName, L"", 0, 0, 0, 0, 0, HWND_MESSAGE, nullptr, wc.hInstance, nullptr);
    vp_log("modal: %s", g_msg_hwnd ? "ready" : "no message window, modals off");
    g_refresh_win = (RefreshFn)cinder_symbol_opt("app_refresh_windows");
    if (!g_refresh_win) vp_log("modal: app_refresh_windows not found, a setting changed in a modal may show late");
    g_notify = (NotifyFn)cinder_symbol_opt("ui_app_notify");
    if (!g_notify) vp_log("modal: ui_app_notify not found, what plugins add to lists may show late");
    if (g_msg_hwnd) {
        // On the thread that owns the message window: Phoenix's UI thread, where modals run.
        HMODULE self = nullptr;
        GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
                           (LPCWSTR)&wheel_hook, &self);
        g_wheel_hook = SetWindowsHookExW(WH_GETMESSAGE, wheel_hook, self, GetWindowThreadProcessId(g_msg_hwnd, nullptr));
        if (!g_wheel_hook) vp_log("modal: no wheel hook (%lu), a modal's body may not repaint on scroll", GetLastError());
    }
#endif
}

bool modal_any_open() {
    std::lock_guard<std::mutex> lk(g_mu);
    return !g_open_modals.empty();
}
// UI thread, at a click: a window that Phoenix closed since the last poll is reported before the click, which would
// otherwise find it still open.
void modal_look() {
    if (modal_any_open()) poll();
}
bool modal_ready() { return handoff_ok() && g_open && g_key_new && (g_ws_ok || g_ws_type_ok); }
bool modal_request_open(const std::string& key) { return modal_ready() && request(true, key); }
bool modal_request_close(const std::string& key) { return request(false, key); }
void modal_set_closed_listener(void (*fn)(const std::string& key)) { g_closed_listener = fn; }
void modal_set_drawn_listener(void (*fn)(const std::string& key)) { g_drawn_listener = fn; }
// The SmolStr constructor (symbol smol_str_new), resolved at install; null when absent.
void* modal_key_new() { return (void*)g_key_new; }

// Runs fn on the UI thread between frames (like modal open/close: not inside a render), with the
// window's Workspace handle (borrowed), the App and the Window. False when this build has no way to get them.
bool modal_run_ui(std::function<void(const void* ws, void* app, void* window)> fn) {
    if (!handoff_ok() || !fn || !(g_ws_hooked || g_ws_ok || g_ws_type_ok)) return false;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_requests.push_back({false, std::string(), std::move(fn), GetTickCount64() + 2000});
    }
    return wake();
}

#ifdef _WIN32
// From the renders (UI thread): the server list's and the member list's Context, the view's id after the App.
void modal_redraw_note_rail(const void* cx) {
    uint64_t id;
    memcpy(&id, (const uint8_t*)cx + 8, 8);
    g_rail.store(id, std::memory_order_relaxed);
}
void modal_note_member_list(uint64_t view) { g_members.store(view, std::memory_order_relaxed); }
void modal_note_channel_list(uint64_t view) { g_channels.store(view, std::memory_order_relaxed); }
// From any thread: what plugins make of channel names changed. Phoenix builds the list's text rows once and keeps them, so
// the list's view is told; at most every RefreshGate::kGapMs. False: not possible here, the caller asks for a frame.
bool modal_redraw_channels() {
    if (!g_msg_hwnd || !g_app.load(std::memory_order_relaxed) || !g_notify || !g_channels.load(std::memory_order_relaxed)) return false;
    if (g_channels_gate.ask(true) && !PostMessageW(g_msg_hwnd, kMsgChannels, 0, 0)) {
        g_channels_gate.drop();
        return false;
    }
    return true;
}
// From a click, switch or select callback of Cinder's (UI thread, inside Phoenix's App update, so
// the refresh is applied at the end of it): while a Cinder modal is open, every view renders again in
// the next frame, the modal's included. The caller still asks for that frame (native_page_request_redraw).
void modal_refresh_from_event(void* app) {
    if (!app || !g_refresh_win || !g_modal_open.load(std::memory_order_relaxed)) return;
    g_click_changed = true;
    g_refresh_win(app);
    // Without a mouse button too (the keyboard, a screen reader): the redraws until it has settled.
    if (!g_click_pending.exchange(true) && !PostMessageW(g_msg_hwnd, kMsgClick, 0, 0)) g_click_pending = false;
}
// From any thread: something shown in the open modal changed with no input (a picture arrived, a
// component's tree is new). native_page_request_redraw alone forces a frame, in which the modal's
// cached view is drawn as it was, so it stayed old until a scroll or a hover. False when none is open or the UI thread could not be notified.
bool modal_refresh_soon() {
    const bool open = g_msg_hwnd && g_modal_open.load(std::memory_order_relaxed);
    if (g_refresh_gate.ask(open) && !PostMessageW(g_msg_hwnd, kMsgRefresh, 0, 0)) {
        g_refresh_gate.drop();
        return false;
    }
    return open;
}
// The same when a switch may have changed with no event of its own (a permission given, a plugin started): redrawn until it
// has settled, and built once more then, as after a click.
bool modal_refresh_change_soon() {
    if (g_modal_open.load(std::memory_order_relaxed)) g_settle = true;
    return modal_refresh_soon();
}
// From any thread: what plugins add to Phoenix's own rows changed (a member list icon switched on). Those rows are in
// cached views as well, which a forced frame draws as they were. At most every RefreshGate::kGapMs. False: not possible
// here (no message window or symbol yet), the caller asks for a frame.
bool modal_refresh_views() {
    if (!g_msg_hwnd || !g_app.load(std::memory_order_relaxed)) return false;
    if (g_views_gate.ask(true) && !PostMessageW(g_msg_hwnd, kMsgViews, 0, 0)) {
        g_views_gate.drop();
        return false;
    }
    return true;
}
// From any thread: plugins' buttons in the bar over a message changed (ui/message_popover.cpp). At most five frames a second,
// whatever asks for them: a frame that leads to the next one must not keep Phoenix's UI thread busy. Without the message
// window there is none: the mouse's next move draws the bar.
void modal_refresh_bar() {
    if (g_msg_hwnd && g_bar_gate.ask(true) && !PostMessageW(g_msg_hwnd, kMsgBar, 0, 0)) g_bar_gate.drop();
}
// From any thread: the view has to paint once more, and no other (ui/painting_view.h). False: not possible now.
bool modal_redraw_view(uint64_t view) {
    if (!view || !g_msg_hwnd || !g_notify || !g_app.load(std::memory_order_relaxed)) return false;
    g_redraw_views.want(view);
    if (g_view_asked.exchange(true) || PostMessageW(g_msg_hwnd, kMsgView, 0, 0)) return true;
    g_view_asked = false;
    return false;
}
// UI thread: the same in a while (RowsKey held a change of the member list's rows back).
void modal_refresh_views_in(uint32_t ms) { if (g_msg_hwnd) SetTimer(g_msg_hwnd, kRowsTimer, ms, nullptr); }
#endif

#ifndef _WIN32
// The lists' own views are only told on Windows so far; the caller asks for a frame instead.
void modal_note_member_list(uint64_t) {}
void modal_refresh_bar() {}   // no such bar there yet
void modal_refresh_views_in(uint32_t) {}
void modal_note_channel_list(uint64_t) {}
bool modal_redraw_channels() { return false; }
// native_page_request_redraw on Linux, the whole window: from any thread, as the four below.
void modal_redraw_request() {
    if (!g_frame_hooked) return;
    g_redraw.want_window();
    g_wake.ask(GetTickCount64());
}
// The same for what changes all the time without anybody waiting for it: with Phoenix's next frame, and
// an idle Phoenix is woken for it every 3 s at most (what rows show of a plugin is kept as long).
void modal_redraw_later() {
    if (!g_frame_hooked) return;
    g_redraw.want_window();
    g_wake.look_at(GetTickCount64() + 3000);
}
// native_page_request_page_redraw: only the view Cinder draws in. With App::notify missing on a
// build, or before a render gave Cinder the App, the whole window.
void modal_redraw_page() {
    if (!g_frame_hooked) return;
    if (g_notify && g_app.load(std::memory_order_relaxed)) g_redraw.want_page();
    else g_redraw.want_window();
    g_wake.ask(GetTickCount64());
}
// The open modal's own content changed; with no modal open, the page's.
void modal_redraw_front() {
    if (!g_frame_hooked) return;
    if (g_notify && g_app.load(std::memory_order_relaxed)) g_redraw.want_front();
    else g_redraw.want_window();
    g_wake.ask(GetTickCount64());
}
// The same from a mouse event (UI thread, inside Phoenix's own App update, as its listeners notify):
// the next frame shows it, one sooner than a request.
void modal_redraw_front_from_event() {
    void* app = g_app.load(std::memory_order_relaxed);
    if (g_frame_hooked && g_notify && app) notify_front(app);
    else modal_redraw_front();
}
// Something waits for a render, any one (core/toast.cpp).
void modal_redraw_any() {
    if (!g_frame_hooked) return;
    if (g_notify && g_app.load(std::memory_order_relaxed) && g_ws_id.load(std::memory_order_relaxed)) g_redraw.want_workspace();
    else g_redraw.want_window();
    g_wake.ask(GetTickCount64());
}
// From the settings body's build (UI thread): cx is the settings view's Context, whose WeakEntity
// follows the App pointer (the entity id at +8, as on macOS; the Workspace handle's id is the first
// 8 bytes of its WeakEntity the same way).
void modal_redraw_note_view(void* cx) {
    if (!cx) return;
    uint64_t id;
    memcpy(&id, (const uint8_t*)cx + 8, 8);
    g_view.store(id, std::memory_order_relaxed);
}
// The chat bar's plugin elements changed with no input Phoenix sees (a button a plugin adds once the
// open channel is known): rebuilds the chat panes. False: no pane is known yet, so nothing was asked.
bool modal_redraw_pane() {
    if (!g_frame_hooked || !g_notify || !g_app.load(std::memory_order_relaxed) || !g_pane_known.load(std::memory_order_relaxed)) return false;
    g_redraw.want_pane();
    g_wake.ask(GetTickCount64());
    return true;
}
// The view has to paint once more, and no other (ui/painting_view.h). False: not possible now.
bool modal_redraw_view(uint64_t view) {
    if (!view || !g_frame_hooked || !g_notify || !g_app.load(std::memory_order_relaxed)) return false;
    g_redraw_views.want(view);
    g_redraw.want_view();
    g_wake.ask(GetTickCount64());
    return true;
}
// From the chat bar's build (UI thread): cx is the chat pane's Context.
void modal_redraw_note_pane(void* cx) {
    if (!cx) return;
    Pane now;
    memcpy(now.view, (const uint8_t*)cx + 8, sizeof now.view);
    for (const Pane& p : g_panes)
        if (!memcmp(p.view, now.view, 8)) return;
    std::erase_if(g_panes, [](const Pane& p) { return !entity_alive(p.view); });   // closed since
    g_panes.push_back(now);
    g_pane_known.store(true, std::memory_order_relaxed);
}
// The same two for the plugins' part of the server list, which a forced frame draws as it was (ui/rail_heights.cpp).
bool modal_redraw_rail() {
    if (!g_frame_hooked || !g_notify || !g_app.load(std::memory_order_relaxed) || !g_rail.load(std::memory_order_relaxed)) return false;
    g_rail_due = true;
    modal_redraw_any();
    return true;
}
void modal_redraw_note_rail(const void* cx) {
    uint64_t id;
    memcpy(&id, (const uint8_t*)cx + 8, 8);
    g_rail.store(id, std::memory_order_relaxed);
}
// A text field Cinder made (UI thread): typing in it redraws the view that draws it.
void modal_redraw_watch_field(const void* entity) {
    uint64_t id;
    memcpy(&id, entity, 8);
    for (int i = 0; i < g_nfields; i++)
        if (g_fields[i] == id) return;
    if (g_nfields < kMaxFields) g_fields[g_nfields++] = id;
    else vp_log("redraw: more than %d text fields; typing in the newest redraws late", kMaxFields);
}
#endif

// Hooks Phoenix's workspace lookup to learn the Workspace handle (see g_ws). False: modals stay off. On Linux
// each part stands on its own: redraws go on without the lookup or the key constructor.
bool modal_install() {
    uint8_t* exe = cinder_exe_base();
    if (!exe) return false;
    if (uint8_t* p = cinder_symbol_opt("workspace_lookup")) {
        find_ws_type(p);
        MH_STATUS st = MH_CreateHook(p, (void*)&lookup_hook, (void**)&g_lookup_orig);
        if (st == MH_OK) st = cinder_enable_hook(p);
        g_ws_hooked = st == MH_OK;
        vp_log("modal: lookup hook @ +%#llx: %s", (unsigned long long)(p - exe), MH_StatusToString(st));
    } else {
        vp_log("modal: workspace lookup not found on this build, modals off");
#ifdef _WIN32
        return false;
#endif
    }
    uint8_t* kn = cinder_symbol_opt("smol_str_new");
    g_key_new = (KeyNewFn)kn;
    if (!kn) vp_log("modal: key constructor not found on this build, modals off");
#ifndef _WIN32
    g_refresh = (RefreshFn)cinder_symbol_opt("app_refresh_windows");
    g_notify = (NotifyFn)cinder_symbol_opt("ui_app_notify");
    if (const char* d = getenv("CINDER_DIAG"); d && *d == '1') g_frame_diag = true;
    if (cinder_hook("window_request_frame", (void*)&frame_hook, (void**)&g_frame_orig)) g_frame_hooked = true;
    else vp_log("modal: frame hook not installed, modals off");
    if (g_frame_hooked) ui_task_install(&on_wake);
    int64_t force = cinder_field("request_frame_force", kNoField);
    g_force_off = force >= 0x10 && force < 0x18 ? force : -1;
    void* notify_orig = nullptr;
    bool typing = g_notify && cinder_hook("ui_app_notify", (void*)&notify_hook, &notify_orig);
    if (typing) g_notify = (NotifyFn)notify_orig;
    vp_log("redraw: %s; forced frames %s; typing redraws %s", g_frame_hooked ? "on request" : "off (no frame hook)",
           g_force_off >= 0 ? "on" : "off (request_frame_force not found)", typing ? "on" : "off (ui_app_notify not hooked)");
    if (!g_frame_hooked) return false;
#endif
    return g_ws_hooked && kn;
}
