// ui/rail_heights.cpp: the server list measures its items again when a plugin's part in it changed. Build and
// run test/rail_heights_test.sh from runtime/.
#include <cstdio>
#include <cstring>
#include "ui/rail_heights.cpp"

static bool g_have = true, g_direct = false;   // g_direct: a map with rail_render_direct
static int64_t g_offset = 0x370;
static uint8_t g_byte;
static void* g_detour = nullptr;
static const char* g_hooked = "";
static int g_logs = 0;
static std::shared_ptr<const nlohmann::json> g_part;

// Phoenix's side: a list with remembered heights, and a render that measures what has none.
struct Heights { int64_t strong = 1, weak = 1, flag = 0; int home = 0; };
static int g_real = 40, g_remeasures = 0, g_renders = 0;
static uint8_t* g_rail_seen = nullptr;
static int g_app_there;
static void* g_context[2] = {&g_app_there, (void*)7};   // the App, then which view it is
static void phoenix_remeasure(void* list) { g_remeasures++; (*(Heights**)list)->home = 0; }
static void* phoenix_render(void* out, uint8_t* rail, void* window, void* cx) {
    g_renders++;
    g_rail_seen = window == (void*)2 && cx == g_context ? rail : nullptr;
    Heights* h = *(Heights**)(rail + 0x370);
    if (!h->home) h->home = g_real;
    return out;
}
// Since 2.0.102305: no place for the result, which comes back instead.
static int g_made;
static void* phoenix_render_direct(uint8_t* rail, void* window, void* cx) {
    phoenix_render(nullptr, rail, window, cx);
    return &g_made;
}

void vp_log(const char*, ...) { g_logs++; }
int64_t cinder_field_opt(const char*, int64_t absent) { return g_have ? g_offset : absent; }
uint8_t* cinder_symbol_opt(const char* name) {
    if (!g_have || !strcmp(name, g_direct ? "rail_render" : "rail_render_direct")) return nullptr;
    return strcmp(name, "rail_remeasure") ? &g_byte : (uint8_t*)&phoenix_remeasure;
}
bool cinder_hook(const char* name, void* detour, void** original) {
    g_hooked = name;
    g_detour = detour;
    *original = g_direct ? (void*)&phoenix_render_direct : (void*)&phoenix_render;
    return true;
}
std::shared_ptr<const nlohmann::json> ui_inject_slot(const std::string& name) { return name == "serverlist-above" ? g_part : nullptr; }
static const void* g_noted = nullptr;
void modal_redraw_note_rail(const void* cx) { g_noted = cx; }
static void *g_window_seen = nullptr, *g_app_seen = nullptr;
static int g_captured_before = -1;
void modal_capture(void* window, void* app) { g_window_seen = window; g_app_seen = app; if (g_captured_before < 0) g_captured_before = g_renders; }
#ifndef _WIN32
CinderFaultGuard::CinderFaultGuard() {}
CinderFaultGuard::~CinderFaultGuard() {}
void CinderFaultGuard::caught() noexcept {}
void CinderFaultGuard::stopped() noexcept {}
#endif

static int g_bad = 0;
static void check(const char* name, bool ok) { if (!ok) { g_bad++; printf("FAIL %s\n", name); } }

int main() {
    g_have = false;
    rail_heights_install();
    check("not on this build: said in the log, nothing hooked", g_logs == 1 && !g_detour);
    g_have = true;
    rail_heights_install();
    check("hooked", g_detour && !strcmp(g_hooked, "rail_render"));

    alignas(8) static uint8_t rail[0x400];
    Heights h, *hp = &h;
    memcpy(rail + 0x370, &hp, 8);
    int out;
    auto render = [&] { return ((RailRender)g_detour)(&out, rail, (void*)2, g_context); };

    check("Phoenix's render gets its arguments and answers", render() == &out && g_rail_seen == rail);
    check("the view that draws a changed part is known", g_noted == g_context);
    check("Cinder's windows can open from the first one on", g_window_seen == (void*)2 && g_app_seen == &g_app_there && g_captured_before == 0);
    check("no part: nothing is measured again", h.home == 40 && g_remeasures == 0);
    g_part = std::make_shared<const nlohmann::json>(nlohmann::json{{"type", "div"}});
    g_real = 63;
    render();
    check("a part that came after the first render gets its room", h.home == 63 && g_remeasures == 1);
    render();
    check("the same part: once", g_remeasures == 1);
    g_part = std::make_shared<const nlohmann::json>(nlohmann::json{{"type", "div"}, {"rows", 2}});
    g_real = 86;
    h.flag = -1;
    render();
    check("while the list is in use its heights are left alone", h.home == 63 && g_remeasures == 1);
    h.flag = 0;
    render();
    check("and forgotten at the next render", h.home == 86 && g_remeasures == 2);
    g_part = nullptr;
    g_real = 40;
    render();
    check("the part went: no gap stays", h.home == 40 && g_remeasures == 3);
    check("every render went on", g_renders == 6);

    // The other form.
    g_direct = true;
    rail_heights_install();
    check("the other form has a hook of its own", !strcmp(g_hooked, "rail_render_direct"));
    g_rail_seen = nullptr;
    g_noted = g_window_seen = g_app_seen = nullptr;
    g_part = std::make_shared<const nlohmann::json>(nlohmann::json{{"type", "div"}});
    g_real = 63;
    g_captured_before = -1;
    void* got = ((void* (*)(uint8_t*, void*, void*))g_detour)(rail, (void*)2, g_context);
    check("Phoenix's render gets its arguments, and its caller what it made", g_rail_seen == rail && got == &g_made && g_renders == 7);
    check("the view and the Window are known from it too", g_noted == g_context && g_window_seen == (void*)2 && g_app_seen == &g_app_there && g_captured_before == 6);
    check("and the heights are measured again", h.home == 63 && g_remeasures == 4 && g_logs == 1);
    printf("%s\n", g_bad ? "rail_heights: FAILED" : "rail_heights: all pass");
    return g_bad != 0;
}
