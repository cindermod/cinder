// The icons in styled names (ui/display_name.cpp) without Discord: a made-up painter call with 0x38-byte
// and with 0x40-byte glyphs (map symbols display_name_paint and display_name_paint_40) hands the icon
// painter each glyph's byte, place and room, draws under the mask the painter was entered with, and
// leaves a name in several lines alone. The file is included, for its hooks; the rest is stubbed below.
//   cl /nologo /EHsc /std:c++20 /I. /Ithird_party\minhook\include test\display_name_test.cpp   (from runtime\; Windows)
#include "../ui/display_name.cpp"
#include "test/hook_at_once.h"   // (no batch in a test: hooks go in at once)
#include <cstdarg>
#include <map>
#include <vector>

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; fprintf(stderr, "line %d: CHECK(%s) failed\n", __LINE__, #c); } } while (0)

static std::map<std::string, uint8_t*> g_syms;
static std::map<std::string, int64_t> g_fields;
static std::string g_build = "phoenix-2.0.101989";
static std::vector<InlineGlyph> g_seen;
static size_t g_depth_seen = 0;
static int g_draw_calls = 0, g_orig_calls = 0;
static uint8_t g_code[4][16];

void vp_log(const char*, ...) {}
void* modal_app() { return nullptr; }
// Cinder's folder: one the test makes itself, never an empty path (that would be the root of the drive).
// display_name.cpp only looks for probes.txt in it; the folder is removed again, and only while empty.
static std::wstring g_dir;
std::wstring native_page_cinder_dir() { return g_dir; }
static bool make_own_dir() {
    wchar_t tmp[MAX_PATH];
    DWORD n = GetTempPathW(MAX_PATH, tmp);
    if (n == 0 || n >= MAX_PATH) return false;
    for (int k = 0; k < 20; k++) {
        std::wstring d = std::wstring(tmp) + L"cinder-display-name-test." + std::to_wstring(GetCurrentProcessId()) + L"." +
                         std::to_wstring(GetTickCount64()) + L"." + std::to_wstring(k);
        if (CreateDirectoryW(d.c_str(), nullptr)) { g_dir = d; return true; }   // (fails when it is already there)
    }
    return false;
}
uint8_t* cinder_exe_base() { return g_code[0]; }
uint8_t* cinder_symbol_opt(const char* n) { auto f = g_syms.find(n); return f == g_syms.end() ? nullptr : f->second; }
int64_t cinder_field_opt(const char* n, int64_t absent) { auto f = g_fields.find(n); return f == g_fields.end() ? absent : f->second; }
const char* cinder_build() { return g_build.c_str(); }
bool inline_icons_available() { return true; }
void* make_prehook_stub(void*, uintptr_t, void**) { return g_code[3]; }
static void __fastcall orig_glyphs(uint8_t*, void*, float) { g_orig_calls++; }
MH_STATUS WINAPI MH_CreateHook(LPVOID, LPVOID detour, LPVOID* orig) {
    if (detour == (void*)&glyphs_hook) *orig = (void*)&orig_glyphs;
    return MH_OK;
}
MH_STATUS WINAPI MH_EnableHook(LPVOID) { return MH_OK; }
const char* WINAPI MH_StatusToString(MH_STATUS) { return "MH_OK"; }
int inline_icons_paint_glyphs(const uint8_t*, size_t, const InlineGlyph* g, size_t ng, float, void* window, void*, float*) {
    g_draw_calls++;
    g_seen.assign(g, g + ng);
    if (g_mask_ptr) g_depth_seen = *(size_t*)((uint8_t*)window + g_mask_ptr + 8);
    return 1;
}

template <class T> static void put(uint8_t* at, T v) { memcpy(at, &v, sizeof v); }

// One painter call over glyphs that start at `idx`, 10 px apart. lines: the name comes from its Arc.
static void paint(size_t size, const std::string& name, const std::vector<size_t>& idx, bool lines, size_t mask) {
    static uint8_t window[0x5000], state[0x100], arc[0x100], frame[0x100];
    static float masks[4][4];
    size_t shift = size - 0x38;
    std::vector<uint8_t> glyphs(idx.size() * size + 1);
    for (size_t k = 0; k < idx.size(); k++) {
        uint8_t* e = glyphs.data() + k * size;
        put<uint64_t>(e, 1);          // a colour group: not a place in the text
        put<uint64_t>(e + 8, 77);
        if (shift) { put(e + 0x10, 0.5f); put(e + 0x14, 0.25f); }
        put<uint64_t>(e + shift + 0x18, idx[k]);
        put(e + shift + 0x20, 10.f * k);
        put(e + shift + 0x24, 1.f);
        put(e + shift + 0x28, 10.f * (k + 1));
    }
    memset(window, 0, sizeof window); memset(state, 0, sizeof state); memset(arc, 0, sizeof arc);
    uint8_t* text = lines ? arc + 0x10 + 0x50 : state + 0x70;
    put<uint64_t>(state, lines ? 1 : 2);
    put(state + 0x10, arc);
    text[0] = 24;
    put(text + 8, name.data());
    put(text + 16, name.size());
    put(state + 0xa4, 16.f);
    if (mask) { put(window + mask, &masks[0][0]); put<size_t>(window + mask + 8, 1); }
    float bounds[4] = {100, 200, 80, 20};
    put(frame + 0x30, &bounds[0]); put(frame + 0x48, &window[0]); put(frame + 0x50, &window[0]);
    g_seen.clear(); g_draw_calls = 0; g_depth_seen = 0;
    on_paint(0, (uintptr_t)state, (uintptr_t)glyphs.data(), idx.size(), 0, (uintptr_t)frame);
    if (mask) put<size_t>(window + mask + 8, 2);   // the painter's own mask
    uint8_t run[0x20] = {};
    put(run, glyphs.data()); put(run + 8, idx.size()); put(run + 0x10, 16.f); put(run + 0x14, 100.f); put(run + 0x18, 210.f);
    glyphs_hook(run, window, 2.f);
    if (mask) CHECK(*(size_t*)(window + mask + 8) == 2);   // put back
}

static void layout(size_t size, size_t mask) {
    std::string icon = std::string("\xe2\x80\x83\xf3\xa0\x84\x80") + session_marker::tag(session_marker::Icon) + "\xe2\x80\x89";
    std::string name = "Al" + icon;
    std::vector<size_t> whole = {0, 1, 2, name.size() - 3};
    CHECK(display_name_install());
    CHECK(g_glyph_size == size && g_mask_ptr == mask);
    paint(size, name, whole, false, mask);
    CHECK(g_draw_calls == 1 && g_seen.size() == 4);
    float dx = size == 0x40 ? 0.5f : 0, dy = size == 0x40 ? 0.25f : 0;
    if (g_seen.size() == 4) {
        CHECK(g_seen[2].idx == 2 && g_seen[2].x == 120.f + dx && g_seen[2].y == 213.f + dy && g_seen[2].x_end == 130.f);
        CHECK(g_seen[3].idx == name.size() - 3);
    }
    CHECK(g_depth_seen == (mask ? 1u : 0u));
    paint(size, name, whole, true, mask);            // one line that is the whole name
    CHECK(g_draw_calls == 1);
    paint(size, "Al " + name, whole, true, mask);    // the second line of two: places in the line
    CHECK(g_draw_calls == 0);
    paint(size, "Alice", {0, 1, 2, 3, 4}, false, mask);   // no icon
    CHECK(g_draw_calls == 0);
}

int main() {
    if (!make_own_dir()) { fprintf(stderr, "no folder of its own for Cinder's folder: nothing was run\n"); return 2; }
    CHECK(!display_name_install());   // nothing in the map
    g_syms["display_name_glyphs"] = g_code[1];
    g_syms["display_name_paint_40"] = g_code[2];
    g_syms["display_name_paint"] = g_code[2];    // both: the glyphs' size isn't known
    CHECK(!display_name_install());
    g_syms.erase("display_name_paint");
    g_fields["window_content_masks"] = 0x2e68;
    layout(0x40, 0x2e68);
    g_fields["window_content_masks"] = 0x2e6c;   // not a place for a pointer
    layout(0x40, 0);
    g_fields.clear();
    layout(0x40, 0);
    g_glyph_size = 0x38; g_glyph_shift = 0;
    g_syms.erase("display_name_paint_40");
    g_syms["display_name_paint"] = g_code[2];
    g_build = "phoenix-2.0.101652";
    layout(0x38, 0x2cd0);
    CHECK(g_orig_calls == 16);   // Discord's loop runs every time
    printf("%d checks, %d failed\n", g_checks, g_fail);
    if (!RemoveDirectoryW(g_dir.c_str())) { fprintf(stderr, "its own folder is not empty or is gone: left as it is\n"); return 1; }
    return g_fail != 0;
}
