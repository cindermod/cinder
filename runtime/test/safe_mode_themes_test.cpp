// ui/themes.cpp in a start with plugins and themes off (core/safe_mode.h): the theme the user has on is still listed as
// on, and none of its colours is used. Phoenix's functions, MinHook and the settings are stand-ins.
// Run: sh test/safe_mode_themes_test.sh
#include <cstdio>
#include <filesystem>
#include "ui/themes.cpp"

static std::wstring g_data;
void vp_log(const char*, ...) {}
extern const EmbeddedJs cinder_js_files[] = {{nullptr, nullptr, 0}};   // no themes that come with Cinder
uint8_t* cinder_symbol_opt(const char*) { return nullptr; }
int64_t cinder_field_opt(const char*, int64_t absent) { return absent; }
nlohmann::json cinder_setting(const char*, const char* key) {
    return std::string(key) == "enabledThemes" ? nlohmann::json{"on.css"} : nlohmann::json();
}
bool cinder_setting_set(const char*, const char*, const nlohmann::json&) { return true; }
std::wstring native_page_cinder_dir() { return g_data; }
void native_page_request_redraw() {}
MH_STATUS WINAPI MH_CreateHook(LPVOID, LPVOID, LPVOID*) { return MH_OK; }
MH_STATUS cinder_enable_hook(void*, const char*) { return MH_OK; }
const char* WINAPI MH_StatusToString(MH_STATUS) { return ""; }
bool modal_run_ui(std::function<void(const void*, void*, void*)>) { return false; }

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; printf("line %d: %s\n", __LINE__, #c); } } while (0)

int main(int argc, char** argv) {
    if (argc < 2) { printf("usage: safe_mode_themes_test <new folder>\n"); return 2; }
    const std::filesystem::path data = argv[1];
    std::filesystem::create_directories(data / "themes");
    for (const char* name : {"on.css", "off.css"}) std::ofstream(data / "themes" / name) << ":root { --a-000: #112233; }";
    g_data = cinder_wide(data.native());
    std::string blob = "{\"colors\": {";
    for (int i = 0; i < 120; i++) {
        char b[40];
        snprintf(b, sizeof b, "%s\"a-%03d\": \"#00000%d\"", i ? ", " : "", i, i % 10);
        blob += b;
    }
    CHECK(read_tokens((blob + "}}").c_str()));

    for (SafeMode mode : {SafeMode::Off, SafeMode::Asked, SafeMode::Crashed}) {
        g_safe_mode = mode;
        load_all();
        for (int b = 0; b < kBases; b++) CHECK(g_over[b].size() == (mode == SafeMode::Off ? 1u : 0u));
        CHECK(g_themes.size() == 2);
        for (const ThemeInfo& t : g_themes) CHECK(t.enabled == (t.file == "on.css") && t.colours == 1);
    }
    printf("%d/%d passed\n", g_checks - g_fail, g_checks);
    return g_fail != 0;
}
