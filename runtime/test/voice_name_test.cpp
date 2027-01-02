// ui/role_colors.cpp: whose name in a voice channel gets a plugin's colour. Build and run test/voice_name_test.sh from runtime/.
// It runs twice: with "in-place" the leaf and text_color change the element they are given (voice_name_leaf_in_place).
// Both times also with the row that has no leaf (voice_row), whose names are told by where text_color is called from.
#include <cstdio>
#include <cstdlib>
#include "ui/role_colors.cpp"

static bool g_new = false;
static uint8_t g_exe[4];
static int g_bad = 0;
static void check(const char* name, bool ok) { if (!ok) { g_bad++; printf("FAIL %s\n", name); } }

struct Div { uint32_t rgba, times; uint8_t rest[kDivSize - 8]; };
struct Env { const uint8_t* speaking; };
static const uint32_t kPlain = 0x949ba4ff, kSpeaking = 0x23a55aff;
static uint8_t g_speaks = 0;
static Env g_env{&g_speaks};
static Div g_drawn;
static row_t g_row_detour = nullptr;
static void* g_leaf_detour = nullptr;

static void* old_text_color(void* out, void* in, uint32_t rgba) {
    check("the element isn't built from itself", out != in);
    Div d = *(Div*)in;
    d.rgba = rgba, d.times++;
    *(Div*)out = d;
    return out;
}
static void* old_leaf(void* out, void* in, void** env) { return old_text_color(out, in, **(uint8_t**)env ? kSpeaking : kPlain); }
static void* new_text_color(void* div, uint32_t rgba) { ((Div*)div)->rgba = rgba, ((Div*)div)->times++; return div; }
static void* new_leaf(void* div, void** env) { return new_text_color(div, **(uint8_t**)env ? kSpeaking : kPlain); }
static void leaf() {
    Div in{}, out{};
    in.rest[5] = 7;
    if (g_new) check("the element comes back", ((leaf_in_place_t)g_leaf_detour)(&in, (void**)&g_env) == &in), g_drawn = in;
    else check("the element comes back", ((leaf_t)g_leaf_detour)(&out, &in, (void**)&g_env) == &out), g_drawn = out;
    check("the rest of the element stays", g_drawn.rest[5] == 7);
}
static u64 phoenix_row(ARGS12) {
    check("all arguments arrive", a1 == 1 && a2 == 2 && a6 == 6 && a7 == 7 && a8 == 8 && a9 == 9 && a10 == 10 && a11 == 11 && a12 == 12);
    leaf();
    return 77;
}

// --- voice_row: props with the ids and the speaking byte, and three calls of text_color: both names and another element
#ifdef _MSC_VER
#define NOINLINE __declspec(noinline)
#else
#define NOINLINE __attribute__((noinline))
#endif
static const int kUser = 0xe0, kChannel = 0xd8, kSpeakingAt = 0x10f;
static voice_row_t g_voice_row_detour = nullptr;
static text_color_in_place_t g_text_detour = nullptr;
static uint8_t *g_back = nullptr, *g_back_1, *g_back_2;
static Div g_first, g_second, g_other;
static volatile int g_after = 0;   // so no call below is a jump
static NOINLINE void* probe(void* div, uint32_t) { g_back = (uint8_t*)_ReturnAddress(); return div; }
static NOINLINE void name_1(text_color_in_place_t f, uint32_t rgba) { f(&g_first, rgba); g_after = 1; }
static NOINLINE void name_2(text_color_in_place_t f, uint32_t rgba) { f(&g_second, rgba); g_after = 2; }
static NOINLINE void other(text_color_in_place_t f, uint32_t rgba) { f(&g_other, rgba); g_after = 3; }
static int g_rows = 0;
static void* voice_row(const uint8_t* props, void* theme, float scale, void* style, void* a5) {
    check("voice_row: all arguments arrive", theme == (void*)2 && scale == 1.25f && style == (void*)4 && a5 == (void*)5);
    const uint32_t c = props[kSpeakingAt] ? kSpeaking : kPlain;
    if (g_rows++ == 1) voice_row_hook(props, theme, scale, style, a5);   // a row in a row: the outer one goes on as before
    g_first = g_second = g_other = {};
    name_1(g_text_detour, c), other(g_text_detour, c), name_2(g_text_detour, c);
    return (void*)78;
}
static bool draw_row(uint32_t first, uint32_t second, u64 user, u64 channel = 30, bool speaks = false) {
    alignas(8) uint8_t props[0x118] = {};
    memcpy(props + kUser, &user, 8), memcpy(props + kChannel, &channel, 8), props[kSpeakingAt] = speaks;
    check("voice_row: Phoenix's answer comes back", g_voice_row_detour(props, (void*)2, 1.25f, (void*)4, (void*)5) == (void*)78);
    check("voice_row: each element is coloured once, another one as Discord does",
          g_first.times == 1 && g_second.times == 1 && g_other.times == 1 && g_other.rgba == (speaks ? kSpeaking : kPlain));
    return g_first.rgba == first && g_second.rgba == second;
}
static std::string g_no_field;
int64_t cinder_field_opt(const char* name, int64_t absent) {
    const std::string n = name;
    if (n == g_no_field) return absent;
    if (n == "voice_row_user") return kUser;
    if (n == "voice_row_channel") return kChannel;
    if (n == "voice_row_speaking") return kSpeakingAt;
    if (n == "voice_row_name_1") return g_back_1 - (uint8_t*)&voice_row;
    if (n == "voice_row_name_2") return g_back_2 - (uint8_t*)&voice_row;
    return absent;
}

void vp_log(const char*, ...) {}
static u64 g_guild, g_user;
static int g_asked = 0;
static int32_t g_rgb = -1;
bool cinder_js_user_color(const char* kind, uint64_t guild, uint64_t user, int32_t* rgb) {
    g_asked++, g_guild = guild, g_user = user, *rgb = strcmp(kind, "voice") ? -1 : g_rgb;
    return true;
}
static u64 g_channel;
bool cinder_js_voice_color(uint64_t channel, uint64_t user, int32_t* rgb) {
    g_asked++, g_channel = channel, g_user = user, *rgb = g_rgb;
    return true;
}
bool cinder_js_name_color(const char*, const std::string&, int32_t*) { return false; }
uint64_t cinder_js_open_guild() { return 0; }
bool cinder_js_user_color_texts(std::string&) { return false; }
void native_page_request_redraw() {}
uint8_t* cinder_exe_base() { return g_exe; }
static std::string g_missing;
static bool g_has_row = false;
uint8_t* cinder_symbol_opt(const char* name) {
    const std::string n = name, end = g_new ? "_in_place" : "";
    if (n == g_missing) return nullptr;
    if (n == "voice_row") return g_has_row ? (uint8_t*)&voice_row : nullptr;
    if (n == "voice_row_text_color") return g_has_row ? (uint8_t*)&new_text_color : nullptr;
    if (n == "voice_user_row") return g_exe + 1;
    if (n == "voice_name_leaf" + end) return g_exe + 2;
    if (n == "role_text_color" + end) return g_new ? (uint8_t*)&new_text_color : (uint8_t*)&old_text_color;
    return nullptr;
}
MH_STATUS WINAPI MH_CreateHook(LPVOID target, LPVOID detour, LPVOID* original) {
    if (target == (void*)&voice_row) g_voice_row_detour = (voice_row_t)detour, *original = target;
    else if (target == (void*)&new_text_color && detour == (void*)&voice_text_color_hook) g_text_detour = (text_color_in_place_t)detour, *original = target;
    else if (target == g_exe + 1) g_row_detour = (row_t)detour, *original = (void*)&phoenix_row;
    else g_leaf_detour = detour, *original = g_new ? (void*)&new_leaf : (void*)&old_leaf;
    return MH_OK;
}
const char* WINAPI MH_StatusToString(MH_STATUS) { return ""; }
MH_STATUS cinder_enable_hook(void*, const char*) { return MH_OK; }
static ULONGLONG g_now = 10000;
#ifndef _WIN32
ULONGLONG GetTickCount64() { return g_now; }
CinderFaultGuard::CinderFaultGuard() {}
CinderFaultGuard::~CinderFaultGuard() {}
void CinderFaultGuard::caught() noexcept {}
void CinderFaultGuard::stopped() noexcept {}
#endif

// The row of this user is drawn; the colour of the name in it. guild 0: in a call, not in a server.
static uint32_t draw(u64 user, u64 guild = 20) {
    static u64 record[0x10];
    record[0x48 / 8] = user;
    check("Phoenix's answer comes back", g_row_detour(1, 2, guild ? 0xabc00000001ull : 0, guild, (u64)record, 6, 7, 8, 9, 10, 11, 12) == 77);
    return g_drawn.rgba;
}

int main(int argc, char** argv) {
    g_new = argc > 1 && !strcmp(argv[1], "in-place");
    const std::string end = g_new ? "_in_place" : "";
    for (const std::string& name : {"role_text_color" + end, "voice_name_leaf" + end}) {
        g_missing = name;
        check("without one of them nothing is hooked", !role_colors_install() && !g_row_detour);
    }
    g_missing = "";
    check("the hooks go in", role_colors_install() && g_row_detour && g_leaf_detour);

    check("no plugin colours it: Discord's colour", draw(101) == kPlain && g_drawn.times == 1);
    check("the plugins are asked about this user here", g_asked == 1 && g_guild == 20 && g_user == 101);
    g_rgb = 0x12ab34;
    check("a plugin's colour", draw(102) == 0x12ab34ff && g_drawn.times == 2);
    const int asked = g_asked;
    check("the answer is kept for a moment", draw(102) == 0x12ab34ff && g_asked == asked);
    g_speaks = 1;
    check("who speaks keeps Discord's colour", draw(103) == kSpeaking);
    g_speaks = 0;
    check("outside a server nobody is asked", draw(104, 0) == kPlain && g_asked == asked);
    leaf();
    check("a name outside a row stays", g_drawn.rgba == kPlain && g_asked == asked);

    // voice_row, on its own in the map: a build without the leaf
    name_1(&probe, 0), g_back_1 = g_back;
    name_2(&probe, 0), g_back_2 = g_back;
    check("the two calls are told apart", g_back_1 && g_back_2 && g_back_1 != g_back_2);
    g_has_row = true;
    for (const char* name : {"voice_row_user", "voice_row_channel", "voice_row_speaking", "voice_row_name_1", "voice_row_name_2"}) {
        g_no_field = name;
        check("voice_row: without one of its fields it isn't hooked, and the leaf still is", role_colors_install() && !g_voice_row_detour && !g_text_detour);
    }
    g_no_field = "";
    for (const char* name : {"voice_row", "voice_row_text_color"}) {
        g_missing = name;
        check("voice_row: nor without one of its functions", role_colors_install() && !g_voice_row_detour && !g_text_detour);
    }
    g_missing = "voice_name_leaf" + end;
    check("voice_row: hooked where the leaf is missing", role_colors_install() && g_voice_row_detour && g_text_detour);
    g_rgb = -1;
    check("voice_row: no plugin colours it: Discord's colour", draw_row(kPlain, kPlain, 201));
    check("voice_row: the plugins are asked about this user in this channel", g_channel == 30 && g_user == 201);
    g_rgb = 0x12ab34;
    check("voice_row: a plugin's colour on both names, also after a row in the row", draw_row(0x12ab34ff, 0x12ab34ff, 202));
    const int before = g_asked;
    check("voice_row: who speaks keeps Discord's colour", draw_row(kSpeaking, kSpeaking, 203, 30, true) && g_asked == before);
    check("voice_row: without a channel or a user nobody is asked", draw_row(kPlain, kPlain, 204, 0) && draw_row(kPlain, kPlain, 0) && g_asked == before);
    g_first = {};
    name_1(g_text_detour, kPlain);
    check("voice_row: the same call outside a row stays", g_first.rgba == kPlain && g_first.times == 1 && g_asked == before);
    printf("voice_name: %s%s\n", g_bad ? "FAILED" : "all pass", g_new ? " (in place)" : "");
    return g_bad != 0;
}
