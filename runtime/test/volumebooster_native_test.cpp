// VolumeBooster's native side (plugins/volumeBooster/native.cpp) without Phoenix: the curve over 200%,
// and the volumes its sliders were drawn with last, which index.ts keeps (the "drawn" helper).
//   sh test/volumebooster_native_test.sh   (from runtime/; Linux)
#include <cstdio>
#include <thread>
#include "plugins/volumeBooster/native.cpp"
#include "test/hook_at_once.h"   // (no batch in a test: hooks go in at once)

static int g_bad = 0;
static void check(const char* name, bool ok) { if (!ok) { g_bad++; printf("FAIL %s\n", name); } }
static unsigned g_gen = 1;
static bool g_on = true;
void vp_log(const char*, ...) {}
uint8_t* cinder_exe_base() { return nullptr; }
uint8_t* cinder_symbol_opt(const char*) { return nullptr; }
bool cinder_plugin_enabled(const char*, bool) { return g_on; }
unsigned cinder_settings_generation() { return g_gen; }
nlohmann::json cinder_setting(const char*, const char*) { return 5.0; }
MH_STATUS WINAPI MH_CreateHook(LPVOID, LPVOID, LPVOID*) { return MH_OK; }
MH_STATUS WINAPI MH_EnableHook(LPVOID) { return MH_OK; }
const char* WINAPI MH_StatusToString(MH_STATUS) { return ""; }
NativePatch::NativePatch(const char*, NativeInstallFn, bool, const char*) {}
static NativeHelperFn& helper() { static NativeHelperFn f; return f; }   // (native.cpp registers it before this file's own statics)
NativeHelper::NativeHelper(const char* p, const char* n, NativeHelperFn f, bool po) : plugin(p), name(n), fn(f), portable(po) { helper() = f; }

// Phoenix's curve: above 100% by loudness, stopped at 200.
static float __fastcall phoenix_curve(float v) { return v <= 100 ? 100 * powf(v / 100, 1 / 2.8f) : fminf((1 + 20 * log10f(v / 100) / 6) * 100, 200); }
static bool near(double a, double b) { return fabs(a - b) < 0.01; }
static nlohmann::json now() { return helper()(nlohmann::json::array()); }

int main() {
    g_curve = phoenix_curve;
    check("nothing drawn yet", now().empty());
    const float p = curve_hook(600);
    check("600% has its own place on the slider", p > 355 && p < 365);
    remember(p);
    check("drawn: the volume itself, not its place", now().size() == 1 && now()[0][0] == 600.0);
    std::this_thread::sleep_for(std::chrono::milliseconds(20));
    remember(curve_hook(150));
    nlohmann::json d = now();
    check("newest first, with how long ago", d.size() == 2 && d[0][0] == 150.0 && d[1][0] == 600.0 && d[1][1].get<double>() >= 20 && d[0][1].get<double>() < d[1][1].get<double>());
    remember(curve_hook(600));
    check("each volume once", now().size() == 2 && now()[0][0] == 600.0);
    curve_hook(100);
    remember(p);
    check("a place the curve wasn't just asked about: worked back", near(now()[0][0].get<double>(), 600));
    for (int v = 201; v < 260; v++) remember(curve_hook((float)v));
    check("only the last few", now().size() == kDrawn && now()[0][0] == 259.0);
    g_on = false, g_gen++;
    check("plugin off: Phoenix's curve", curve_hook(600) == 200);
    printf("volumebooster_native: %s\n", g_bad ? "FAILED" : "all pass");
    return g_bad != 0;
}
