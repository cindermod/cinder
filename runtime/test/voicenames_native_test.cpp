// The colours of the names in a voice channel's list on Linux (ui/role_colors.cpp) without Phoenix: symbols, MinHook,
// JavaScript and the redraw are stubbed.
//   sh test/voicenames_native_test.sh   (from runtime/; Linux)
#include <windows.h>
#include <MinHook.h>
#include "hook_at_once.h"
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>

bool role_colors_install();
bool role_colors_names();
void role_colors_settings_changed();
void role_colors_names_changed(uint64_t guild, uint64_t user, bool unknown);

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; fprintf(stderr, "%s:%d: CHECK(%s) failed\n", __FILE__, __LINE__, #c); } } while (0)

static uint8_t g_key_fn[16], g_leaf_fn[16], g_row_fn[16], g_color_fn[16];
static bool g_have_key = true, g_have_leaf = true;
void vp_log(const char*, ...) {}
uint8_t* cinder_exe_base() { return g_key_fn; }
uint8_t* cinder_symbol_opt(const char* n) {
    const std::string s = n;
    return s == "voice_name_key" && g_have_key ? g_key_fn : s == "voice_name_leaf" && g_have_leaf ? g_leaf_fn
         : s == "voice_user_row" ? g_row_fn : s == "role_text_color" ? g_color_fn : nullptr;
}

// Phoenix's own: the same colour for every name.
static uint8_t* phoenix(uint8_t* out, const uint8_t*, void*, void*) { uint32_t c = 0x11223344; memcpy(out + 0x118, &c, 4); return out; }
static void* g_key = nullptr;
static int g_hooks = 0;
MH_STATUS WINAPI MH_CreateHook(LPVOID at, LPVOID detour, LPVOID* orig) { g_hooks++; *orig = (void*)&phoenix; if (at == g_key_fn) g_key = detour; return MH_OK; }
MH_STATUS WINAPI MH_EnableHook(LPVOID) { return MH_OK; }
MH_STATUS WINAPI MH_RemoveHook(LPVOID) { return MH_OK; }
const char* WINAPI MH_StatusToString(MH_STATUS) { return ""; }

static bool g_busy = false, g_plugin = false;
static int32_t g_rgb = -1;
static int g_asked = 0, g_redraws = 0, g_later = 0, g_texts_busy = 0;
static uint32_t g_wait = 0;
static uint64_t g_guild = 0, g_user = 0;
bool cinder_js_user_color(const char* kind, uint64_t guild, uint64_t user, int32_t* rgb) {
    if (g_busy) return false;
    g_asked++; g_guild = guild; g_user = user; *rgb = g_rgb;
    return !strcmp(kind, "voice");
}
bool cinder_js_name_color(const char*, const std::string&, int32_t*) { return false; }
uint64_t cinder_js_open_guild() { return 0; }
bool cinder_js_user_color_texts(std::string& out) { if (g_texts_busy > 0) { g_texts_busy--; return false; } out = g_plugin ? "{\"headers\":[]}" : ""; return true; }
// As ui/modal.cpp: one asked for earlier takes this one along. drawn(): that one has come.
static ULONGLONG g_due = 0;
void modal_redraw_views(uint32_t wait_ms) {
    const ULONGLONG at = GetTickCount64() + wait_ms;
    if (g_due && g_due <= at) return;
    g_due = wait_ms ? at : 0; (wait_ms ? g_later : g_redraws)++; g_wait = wait_ms;
}
static void drawn() { g_due = 0; }

static uint32_t name(uint64_t guild, uint64_t user, bool speaks = false) {
    static uint8_t out[0x200], in[0x200];
    memset(out, 0xaa, sizeof out);
    memcpy(in + 0x80, &guild, 8); memcpy(in + 0x88, &user, 8); in[0x9c] = speaks;
    CHECK(((uint8_t*(*)(uint8_t*, const uint8_t*, void*, void*))g_key)(out, in, nullptr, nullptr) == out);
    for (int i = 0; i < 0x200; i++) if ((i < 0x118 || i >= 0x11c) && out[i] != 0xaa) { g_fail++; break; }   // nothing else is written
    uint32_t c; memcpy(&c, out + 0x118, 4);
    return c;
}

int main() {
    const uint32_t own = 0x11223344;
    g_have_key = false; CHECK(!role_colors_install() && !g_hooks);
    g_have_key = true; g_have_leaf = false; CHECK(role_colors_install() && g_hooks == 1 && g_key);   // the older row is optional
    g_have_leaf = true; CHECK(role_colors_install() && g_hooks == 4);

    g_rgb = 0xe91e63;
    CHECK(name(1, 2) == own && !g_asked);          // no plugin colours names: JavaScript isn't asked
    role_colors_settings_changed(); CHECK(!g_redraws);
    g_plugin = true; role_colors_settings_changed(); CHECK(g_redraws == 1 && role_colors_names());
    CHECK(name(1, 2) == 0xe91e63ff && g_asked == 1 && g_guild == 1 && g_user == 2);
    CHECK(name(1, 2) == 0xe91e63ff && g_asked == 1);   // kept
    CHECK(name(1, 2, true) == own && g_asked == 1);    // speaks
    g_rgb = 0x00ff00; CHECK(name(1, 3) == 0x00ff00ff && name(1, 2) == 0xe91e63ff && name(2, 2) == 0x00ff00ff);
    g_rgb = -1; CHECK(name(1, 4) == own);              // a member without a coloured role
    g_rgb = 0; CHECK(name(1, 5) == own);

    // a setting or the member's role: the answers from before don't count
    g_rgb = 0x0000ff; role_colors_settings_changed(); CHECK(g_redraws == 2 && name(1, 2) == 0x0000ffff);
    // JavaScript is busy: asked again a little later, meanwhile the colour from before
    g_busy = true; CHECK(name(1, 6) == own && g_later == 1 && g_wait == 1000);
    CHECK(name(1, 6) == own && g_later == 1);   // however often it is drawn meanwhile
    // a name nobody ever knows: twice as long each time, as each look draws the whole window
    Sleep(1050); drawn(); CHECK(name(1, 6) == own && g_later == 2 && g_wait == 2000);
    // a frame of Discord's own comes when the look is due, just before the redraw for it: the look after it isn't lost
    Sleep(2050); CHECK(name(1, 6) == own && g_later == 2);
    Sleep(20); drawn(); CHECK(name(1, 6) == own && g_later == 3 && g_wait > 3000 && g_wait < 4000);
    drawn(); CHECK(name(1, 2) == 0x0000ffff && g_later == 3);   // this one is known: its next look comes with the next change
    g_busy = false; g_rgb = -1; CHECK(name(1, 2) == own);
    g_rgb = 7; CHECK(name(1, 6) == 0x000007ff && g_later == 3);
    // the plugin goes: drawn once more, then left alone
    g_plugin = false; g_rgb = 5; role_colors_settings_changed(); CHECK(g_redraws == 3 && name(1, 2) == own);
    role_colors_settings_changed(); CHECK(g_redraws == 3);
    // switched on while another thread has JavaScript: still drawn at once
    g_plugin = true; g_texts_busy = 20; role_colors_settings_changed(); CHECK(!g_texts_busy && g_redraws == 4 && name(1, 2) == 0x000005ff);
    // the member's roles change, and nothing else in the list does: drawn again a moment later
    g_rgb = 9; g_redraws = g_later = 0; role_colors_names_changed(1, 77, false); CHECK(!g_later);   // nobody the list shows
    role_colors_names_changed(1, 2, true); CHECK(!g_later && name(1, 2) == 0x000005ff);              // joined, and known
    role_colors_names_changed(1, 2, false); CHECK(g_later == 1 && g_wait == 100 && name(1, 2) == 0x000009ff);
    drawn(); g_rgb = 8; role_colors_names_changed(2, 0, false); CHECK(g_later == 1);                          // another server's roles
    role_colors_names_changed(1, 0, false); CHECK(g_later == 2 && name(1, 2) == 0x000008ff);
    // JavaScript is still busy then: the colour from before, and another look soon
    drawn(); role_colors_names_changed(1, 2, false); drawn(); g_busy = true; CHECK(name(1, 2) == 0x000008ff && g_later == 4 && g_wait == 1000);
    // somebody joined while JavaScript was busy, and it has heard of them now
    drawn(); CHECK(name(1, 8) == own && g_later == 5); drawn(); role_colors_names_changed(1, 8, true); g_busy = false;
    CHECK(g_later == 6 && g_wait == 100 && name(1, 8) == 0x000008ff);
    fprintf(stderr, "voicenames_native_test: %d checks, %s\n", g_checks, g_fail ? "FAILED" : "ok");
    return g_fail != 0;
}
