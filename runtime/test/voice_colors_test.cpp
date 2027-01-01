// The colour of names in voice channels (ui/role_colors.cpp) without Phoenix, in both forms of its row: made of Divs
// (voice_name_leaf, role_text_color) and of nodes (canary 2.0.102318: voice_name_leaf_node, role_text_color_node).
//   sh test/voice_colors_test.sh   (from runtime/; Linux)
#include "ui/role_colors.cpp"
#include "test/hook_at_once.h"   // (no batch in a test: hooks go in at once)
#include <cstdarg>
#include <cstdio>
#include <map>

static int g_bad = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_bad++; fprintf(stderr, "%s:%d: CHECK(%s) failed\n", __FILE__, __LINE__, #c); } } while (0)

static std::map<std::string, uint8_t*> g_syms;
static std::map<void*, void*> g_hooks;   // target -> detour
static ULONGLONG g_now = 1;
static int32_t g_rgb = 0x123456;
static u64 g_asked_guild = 0, g_asked_user = 0;

void vp_log(const char*, ...) {}
extern "C" MH_STATUS WINAPI MH_CreateHook(LPVOID target, LPVOID detour, LPVOID* orig) { g_hooks[target] = detour; *orig = target; return MH_OK; }
extern "C" MH_STATUS WINAPI MH_EnableHook(LPVOID) { return MH_OK; }
extern "C" const char* WINAPI MH_StatusToString(MH_STATUS) { return "MH_OK"; }
CinderFaultGuard::CinderFaultGuard() {}
CinderFaultGuard::~CinderFaultGuard() {}
void CinderFaultGuard::caught() noexcept {}
void CinderFaultGuard::stopped() noexcept {}
uint8_t* cinder_symbol_opt(const char* name) { auto it = g_syms.find(name); return it == g_syms.end() ? nullptr : it->second; }
uint8_t* cinder_exe_base() { return (uint8_t*)0x1000; }
ULONGLONG WINAPI GetTickCount64() { return g_now += 10000; }   // no answer is kept
bool cinder_js_user_color(const char* kind, uint64_t guild, uint64_t user, int32_t* rgb) {
    CHECK(!strcmp(kind, "voice"));
    g_asked_guild = guild, g_asked_user = user;
    *rgb = g_rgb;
    return true;
}
bool cinder_js_name_color(const char*, const std::string&, int32_t*) { return false; }
uint64_t cinder_js_open_guild() { return 0; }
bool cinder_js_user_color_texts(std::string&) { return false; }

// Phoenix's: the row makes the name through the leaf, as it is hooked; the leaf styles it in the theme's colour.
struct Div { uint32_t colour, calls; uint8_t rest[kDivSize - 8]; };
static uint8_t g_speaking = 0;
static void* g_env[2] = {&g_speaking, nullptr};
static bool g_nodes = false;
static Div g_div;
static Div g_node;
constexpr uint32_t kTheme = 0x808080ff;

static void* __fastcall text_color_stub(void* out, void* in, uint32_t rgba) {
    Div d = *(Div*)in;
    d.colour = rgba, d.calls++;
    *(Div*)out = d;
    return out;
}
static void* __fastcall leaf_stub(void* out, void* in, void** env) { CHECK(env == g_env); return text_color_stub(out, in, kTheme); }
static u64 __fastcall text_color_node_stub(u64 node, uint32_t rgba) { text_color_stub((void*)node, (void*)node, rgba); return node; }
static u64 __fastcall leaf_node_stub(u64 node, void** env, u64, u64) { CHECK(env == g_env); return text_color_node_stub(node, kTheme); }
static u64 __fastcall row_stub(ARGS12) {
    CHECK(a1 == 1 && a12 == 12);
    if (g_nodes) {
        g_node = {};
        return ((leaf_node_t)g_hooks[(void*)&leaf_node_stub])((u64)&g_node, g_env, 0, 0);
    }
    Div in = {};
    return (u64)((leaf_t)g_hooks[(void*)&leaf_stub])(&g_div, &in, g_env);
}

// Draws the row of a user: the name's colour, and how often one was set.
static Div row(u64 tag, u64 guild, u64 user) {
    u64 props[10] = {};
    props[9] = user;
    Div* d = g_nodes ? &g_node : &g_div;
    CHECK(((row_t)g_hooks[(void*)&row_stub])(1, 2, tag, guild, (u64)props, 6, 7, 8, 9, 10, 11, 12) == (u64)d);
    return *d;
}

int main() {
    for (bool nodes : {false, true}) {
        g_nodes = nodes;
        g_hooks.clear();
        g_syms = {{"voice_user_row", (uint8_t*)&row_stub}};
        CHECK(!role_colors_install() && g_hooks.empty());                    // no text_color of either form
        g_syms[nodes ? "role_text_color_node" : "role_text_color"] = nodes ? (uint8_t*)&text_color_node_stub : (uint8_t*)&text_color_stub;
        CHECK(!role_colors_install() && g_hooks.empty());                    // no leaf: the row isn't hooked either
        g_syms[nodes ? "voice_name_leaf" : "voice_name_leaf_node"] = (uint8_t*)&leaf_stub;
        CHECK(!role_colors_install() && g_hooks.empty());                    // the other form's leaf is never taken
        g_syms.erase(nodes ? "voice_name_leaf" : "voice_name_leaf_node");
        g_syms[nodes ? "voice_name_leaf_node" : "voice_name_leaf"] = nodes ? (uint8_t*)&leaf_node_stub : (uint8_t*)&leaf_stub;
        CHECK(role_colors_install() && g_hooks.size() == 2);

        Div d = row(1, 5, 6);
        CHECK(d.colour == 0x123456ff && d.calls == 2 && g_asked_guild == 5 && g_asked_user == 6);
        CHECK(row(0, 5, 6).colour == kTheme);                                // no server
        CHECK(row(1, 5, 0).colour == kTheme);                                // no user
        g_speaking = 1;
        d = row(1, 5, 6);
        CHECK(d.colour == kTheme && d.calls == 1);                           // who speaks keeps Phoenix's
        g_speaking = 0;
        for (int32_t none : {-1, 0}) {
            g_rgb = none;
            CHECK(row(1, 5, 6).calls == 1);
        }
        g_rgb = 0x123456;
        CHECK(t_user == 0 && t_guild == 0);
    }
    printf("voice_colors_test: %d checks, %d failed\n", g_checks, g_bad);
    return g_bad ? 1 : 0;
}
