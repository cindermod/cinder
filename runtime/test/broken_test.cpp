// core/broken.cpp: the list of what a version of Discord broke. Run: test\broken_test.cmd (Windows), sh test/broken_test.sh (Linux)
#include "core/broken.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "core/symbols.h"
#include <MinHook.h>
#include <cstdarg>
#include <cstdio>
#include <cstring>
#include <cstdlib>
#include <fstream>
#include "core/health.h"
#include "core/platform.h"

namespace fs = std::filesystem;
void vp_log(const char*, ...) {}
MH_STATUS WINAPI MH_CreateHook(LPVOID, LPVOID, LPVOID*) { return MH_OK; }
MH_STATUS WINAPI MH_EnableHook(LPVOID) { return MH_OK; }
MH_STATUS WINAPI MH_DisableHook(LPVOID) { return MH_OK; }
MH_STATUS WINAPI MH_QueueEnableHook(LPVOID) { return MH_OK; }
MH_STATUS WINAPI MH_QueueDisableHook(LPVOID) { return MH_OK; }
MH_STATUS WINAPI MH_ApplyQueued(VOID) { return MH_OK; }
const char* WINAPI MH_StatusToString(MH_STATUS) { return "MH_OK"; }

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; printf("line %d: %s\n", __LINE__, #c); } } while (0)

static uint8_t image[0x1000] = {};   // a made-up program
#ifdef _WIN32
#define HERE "windows"
#else
#define HERE "linux"
uint8_t* cinder_exe_hi() { return image + sizeof image; }   // (platform/linux/win32.cpp)
bool cinder_exe_readable(const void* p, size_t n) { return (uint8_t*)p >= image && (uint8_t*)p + n <= image + sizeof image; }
#endif

static int g_broken_installs = 0, g_fine_installs = 0, g_fixed_installs = 0;
static NativePatch g_broken_patch{"PinDMs", [] { g_broken_installs++; return true; }, true};
static NativePatch g_fine_patch{"Fine", [] { g_fine_installs++; return true; }, true};

static NativePatch g_absent_patch{"Absent", [] { return false; }, true, "loading.quotes"};
static NativePatch g_waiting_patch{"Waiting", [] { return true; }, false};

static BrokenList parse(const std::string& entries, const char* build = "phoenix-2.0.5") {
    return cinder_broken_parse("{\"format\": 1, \"entries\": [" + entries + "]}", "windows", build);
}
static bool nothing(const BrokenList& l) { return l.plugins.empty() && l.features.empty() && l.symbols.empty(); }
static void put(const fs::path& dir, const std::string& text) { std::ofstream(dir / "blocked.json", std::ios::binary) << text; }

int main(int argc, char** argv) {
    // A new folder of its own, given by broken_test.cmd.
    if (argc < 2 || !*argv[1] || !fs::is_directory(argv[1]) || !fs::path(argv[1]).is_absolute()) { printf("no folder\n"); return 2; }
    const fs::path dir = argv[1];
    if (cinder_safe_mode()) {   // CINDER_SAFE=1, no list of what is broken
        { std::ofstream(dir / "settings.json") << R"({"plugins": {"Fine": {"enabled": true}}})"; }
        cinder_settings_init(dir / "settings.json");
        cinder_broken_apply(dir);
        cinder_install_native_patches(true);
        CHECK(!cinder_plugin_enabled("Fine", false) && !cinder_plugin_enabled("Unset", true));
        CHECK(g_fine_installs == 0 && g_broken_installs == 0 && cinder_features_json().empty());
        CHECK(cinder_setting("Fine", "enabled") == true);
        CHECK(cinder_setting_set_bool("Fine", "other", true) && cinder_settings_flush());
        std::ifstream f(dir / "settings.json");
        CHECK(nlohmann::json::parse(f) == nlohmann::json::parse(R"({"plugins": {"Fine": {"enabled": true, "other": true}}})"));
        printf("%d/%d checks passed (safe mode)\n", g_checks - g_fail, g_checks);
        return g_fail ? 1 : 0;
    }
    CHECK(cinder_features_json().empty());   // before any install: the core says nothing

    BrokenList l = parse(R"({"platform": "windows", "build": "2.0.5", "plugins": ["PinDMs"], "features": ["text.typing"], "symbols": ["dm_sort_key"], "why": "Moved", "later": 1})");
    CHECK(l.plugins.size() == 1 && l.plugins["PinDMs"] == "Moved");
    CHECK(l.features.size() == 1 && l.features["text.typing"] == "Moved");
    CHECK(l.symbols.count("dm_sort_key") == 1 && l.refused == 0);
    CHECK(!nothing(parse(R"({"platform": "windows", "build": "phoenix-2.0.5", "plugins": ["A"]})")));
    CHECK(!nothing(parse(R"({"platform": "windows", "build": "2.0.5", "plugins": ["A"], "type": "off"})")));

    // for somebody else, or of a kind this version does not know
    CHECK(nothing(parse(R"({"platform": "linux", "build": "2.0.5", "plugins": ["A"]})")));
    CHECK(nothing(parse(R"({"platform": "windows", "build": "2.0.50", "plugins": ["A"]})")));
    CHECK(nothing(parse(R"({"platform": "windows", "plugins": ["A"]})")));
    CHECK(nothing(parse(R"({"build": "2.0.5", "plugins": ["A"]})")));
    CHECK(nothing(parse(R"({"platform": "windows", "build": "2.0.5", "plugins": ["A"], "type": "warn"})")));
    CHECK(nothing(parse(R"({"platform": "windows", "build": "2.0.5", "plugins": ["A"], "type": 1})")));
    CHECK(nothing(parse(R"({"platform": "windows", "build": "", "plugins": ["A"]})", "")));

    // an entry of the wrong shape is left out, the one after it counts
    const std::string good = R"(,{"platform": "windows", "build": "2.0.5", "plugins": ["B"]})";
    for (const char* bad : {"1", "null", "[]", "\"x\"", R"({"platform": "windows", "build": "2.0.5", "plugins": "A"})",
                            R"({"platform": "windows", "build": "2.0.5", "plugins": ["A", 1]})", R"({"platform": "windows", "build": "2.0.5", "plugins": ["A"], "symbols": {}})",
                            R"({"platform": 1, "build": "2.0.5", "plugins": ["A"]})", R"({"platform": "windows", "build": 2, "plugins": ["A"]})",
                            R"({"platform": "windows", "build": "2.0.5", "plugins": [""]})", R"({"platform": "windows", "build": "2.0.5", "plugins": ["A\n"]})"}) {
        l = parse(bad + good);
        CHECK(l.plugins.size() == 1 && l.plugins.count("B"));
    }
    CHECK(parse(R"({"platform": "windows", "build": "2.0.5", "plugins": ["A"], "why": 5})").plugins["A"].empty());
    CHECK(parse(R"({"platform": "windows", "build": "2.0.5", "plugins": ["A"], "why": ")" + std::string(201, 'x') + "\"}").plugins["A"].empty());

    // what Cinder needs is refused; the rest of the entry counts
    l = parse(R"({"platform": "windows", "build": "2.0.5", "plugins": ["Settings", "Updater", "NoTrack", "A"], "features": ["settings.pages", "http.block", "notice", "keys"],
                  "symbols": ["ui_div", "crash_reports_gate_branch_3", "settings_sidebar", "rest_request", "shown_notice_set", "ui_site_typing", "text_paint"]})");
    CHECK(l.plugins.size() == 1 && l.features.size() == 1 && l.symbols.size() == 2 && l.refused == 11);

    // the settings footer's text, and toasts with the hook that shows them
    l = parse(R"({"platform": "windows", "build": "2.0.5", "features": ["slot.settingsFooter", "slot.chatbar"],
                  "symbols": ["ui_site_settings_footer", "toast_show", "theme_current", "theme_resolve", "ui_site_rail_item"]})");
    CHECK(l.features.size() == 1 && l.features.count("slot.chatbar") && l.refused == 4);
    CHECK(l.symbols == (std::set<std::string>{"theme_resolve", "ui_site_rail_item"}));

    // not a list at all
    for (const std::string& bad : {std::string(), std::string("{"), std::string("[]"), std::string("null"), std::string("\0\xff\xfe", 3), std::string("{\"entries\": []}"),
                                   std::string(R"({"format": 2, "entries": [{"platform": "windows", "build": "2.0.5", "plugins": ["A"]}]})"),
                                   std::string(R"({"format": "1", "entries": []})"), std::string(R"({"format": 1, "entries": {}})"), std::string(60000, '[')})
        CHECK(nothing(cinder_broken_parse(bad, "windows", "2.0.5")));
    CHECK(nothing(cinder_broken_parse(R"({"format": 1, "entries": [{"platform": "windows", "build": "2.0.5", "plugins": ["A"]}]})" + std::string(65536, ' '), "windows", "2.0.5")));
    {
        std::string many;
        for (int i = 0; i < 201; i++) many += std::string(i ? "," : "") + R"({"platform": "windows", "build": "2.0.5", "plugins": ["A"]})";
        CHECK(nothing(parse(many)));
    }

    // applied: files that change nothing first
#ifdef _WIN32
    IMAGE_DOS_HEADER* dos = (IMAGE_DOS_HEADER*)image;
    dos->e_lfanew = 0x100;
    ((IMAGE_NT_HEADERS*)(image + 0x100))->OptionalHeader.SizeOfImage = sizeof image;
#endif
    image[0x800] = 0x55;
    const char* map = R"({"version": "phoenix-2.0.5", "symbols": {"dm_sort_key": {"rva": 2048, "head": "55"}, "ui_div": {"rva": 2048, "head": "55"}}})";
    cinder_symbols_load(map, image);
    { std::ofstream(dir / "settings.json") << R"({"plugins": {"PinDMs": {"enabled": true}, "Fine": {"enabled": true}}})"; }
    cinder_settings_init(dir / "settings.json");
    cinder_broken_apply({});
    cinder_broken_apply(dir);   // no file
    put(dir, "{\"format\": 1, \"entries\": [");
    cinder_broken_apply(dir);
    put(dir, std::string(3 << 20, 'x'));
    cinder_broken_apply(dir);
    CHECK(nothing(cinder_broken()) && cinder_plugin_enabled("PinDMs", false) && cinder_symbol("dm_sort_key") == image + 0x800);

    put(dir, R"({"format": 1, "entries": [{"platform": ")" HERE R"(", "build": "2.0.5", "plugins": ["PinDMs", "Settings"], "symbols": ["dm_sort_key", "ui_div"], "why": "Moved"}]})");
    cinder_broken_apply(dir);
    CHECK(!cinder_plugin_enabled("PinDMs", true) && cinder_plugin_blocked("PinDMs"));
    CHECK(cinder_plugin_enabled("Fine", false) && !cinder_plugin_blocked("Fine") && cinder_plugin_enabled("Settings", true));
    CHECK(cinder_setting_bool("PinDMs", "enabled", false));   // the saved choice
    CHECK(!cinder_symbol("dm_sort_key") && !cinder_symbol_opt("dm_sort_key") && !cinder_symbol_unchecked("dm_sort_key") && cinder_symbol_head("dm_sort_key").empty());
    CHECK(cinder_symbol("ui_div") == image + 0x800);
    cinder_symbols_load(map, image);   // loaded again: still off
    CHECK(!cinder_symbol("dm_sort_key"));
    CHECK(cinder_install_native_patches(true) == "Waiting");   // the others are portable: nothing to report about them on any build
    CHECK(g_broken_installs == 0 && g_fine_installs == 1);

    // what the installs came to, for the Plugins page; nothing about one that the list has off
#ifdef _WIN32
    const char* quotes = "missing";
#else
    const char* quotes = "no";   // nothing for it on Linux yet
#endif
    cinder_feature("menu.message", false);
    cinder_feature("menu.message", true);
    cinder_feature("menu.user", false);
    CHECK(nlohmann::json::parse(cinder_features_json()) == nlohmann::json({{"hook.Fine", "yes"}, {"hook.Absent", "missing"}, {"hook.Waiting", "missing"},
        {"loading.quotes", quotes}, {"menu.message", "yes"}, {"menu.user", "missing"}}));
    CHECK(nlohmann::json::parse(cinder_health_json())["features"]["loading.quotes"] == quotes);

    // core/js.cpp plugins_lack: the pages read it from the plugin
    PluginDef def;
    def.name = "Lacking", def.description = "d";
    cinder_register_plugin(def);
    cinder_plugin_lacks("Nobody", "Off here", nullptr);
    cinder_plugin_lacks("Lacking", nullptr, "A part");
    const PluginDef& lacking = cinder_plugins().back();
    CHECK(!lacking.off && !strcmp(lacking.note, "A part"));
    cinder_plugin_lacks("Lacking", "Does nothing", nullptr);
    CHECK(!strcmp(lacking.off, "Does nothing") && !lacking.note);
    cinder_plugin_describe("Nobody", "x");
    cinder_plugin_describe("Lacking", "Allowed");
    CHECK(!strcmp(lacking.description, "Allowed"));

    static NativePatch one{"One", [] { g_fixed_installs++; return true; }}, two{"Two", [] { g_fixed_installs++; return true; }};
    CHECK(cinder_install_native_patches(true) == "Waiting, One, Two" && g_fixed_installs == 0);
    CHECK(cinder_install_native_patches(false).empty() && g_fixed_installs == 2);

    printf("%d/%d checks passed\n", g_checks - g_fail, g_checks);
    return g_fail ? 1 : 0;
}
