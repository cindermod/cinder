// What Cinder's parts came to, through the real runtime: core/features.h to js/cinder.js hostReady and back to the plugin
// list, the plugin switches, health.json and hostInfo. Nothing is hooked: this test says what each part came to.
// Run: sh test/js_lacks_test.sh (Linux, after the runtime build)
#include <algorithm>
#include <chrono>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <map>
#include <string>
#include <unistd.h>
#include "core/features.h"
#include "core/health.h"
#include "core/js.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "json.hpp"

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; std::printf("line %d: %s\n", __LINE__, #c); } } while (0)

static PluginList::Record plugin(const char* name) {
    const auto all = cinder_plugins();
    for (size_t i = 0; i < all.size(); i++) if (!strcmp(all[i].name, name)) return all.pin(i);
    return nullptr;
}

// The list of missing parts is Cinder's own. A file of the user's put its own function in the place of Cinder's: it isn't
// asked. One that changes what that function uses can still change the answer (`change`), so that is taken with care.
static int changed(const std::filesystem::path& dir, const std::string& change, const std::string& want) {
    std::filesystem::create_directory(dir / "userplugins");
    std::ofstream(dir / "userplugins" / "Mine.js") << "import definePlugin from \"@utils/types\";\n" << change
        << ";\nexport default definePlugin({ name: \"Mine\", description: \"d\", authors: [] });\n";
    cinder_settings_init(dir / "settings.json");
    CHECK(cinder_js_init(dir / "userplugins"));
    cinder_feature_try("toast", [] { return true; });
    cinder_feature_try("keys", [] { cinder_feature_none(); return false; });
    cinder_js_start();   // (an exception ended the whole program here)
    const nlohmann::json h = nlohmann::json::parse(cinder_health_json());
    CHECK(plugin("Mine"));
    if (want == "own") {
        CHECK(!plugin("Translate")->off && !plugin("Mine")->off && plugin("QuickReply")->off);
        CHECK(std::any_of(h["plugins"].begin(), h["plugins"].end(), [](const auto& p) { return p["name"] == "QuickReply"; }));
    } else if (want == "none") CHECK(!h.contains("plugins"));   // no list: not known, and not "nothing is missing"
    else CHECK(h["plugins"] == nlohmann::json::parse(R"([{"name": "Translate", "on": false, "off": "x"}])") && plugin("Translate")->off);
    CHECK(!cinder_plugin_blocked("NoTrack") && !cinder_plugin_blocked("Settings"));   // whatever it says: Cinder needs them
    std::printf("%d/%d checks passed (%s)\n", g_checks - g_fail, g_checks, want.c_str());
    std::fflush(stdout);
    _exit(g_fail ? 1 : 0);
}

int main(int argc, char** argv) {
    if (argc < 2) return 2;
    const std::filesystem::path dir = argv[1];   // new and empty: test/js_lacks_test.sh makes it
    if (argc > 3) return changed(dir, argv[2], argv[3]);
    std::ofstream(dir / "settings.json") << R"({"plugins": {"PinDMs": {"enabled": true}, "QuickReply": {"enabled": true}, "Translate": {"enabled": true}}})";
    cinder_settings_init(dir / "settings.json");
    CHECK(cinder_js_init(dir / "userplugins"));
    CHECK(plugin("PinDMs") && !plugin("PinDMs")->off && cinder_plugin_enabled("PinDMs", false));   // nothing is known yet

    // Linux as it is without the hooks that aren't ported
    for (const char* f : {"toast", "http.request", "http.response", "http.block", "http.url", "message.send", "gateway.inject", "gateway.send",
                          "menu.message", "menu.user", "menu.channel", "menu.guild", "modal", "message.click"})
        cinder_feature_try(f, [] { return true; });
    for (const char* f : {"keys", "links.hook", "commands", "message.cancel", "image.paint", "text.messageHeader"})
        cinder_feature_try(f, [] { cinder_feature_none(); return false; });
    cinder_feature_try({"hook.PinDMs", "hook.dmOrder"}, [] { cinder_features::missed("dm_sort_key", true); return false; });
    const auto t0 = std::chrono::steady_clock::now();
    cinder_js_start();
    const double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();

    const auto pins = plugin("PinDMs"), reply = plugin("QuickReply"), info = plugin("ServerInfo"), translate = plugin("Translate"),
               urls = plugin("CopyUserURLs");
    CHECK(pins && reply && info && translate && urls);
    if (g_fail) return 1;
    CHECK(pins->off && !strcmp(pins->off, "Does nothing on this version of Discord: Cinder can't find what it changes there. It starts by itself once this works"));
    CHECK(reply->off && !strcmp(reply->off, "Does nothing on Linux yet. Missing: keyboard shortcuts. It starts by itself once this works") && !reply->part && !reply->note);
    CHECK(!info->off && info->part && info->note && strstr(info->note, "Not available on Linux yet: pictures in what Cinder shows"));
    CHECK(!translate->off && translate->part && translate->note && strstr(translate->note, "Not available on Linux yet: buttons in the bar over a message"));
    CHECK(!urls->off && !urls->part && !urls->note);   // nothing is missing
    // off whatever the switch says, and the switch stays as the user left it
    CHECK(cinder_plugin_blocked("PinDMs") && !cinder_plugin_enabled("PinDMs", false) && cinder_setting_bool("PinDMs", "enabled", false));
    CHECK(!cinder_plugin_blocked("ServerInfo") && !cinder_plugin_blocked("Translate") && cinder_plugin_enabled("Translate", false));

    const nlohmann::json h = nlohmann::json::parse(cinder_health_json());
    std::map<std::string, nlohmann::json> said;
    for (const auto& p : h["plugins"]) said[p["name"]] = p;
    CHECK(said["QuickReply"]["on"] == true && said["QuickReply"]["off"] == reply->off && !said["QuickReply"].contains("lacks"));
    CHECK(said["ServerInfo"]["on"] == false && said["ServerInfo"]["lacks"] == info->note && !said.count("CopyUserURLs"));
    CHECK(said["Translate"]["on"] == true && said["Translate"]["lacks"] == translate->note && !said["Translate"].contains("off"));
    CHECK(h["features"]["hook.PinDMs"]["why"] == "not found: dm_sort_key" && h["features"]["keys"]["state"] == "no");

    std::printf("%d/%d checks passed (the plugins started in %.1f ms)\n", g_checks - g_fail, g_checks, ms);
    std::fflush(stdout);
    _exit(g_fail ? 1 : 0);   // Cinder's own threads run on
}
