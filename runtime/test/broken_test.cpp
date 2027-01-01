// core/broken.cpp: the list of what a version of Discord broke, and core/plugins.cpp with it.
// Run: test\broken_test.cmd (Windows) or sh test/broken_test.sh (Linux)
#include "core/broken.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "core/symbols.h"
#include <MinHook.h>
#include <cstdarg>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include "core/features.h"
#include "core/hook_batch.h"
#include "core/health.h"
#include "core/platform.h"

namespace fs = std::filesystem;
void vp_log(const char*, ...) {}
void cinder_health(const char*, const char*, bool, const std::string&) {}
MH_STATUS WINAPI MH_CreateHook(LPVOID, LPVOID, LPVOID*) { return MH_OK; }
MH_STATUS WINAPI MH_EnableHook(LPVOID) { return MH_OK; }
MH_STATUS WINAPI MH_DisableHook(LPVOID) { return MH_OK; }
MH_STATUS WINAPI MH_QueueEnableHook(LPVOID) { return MH_OK; }
MH_STATUS WINAPI MH_QueueDisableHook(LPVOID) { return MH_OK; }
MH_STATUS WINAPI MH_ApplyQueued(VOID) { return MH_OK; }
const char* WINAPI MH_StatusToString(MH_STATUS) { return "MH_OK"; }

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; printf("line %d: %s\n", __LINE__, #c); } } while (0)

#ifdef __linux__
#define HERE "linux"
uint8_t* cinder_exe_hi() { return nullptr; }   // (platform/linux/win32.cpp: the end isn't known, so nothing is refused)
bool cinder_exe_readable(const void*, size_t) { return true; }
#else
#define HERE "windows"
#endif

static int g_broken_installs = 0, g_fine_installs = 0, g_fixed_installs = 0;
static NativePatch g_broken_patch{"PinDMs", [] { g_broken_installs++; }, true};
static NativePatch g_fine_patch{"Fine", [] { g_fine_installs++; }, true};

static BrokenList parse(const std::string& entries, const char* build = "phoenix-2.0.5") {
    return cinder_broken_parse("{\"format\": 1, \"entries\": [" + entries + "]}", "windows", build);
}
static bool nothing(const BrokenList& l) { return l.plugins.empty() && l.features.empty() && l.symbols.empty(); }
static void put(const fs::path& dir, const std::string& text) { std::ofstream(dir / "blocked.json", std::ios::binary) << text; }

int main(int argc, char** argv) {
    // A new folder of its own, given by broken_test.cmd.
    if (argc < 2 || !*argv[1] || !fs::is_directory(argv[1]) || !fs::path(argv[1]).is_absolute()) { printf("no folder\n"); return 2; }
    const fs::path dir = argv[1];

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
    static uint8_t image[0x1000] = {};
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
    cinder_plugin_block("Another");
    cinder_plugin_block("PinDMs");
    CHECK(cinder_plugin_blocked("Another") && cinder_plugin_blocked("PinDMs") && !cinder_plugin_blocked("Fine"));
    CHECK(cinder_setting_bool("PinDMs", "enabled", false));   // the saved choice
    CHECK(!cinder_symbol("dm_sort_key") && !cinder_symbol_opt("dm_sort_key") && !cinder_symbol_unchecked("dm_sort_key") && cinder_symbol_head("dm_sort_key").empty());
    CHECK(cinder_symbol("ui_div") == image + 0x800);
    cinder_symbols_load(map, image);   // loaded again: still off
    CHECK(!cinder_symbol("dm_sort_key"));
    CHECK(cinder_install_native_patches(true).empty());   // all portable: nothing to report on any build
    CHECK(g_broken_installs == 0 && g_fine_installs == 1);
    static NativePatch one{"One", [] { g_fixed_installs++; }}, two{"Two", [] { g_fixed_installs++; }};
    CHECK(cinder_install_native_patches(true) == "One, Two" && g_fixed_installs == 0);
    CHECK(cinder_install_native_patches(false).empty() && g_fixed_installs == 2);

    // what each plugin's native side came to (core/features.h): by its hooks, by its own word, or with nothing here
    static NativePatch hooks{"Hooks", [] { cinder_enable_hook(cinder_symbol("ui_div")); }, true, "text.typing"};
    static NativePatch lacks{"Lacks", [] { cinder_symbol_opt("sound_play"); }, true};
    static NativePatch says{"Says", [] { cinder_feature_says(true); }, true};
    static NativePatch waits{"Waits", [] { cinder_feature_says(true); }};
    static NativeHelper helps{"Helps", "a", [](const nlohmann::json& a) { return a; }, true}, both{"Lacks", "b", [](const nlohmann::json& a) { return a; }, true};
    cinder_install_native_patches(true);
    auto is = [](const char* id) { const auto all = cinder_features::states(); const auto it = all.find(id); return it == all.end() ? std::string("-") : it->second.state; };
    CHECK(is("hook.Hooks") == "yes" && is("text.typing") == "yes" && is("hook.Says") == "yes" && is("hook.Helps") == "yes");
    CHECK(is("hook.Lacks") == "missing" && is("hook.Waits") == "missing" && is("hook.PinDMs") == "-" && is("hook.Fine") == "missing");

    // A label already in use keeps the same address through growth and reloads.
    const std::string label(128, 'a');
    const char* before = cinder_plugin_text(label);
    for (int i = 0; i < 512; ++i) cinder_plugin_text("label-" + std::to_string(i));
    CHECK(!strcmp(before, label.c_str()) && before == cinder_plugin_text(label));
    CHECK(cinder_plugin_text("one") == cinder_plugin_text(std::string("one")));
    // A reloaded definition can put an unrelated option in the old control's slot.
    {
        PluginDef panel{};
        panel.name = "TestOptions";
        panel.description = "";
        panel.options = {plugin_bool("a", "", true), plugin_bool("b", "", false),
                         {"level", OptionType::Number, "", 1}, {"colour", OptionType::Select, "", "red"}};
        panel.options[2].markers = {1, 2};
        panel.options[3].choices = {{"Red", "red"}, {"Blue", "blue"}};
        cinder_register_plugin(panel);
        const size_t slot = cinder_plugins().size() - 1;
        const auto old = cinder_plugins().pin(slot);
        const uint64_t rev = old->revision;
        CHECK(rev != 0 && plugin_option_for(old.get(), rev, 0, OptionType::Boolean));
        CHECK(!plugin_option_for(old.get(), rev, 4, OptionType::Boolean));
        CHECK(!plugin_option_for(old.get(), rev, 2, OptionType::String));
        panel = *old;
        std::swap(panel.options[0], panel.options[1]);
        panel.options[2].type = OptionType::String;
        std::swap(panel.options[3].choices[0], panel.options[3].choices[1]);
        cinder_plugin_put(panel);
        const auto fresh = cinder_plugins().pin(slot);
        CHECK(fresh && fresh->revision && fresh->revision != rev);
        CHECK(!plugin_option_for(fresh.get(), rev, 0, OptionType::Boolean));
        CHECK(!plugin_option_for(fresh.get(), rev, 2, OptionType::Number));
        CHECK(!plugin_option_for(fresh.get(), rev, 3, OptionType::Select));
        const auto* toggle = plugin_option_for(fresh.get(), fresh->revision, 0, OptionType::Boolean);
        CHECK(toggle && !strcmp(toggle->key, "b"));
        const auto* choice = plugin_option_for(fresh.get(), fresh->revision, 3, OptionType::Select);
        CHECK(choice && choice->choices[0].value == "blue");
        CHECK(!plugin_option_for(fresh.get(), fresh->revision, 2, OptionType::Number));
        panel.options[0].unavailable = true;
        CHECK(!plugin_option_for(&panel, panel.revision, 0, OptionType::Boolean));
        panel.gone = true;
        CHECK(!plugin_option_for(&panel, panel.revision, 1, OptionType::Boolean));
    }

    // Fixed switches in the two settings windows.
    {
        PluginDef card{};
        CHECK(!card.fixed_enabled().has_value());
        card.enabledByDefault = true;
        CHECK(!card.fixed_enabled().has_value());
        card.required = true;
        CHECK(card.fixed_enabled() == true);
        card.off = "Unavailable";
        CHECK(card.fixed_enabled() == false);
        card.required = false;
        CHECK(card.fixed_enabled() == false);
        card.off = nullptr;
        CHECK(!card.fixed_enabled().has_value());
#if defined(_M_ARM64)
        card.arm64_off = "Unavailable on this platform";
        CHECK(card.fixed_enabled() == false);
        card.required = true;
        CHECK(card.fixed_enabled() == false);
#endif
    }

    // what the plugin's page says of it
    PluginDef def{};
    def.name = "Lacks";
    def.description = "";
    def.options.push_back(plugin_bool("one", "First switch", true));
    cinder_register_plugin(def);
    const size_t at = cinder_plugins().size() - 1;
    std::weak_ptr<const PluginDef> first, second;
    {
        const auto page = cinder_plugins();
        first = page.pin(at);
        CHECK(!page.pin(page.size()));
        cinder_plugin_lacks("Nobody", "x", "x", "x");
        CHECK(cinder_plugins().pin(at) == page.pin(at));
        cinder_plugin_lacks("Lacks", nullptr, "Works in part", "one\ntwo");
        CHECK(!page[at].part && !page.back().note && !first.expired());
        for (const PluginDef& p : page) if (!strcmp(p.name, "Lacks")) CHECK(!p.part && !p.note);
        CHECK(cinder_plugins().pin(at) != page.pin(at));
    }
    CHECK(first.expired());   // the last reader left the original page
    {
        const auto p = cinder_plugins().pin(at);
        second = p;
        CHECK(p && !p->off && !strcmp(p->part, "Works in part") && !strcmp(p->note, "one\ntwo"));
        cinder_plugin_lacks("Lacks", "Does nothing here", nullptr, nullptr);
        CHECK(!second.expired() && !p->off && p->options[0].def == true);
        const auto latest = cinder_plugins().pin(at);
        CHECK(latest && !strcmp(latest->off, "Does nothing here") && !latest->part && !latest->note);
    }
    CHECK(second.expired());   // also when the reader only kept one record
    {
        def.removal = std::make_shared<const std::string>("same folder");
        cinder_plugin_put(def);
        std::weak_ptr<const std::string> asked = def.removal;
        cinder_plugin_lacks(def.name, nullptr, "part", nullptr);
        CHECK(asked.lock() == cinder_plugins().pin(at)->removal);
        {
            const auto open = cinder_plugins().pin(at);
            def.removal = std::make_shared<const std::string>(*open->removal);
            cinder_plugin_put(def);
            CHECK(asked.lock() == open->removal && asked.lock() != cinder_plugins().pin(at)->removal);
        }
        CHECK(asked.expired());
        def.removal.reset();
    }
    {
        // A removed plugin keeps its index. Repeated reloads never keep
        // earlier option vectors alive once their last reader lets go.
        const auto size = cinder_plugins().size();
        for (int i = 0; i < 32; ++i) {
            std::weak_ptr<const PluginDef> old = cinder_plugins().pin(at);
            const uint64_t before = cinder_plugins_generation();
            def.gone = i % 2 == 0;
            cinder_plugin_put(def);
            CHECK(cinder_plugins_generation() != before);   // (the open settings window draws the list again)
            CHECK(old.expired() && cinder_plugins().size() == size && cinder_plugins().pin(at)->gone == def.gone);
        }
    }

    // Linux names its map after the program's hash: there the map's "release" is what a list's build is compared with
    cinder_symbols_load(R"({"version": "linux-0123456789ab", "release": "2.0.20261217224052.105", "symbols": {}})", image);
    put(dir, R"({"format": 1, "entries": [{"platform": ")" HERE R"(", "build": "2.0.20261217224052.105", "plugins": ["ByRelease"]},
                {"platform": ")" HERE R"(", "build": "linux-0123456789ab", "plugins": ["ByName"]}]})");
    cinder_broken_apply(dir);
    CHECK(cinder_plugin_blocked("ByRelease") && !cinder_plugin_blocked("ByName"));
    cinder_symbols_load(R"({"version": "linux-0123456789ab", "symbols": {}})", image);   // not known: nothing matches a number
    put(dir, R"({"format": 1, "entries": [{"platform": ")" HERE R"(", "build": "2.0.20261217224052.105", "plugins": ["NotKnown"]}]})");
    cinder_broken_apply(dir);
    CHECK(!cinder_plugin_blocked("NotKnown") && cinder_broken().plugins.empty());

    printf("%d/%d checks passed\n", g_checks - g_fail, g_checks);
    return g_fail ? 1 : 0;
}
