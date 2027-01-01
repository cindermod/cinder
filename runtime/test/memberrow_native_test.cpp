// A name in the server's member list (ui/member_row.cpp) without Phoenix: the colour a plugin gives it goes where the row
// builder reads it, everything else of the row stays as it was, and a build whose builder or colour looks different is
// left alone. Symbols, MinHook, SmolStr and JS are stubbed.
//   test\memberrow_native_test.cmd   (from runtime\; MSVC)
#include <windows.h>
#include <cmath>
#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <map>
#include <string>
#include "MinHook.h"
#include "test/hook_at_once.h"
#include "ui/name_contrast.h"

bool member_row_install();
void member_rows_changed();
bool member_row_colors_on();

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; fprintf(stderr, "%s:%d: CHECK(%s) failed\n", __FILE__, __LINE__, #c); } } while (0)

using u64 = uint64_t;
static uint8_t g_fn[3][0x180];
static uint32_t g_gen = 1;
static bool g_js_free = true, g_colored = false;
static int32_t g_rgb = -1;
static int g_asked = 0;
static std::string g_log, g_rename;

void vp_log(const char* f, ...) { char b[400]; va_list a; va_start(a, f); vsnprintf(b, sizeof b, f, a); va_end(a); g_log += std::string(b) + "\n"; }
uint8_t* cinder_exe_base() { return g_fn[0]; }
uint8_t* cinder_symbol_opt(const char* n) {
    std::string s = n;
    return s == "member_row_a" ? g_fn[0] : s == "member_row_b" ? g_fn[1] : s == "member_row_c" ? g_fn[2] : s.starts_with("member_list_") ? g_fn[0] : nullptr;
}
static std::string g_key;
static void* __fastcall rows(void* out, const char* key, size_t n, u64 count, void* heights) {
    CHECK(out == g_fn && count == 7 && heights == &g_key);
    g_key.assign(key, n);
    return out;
}
static decltype(&rows) g_rows_hook;
bool cinder_hook(const char* name, void* hook, void** orig) {
    if (!strcmp(name, "member_list_rows")) { g_rows_hook = (decltype(&rows))hook; *orig = (void*)&rows; }
    return true;
}
static std::string key_of(const char* key) { CHECK(g_rows_hook(g_fn, key, strlen(key), 7, &g_key) == g_fn); return g_key; }
bool cinder_plugin_enabled(const char*, bool) { return false; }
uint32_t cinder_deco_gen() { return g_gen; }
void cinder_deco_missed(uint32_t) {}
void modal_note_member_list(uint64_t) {}
void modal_refresh_views_in(uint32_t) {}
void* modal_app() { return nullptr; }
uint32_t themes_token(void*, const char*, uint32_t) { return 0x323339ff; }
bool cinder_js_guild_owner(unsigned long long, unsigned long long&) { return false; }
bool cinder_js_member_decoration(unsigned long long, unsigned long long, bool, std::string& out) { out.clear(); return g_js_free; }
bool cinder_js_row_name(unsigned long long, unsigned long long, unsigned long long, const std::string&, std::string& out) { out = g_rename; return true; }
bool cinder_js_row_color(unsigned long long guild, unsigned long long user, const std::string& shown, bool colored, int32_t* rgb) {
    g_asked++;
    CHECK(guild == 1000000000000000001ull && user >= 1000000000000000002ull && shown == "alice");
    g_colored = colored;
    *rgb = g_rgb;
    return true;
}
bool cinder_smolstr_make(void* out, const char* s, size_t n) { memset(out, 0, 24); *(uint8_t*)out = (uint8_t)n; memcpy((char*)out + 1, s, n); return n < 24; }
void cinder_smolstr_drop(void*) {}

struct Color { uint32_t set; float h, s, l, a; };
constexpr size_t kProps = 0x2a8;
static uint8_t g_seen[kProps];
static u64 __fastcall builder(u64, u64 props, u64, u64, u64, u64, u64, u64, u64, u64, u64, u64) { memcpy(g_seen, (void*)props, kProps); return 7; }
static std::map<void*, void*> g_hooks;
MH_STATUS WINAPI MH_CreateHook(LPVOID target, LPVOID detour, LPVOID* orig) { g_hooks[target] = detour; *orig = (void*)&builder; return MH_OK; }
MH_STATUS WINAPI MH_EnableHook(LPVOID) { return MH_OK; }
const char* WINAPI MH_StatusToString(MH_STATUS) { return "MH_OK"; }

using row_t = u64(__fastcall*)(u64, u64, u64, u64, u64, u64, u64, u64, u64, u64, u64, u64);
static u64 g_user = 1000000000000000002ull;
static uint8_t g_row[kProps];
static Color draw(Color theirs) {
    memset(g_row, 0xa5, sizeof g_row);
    u64 guild = 1000000000000000001ull;
    memcpy(g_row + 0x08, &guild, 8);
    memset(g_row + 0x240, 0, 24);
    g_row[0x240] = 5;
    memcpy(g_row + 0x241, "alice", 5);
    memcpy(g_row + 0x270, &g_user, 8);
    memcpy(g_row + 0x280, &theirs, sizeof theirs);
    g_row[0x29e] = 0;
    uint8_t before[kProps];
    memcpy(before, g_row, kProps);
    CHECK(((row_t)g_hooks[g_fn[1]])(1, (u64)g_row, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12) == 7);
    for (size_t i = 0; i < kProps; i++)
        if (g_seen[i] != before[i] && !(i >= 0x280 && i < 0x294) && !(i >= 0x240 && i < 0x258)) { CHECK(!"another byte of the row changed"); break; }
    Color c;
    memcpy(&c, g_seen + 0x280, sizeof c);
    return c;
}
static bool same(const Color& a, const Color& b) { return !memcmp(&a, &b, sizeof a); }

int main(int argc, char**) {
    const bool wide_run = argc > 1;   // the check that turns colours off for good is once per run: a second one for the other reason
    const Color none{}, pink{1, 0.95f, 0.8f, 0.6f, 0.5f};
    // A builder that doesn't copy the colour from there.
    CHECK(member_row_install() && !member_row_colors_on());
    g_rgb = 0x57f287;
    CHECK(same(draw(pink), pink) && g_asked == 0);

    const uint8_t copy[] = {0x8b, 0x82, 0x90, 0x02, 0x00, 0x00, 0x89, 0x85, 0x80, 0x01, 0x00, 0x00, 0x0f, 0x10, 0x82, 0x80, 0x02, 0x00, 0x00};
    memcpy(g_fn[1] + 0xe3, copy, sizeof copy);   // as on 2.0.102170
    CHECK(member_row_install() && member_row_colors_on());

    // The list keeps its rows while its key is the same: another one only after a change.
    CHECK(key_of("member-list-rows") == "member-list-rows");
    member_rows_changed();
    const std::string key = key_of("member-list-rows");
    CHECK(key.starts_with("member-list-rows") && key != "member-list-rows" && key_of("member-list-rows") == key);
    member_rows_changed();
    CHECK(key_of("another-list") == "another-list" && key_of("member-list-rows") != key);

    g_user++, g_rgb = -1;
    CHECK(same(draw(pink), pink) && g_asked == 1 && g_colored);
    CHECK(same(draw(none), none) && g_asked == 2 && !g_colored);   // another colour of Discord's: asked again

    g_user++, g_rgb = 0x57f287;
    const NameHsl want = name_readable(0x57f287, 0x323339);
    Color c = draw(none);
    CHECK(c.set == 1 && c.h == want.h && c.s == want.s && c.l == want.l && c.a == 1.0f);
    int asked = g_asked;
    c = draw(none);
    CHECK(c.set == 1 && g_asked == asked);   // kept
    g_js_free = false, g_gen++;
    c = draw(none);
    CHECK(c.set == 1 && c.h == want.h);      // JS is busy: the last answer
    g_js_free = true;
    c = draw(pink);
    CHECK(c.h == want.h && c.a == 0.5f);     // as see-through as Discord's
    g_rename = "bob";
    g_gen++;
    c = draw(none);
    CHECK(c.set == 1 && g_seen[0x240] == 3 && !memcmp(g_seen + 0x241, "bob", 3));   // with a plugin's name
    g_rename.clear();
    g_rgb = -1, g_gen++;
    CHECK(same(draw(pink), pink));           // the plugin was turned off

    // Something else is there: Discord's stays, for good.
    g_rgb = 0x57f287, g_gen++;
    // (no other kind of value, or a hue that is none). Names still come, and colours aren't asked for any more.
    const Color odd = wide_run ? Color{1, 4.0f, 1, 1, 1} : Color{7, 1, 1, 1, 1};
    g_rename = "bob", asked = g_asked;
    CHECK(member_row_colors_on());
    CHECK(same(draw(odd), odd) && g_log.find(wide_run ? "unexpected name colour (1)" : "unexpected name colour (7)") != std::string::npos);
    CHECK(g_asked == asked && !memcmp(g_seen + 0x241, "bob", 3) && !member_row_colors_on());
    CHECK(same(draw(none), none));
    printf("%d/%d checks passed\n", g_checks - g_fail, g_checks);
    return g_fail != 0;
}
