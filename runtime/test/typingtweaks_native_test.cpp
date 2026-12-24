// plugins/typingTweaks/native.cpp: when SmolStr::new is hooked. On Linux it makes every short text
// Phoenix shows: with the plugin off it stays as it is, and the plugin's page still says it works.
#include <cstdarg>
#include <cstdio>
#include <cstring>
#include <windows.h>
#include "core/plugins.h"
#include "core/smolstr.h"
#include "core/typing_runs.h"

static bool g_on = false, g_found = true;
static int g_filters = 0, g_fail = 0;
static bool (*g_install)() = nullptr;
static NativeHelperFn g_helper = nullptr;

NativePatch::NativePatch(const char* p, bool (*i)(), bool portable, const char* f) : plugin(p), install(i), portable(portable), feature(f) { g_install = i; }
NativeHelper::NativeHelper(const char* p, const char* n, NativeHelperFn f, bool portable) : plugin(p), name(n), fn(f), portable(portable) {
    if (!strcmp(p, "TypingTweaks") && !strcmp(n, "switchedOn") && portable) g_helper = f;
}
bool cinder_smolstr_filter(SmolStrFilter) { g_filters++; return g_found; }
bool cinder_smolstr_can_make() { return g_found; }
bool cinder_plugin_enabled(const char*, bool) { return g_on; }
bool cinder_setting_bool(const char*, const char*, bool def) { return def; }
const char* ui_inject_current_site() { return nullptr; }
bool cinder_js_typing_several(std::string&) { return false; }
bool cinder_js_typing_several_names(const std::string&, std::string&) { return false; }
bool cinder_js_typing_decorate(const std::string&, std::string&) { return false; }
void vp_log(const char*, ...) {}

static void check(const char* what, bool ok) { printf("%s %s\n", ok ? "PASS" : "FAIL", what); g_fail += !ok; }

// One run per case: the hook goes in once.
int main(int, char** argv) {
    const std::string mode = argv[1];
    g_on = mode == "on";
    g_found = mode != "missing";
    if (!g_install || !g_helper) return 2;
    check("works exactly when the function is known", g_install() == g_found);
    check("hooked at the start only when the plugin is on", g_filters == (mode == "on"));
    g_on = true;
    check("switched on: hooked", g_helper({}) == nlohmann::json(g_found) && g_filters == 1);
    g_helper({});
    check("and only once", g_filters == 1);
    return g_fail ? 1 : 0;
}
