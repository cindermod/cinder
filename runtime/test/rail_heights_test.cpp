// platform/linux/rail_heights.cpp: the server list measures its items again when a plugin's part in it changed. Build and
// run test/rail_heights_test.sh from runtime/.
#include <cstdio>
#include <cstring>
#include "platform/linux/rail_heights.cpp"

static bool g_have = true;
static int64_t g_offset = 0x370, g_cx = 0;   // g_cx: the map's rail_render_cx, 0 not in it
static uint8_t g_byte;
static void* g_detour = nullptr;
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
    g_rail_seen = (g_cx == 2 ? window == g_context : window == (void*)2 && cx == g_context) ? rail : nullptr;
    Heights* h = *(Heights**)(rail + 0x370);
    if (!h->home) h->home = g_real;
    return out;
}

void vp_log(const char*, ...) { g_logs++; }
int64_t cinder_field_opt(const char* name, int64_t absent) {
    const int64_t v = strcmp(name, "rail_render_cx") ? g_offset : g_cx;
    return g_have && v ? v : absent;
}
uint8_t* cinder_symbol_opt(const char* name) { return !g_have ? nullptr : strcmp(name, "rail_remeasure") ? &g_byte : (uint8_t*)&phoenix_remeasure; }
bool cinder_hook(const char*, void* detour, void** original) { g_detour = detour; *original = (void*)&phoenix_render; return true; }
std::shared_ptr<const nlohmann::json> ui_inject_slot(const std::string& name) { return name == "serverlist-above" ? g_part : nullptr; }
static const void* g_noted = nullptr;
void modal_redraw_note_rail(const void* cx) { g_noted = cx; }
static void *g_window_seen = nullptr, *g_app_seen = nullptr;
static int g_captured_before = -1;
void modal_capture(void* window, void* app) { g_window_seen = window; g_app_seen = app; if (g_captured_before < 0) g_captured_before = g_renders; }
CinderFaultGuard::CinderFaultGuard() {}
CinderFaultGuard::~CinderFaultGuard() {}
void CinderFaultGuard::caught() noexcept {}
void CinderFaultGuard::stopped() noexcept {}

static int g_bad = 0;
static void check(const char* name, bool ok) { if (!ok) { g_bad++; printf("FAIL %s\n", name); } }

int main() {
    g_have = false;
    rail_heights_install();
    check("not on this build: said in the log, nothing hooked", g_logs == 1 && !g_detour);
    g_have = true;
    rail_heights_install();
    check("hooked", g_detour);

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

    g_cx = 2;   // 2.0.102305: (out, RailView, cx), and what the next register holds is anything
    rail_heights_install();
    g_noted = g_window_seen = nullptr;
    g_part = std::make_shared<const nlohmann::json>(nlohmann::json{{"type", "div"}});
    g_real = 63;
    ((RailRender)g_detour)(&out, rail, g_context, (void*)3);
    check("without the Window: the view is known, no Window is taken for one", g_noted == g_context && !g_window_seen && g_rail_seen == rail);
    check("and the heights are measured again as before", h.home == 63 && g_remeasures == 4);
    printf("%s\n", g_bad ? "rail_heights: FAILED" : "rail_heights: all pass");
    return g_bad != 0;
}
