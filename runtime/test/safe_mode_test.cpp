// platform/linux/safe_mode.cpp: what CINDER_SAFE_MODE turns off, and that it is for one start. Run: sh test/safe_mode_test.sh
#include <cstdarg>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <string>
#include <MinHook.h>
#include "core/broken.h"
#include "core/plugins.h"
#include "core/safe_mode.h"
#include "core/settings.h"

void vp_log(const char*, ...) {}
void cinder_health(const char*, const char*, bool, const std::string&) {}
// core/symbols.cpp puts hooks in with these; nothing here has one.
MH_STATUS WINAPI MH_CreateHook(LPVOID, LPVOID, LPVOID*) { return MH_OK; }
MH_STATUS WINAPI MH_EnableHook(LPVOID) { return MH_OK; }
MH_STATUS WINAPI MH_DisableHook(LPVOID) { return MH_OK; }
MH_STATUS WINAPI MH_QueueEnableHook(LPVOID) { return MH_OK; }
MH_STATUS WINAPI MH_QueueDisableHook(LPVOID) { return MH_OK; }
MH_STATUS WINAPI MH_ApplyQueued(VOID) { return MH_OK; }
const char* WINAPI MH_StatusToString(MH_STATUS) { return "MH_OK"; }

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; printf("line %d: %s\n", __LINE__, #c); } } while (0)

static int g_plugin_hooks = 0, g_needed_hooks = 0;
static NativePatch g_plugin_patch{"PinDMs", [] { g_plugin_hooks++; }, true};
static NativePatch g_needed_patch{"NoTrack", [] { g_needed_hooks++; }, true};

int main(int argc, char** argv) {
    if (argc < 3) { printf("usage: safe_mode_test <new folder> <value, or -unset>\n"); return 2; }
    const std::string value = argv[2];
    const std::filesystem::path file = std::filesystem::path(argv[1]) / "settings.json";
    const std::string saved = R"({"plugins": {"PinDMs": {"enabled": true}, "Cinder": {"enabledThemes": ["a.css"]}}})";
    std::ofstream(file, std::ios::binary) << saved;
    if (value == "-unset") unsetenv("CINDER_SAFE_MODE");
    else setenv("CINDER_SAFE_MODE", value.c_str(), 1);

    cinder_safe_mode_begin();   // (as the runtime does: before the settings are read and before any plugin is known)
    const bool safe = value == "asked" || value == "crashed" || value == "1";
    CHECK(cinder_safe_start() == safe);
    CHECK(cinder_safe_mode() == (value == "crashed" ? SafeMode::Crashed : safe ? SafeMode::Asked : SafeMode::Off));
    CHECK(!getenv("CINDER_SAFE_MODE"));   // a relaunch from inside Discord is an ordinary start

    cinder_settings_init(file);
    CHECK(cinder_plugin_enabled("PinDMs", false) == !safe);
    CHECK(cinder_plugin_enabled("OnByDefault", true) == !safe);
    CHECK(cinder_plugin_blocked("NeverHeardOf") == safe);
    for (const char* n : {"Settings", "Updater", "NoTrack"}) CHECK(!cinder_plugin_blocked(n) && cinder_plugin_enabled(n, true));
    CHECK(cinder_setting_bool("PinDMs", "enabled", false));   // what is saved, for the switch on the page
    cinder_install_native_patches(true);
    CHECK(g_plugin_hooks == !safe && g_needed_hooks == 1);

    CHECK(cinder_setting_set_bool("PinDMs", "enabled", false) && cinder_settings_flush());   // the way out
    CHECK(!cinder_setting_bool("PinDMs", "enabled", true) && cinder_plugin_blocked("PinDMs") == safe);
    CHECK(cinder_setting("Cinder", "enabledThemes").size() == 1);
    printf("%d/%d passed (%s)\n", g_checks - g_fail, g_checks, value.c_str());
    return g_fail != 0;
}
