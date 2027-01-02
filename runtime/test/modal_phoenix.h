#pragma once
// What ui/modal.cpp needs of Phoenix and of Cinder on Linux, pretended: entities with a count, a Workspace, windows that
// open and close, and a frame whenever the test wants one. For tests that link the real ui/modal.cpp (modal_*_test.sh).
#include <windows.h>
#include <cstdarg>
#include <cstdio>
#include <cstring>
#include <map>
#include <string>
#include <vector>
#include "MinHook.h"
#include "core/symbols.h"
#include "json.hpp"

static int g_bad = 0;
static void check(const char* what, bool ok) { printf("%s %s\n", ok ? "ok  " : "FAIL", what); g_bad += !ok; }
static std::string g_log;
void vp_log(const char* f, ...) {
    char b[512];
    va_list a;
    va_start(a, f);
    vsnprintf(b, sizeof b, f, a);
    va_end(a);
    g_log += std::string(b) + "\n";
}

// ---- entities: a handle is {generation, index, the map, a type}, and the map has {count, generation} per index
struct Entity {
    uint32_t gen = 0, index = 0;
    const void* map = nullptr;
    uint64_t type[2] = {};
    uint64_t id() const { return (uint64_t)index << 32 | gen; }
};
static_assert(sizeof(Entity) == 0x20);
static struct { uint64_t count, gen; } g_counts[512];
static struct { uint8_t other[0x20]; const void* slots; uint64_t len; } g_entities{{}, g_counts, 512};
static Entity entity_new() {
    static uint32_t n = 0;
    g_counts[++n] = {1, 1};
    return {1, n, &g_entities, {}};
}
static void entity_drop(const Entity& e) { g_counts[e.index].count = 0; }
struct Context { void* app; Entity view; };   // as Phoenix hands it to a view's render

// ---- Phoenix's functions, and what was asked of them
static int g_app_there, g_window_there;
static void* const kApp = &g_app_there;
static void* const kWindow = &g_window_there;
static std::vector<uint64_t> g_told;   // App::notify
static std::map<std::string, Entity> g_windows;   // open now
static std::vector<std::string> g_opened;
static void* workspace_lookup(void* out, const void*) { *(uint32_t*)out = 1; return out; }
static void key_new(std::string** out, const char* s, size_t n) { *out = new std::string(s, n); }
static void app_notify(void*, uint32_t lo, uint32_t hi) { g_told.push_back((uint64_t)hi << 32 | lo); }
static void app_refresh(void*) {}
static void modal_open(const void*, std::string** key, const Entity* backing, uint64_t, const void*, void*) {
    g_windows[**key] = *backing;
    g_opened.push_back(**key);
    delete *key;
}
static void phoenix_closes(const std::string& key) {
    if (auto it = g_windows.find(key); it != g_windows.end()) { entity_drop(it->second); g_windows.erase(it); }
}
static void modal_close(const void*, const char* key, size_t n, void*) { phoenix_closes(std::string(key, n)); }
static void request_frame(void*, void*) {}

static void* (*g_lookup_hook)(void*, const void*) = nullptr;
static void (*g_frame_hook)(void*, void*) = nullptr;
static void (*g_notify_hook)(void*, uint32_t, uint32_t) = nullptr;
static uint8_t g_lea[16] = {0x48, 0x8d, 0x0d};
uint8_t* cinder_symbol_opt(const char* name) {
    static const std::map<std::string, void*> all = {
        {"workspace_lookup", (void*)&workspace_lookup}, {"smol_str_new", (void*)&key_new}, {"app_refresh_windows", (void*)&app_refresh},
        {"ui_app_notify", (void*)&app_notify}, {"modal_open", (void*)&modal_open}, {"modal_close", (void*)&modal_close},
        {"modal_opts_vtable_lea", g_lea}};
    auto it = all.find(name);
    return it == all.end() ? nullptr : (uint8_t*)it->second;
}
uint8_t* cinder_exe_base() { return g_lea; }
uint8_t* cinder_exe_end() { return g_lea + sizeof g_lea; }
int64_t cinder_field(const char*, int64_t) { return kNoField; }
MH_STATUS WINAPI MH_CreateHook(void* at, void* detour, void** orig) { g_lookup_hook = (decltype(g_lookup_hook))detour; *orig = at; return MH_OK; }
const char* WINAPI MH_StatusToString(MH_STATUS) { return "MH_OK"; }
MH_STATUS cinder_enable_hook(void*, const char*) { return MH_OK; }
bool cinder_hook(const char* name, void* detour, void** orig) {
    const bool frame = !strcmp(name, "window_request_frame");
    if (frame) g_frame_hook = (decltype(g_frame_hook))detour;
    else g_notify_hook = (decltype(g_notify_hook))detour;
    *orig = frame ? (void*)&request_frame : (void*)&app_notify;
    return true;
}

// ---- the rest of Cinder
static std::vector<std::string> g_page_heard;   // windows the native pages were told of
void themes_look(void*) {}
void themes_first_frame(void*) {}
bool ui_task_install(void (*)()) { return true; }
bool ui_task_post() { return true; }
void ui_update_end(void*) {}
void ui_inject_add_press(uint8_t*, uint64_t) {}
bool native_page_ready() { return true; }
bool native_empty_element(void*) { return true; }
bool native_page_new_entity(void* out, void*, void*) { *(Entity*)out = entity_new(); return true; }
void native_page_read_entity(const void*, void*) {}
void native_tree_set_context(void*, void*) {}
void native_tree_set_window(const std::string*) {}
bool native_tree_build(const nlohmann::json&, void*, void (*)(uint8_t*, uint64_t)) { return true; }
std::shared_ptr<const nlohmann::json> ui_inject_slot(const std::string&) { return nullptr; }
bool native_page_modal_scroll_stale() { return false; }
void native_page_request_page_redraw() {}
void native_page_request_redraw() {}
void native_page_modal_closed(const std::string& key) { g_page_heard.push_back(key); }
bool native_page_build_modal(const std::string&, void*, void*, void*) { return true; }

// ---- ui/modal.cpp's side
bool modal_install();
void modal_capture(void* window, void* app);
bool modal_request_open(const std::string& key);
bool modal_request_close(const std::string& key);
static void frame() { g_told.clear(); g_frame_hook(nullptr, nullptr); }
static void phoenix_uses(const Entity& workspace) { uint32_t out[16] = {}; g_lookup_hook(out, &workspace); }
static Entity start() {   // Discord has drawn its first page
    const Entity workspace = entity_new();
    check("the pretend Phoenix has what Cinder's windows need", modal_install());
    phoenix_uses(workspace);
    modal_capture(kWindow, kApp);
    return workspace;
}
