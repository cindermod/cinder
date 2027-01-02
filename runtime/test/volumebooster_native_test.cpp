// VolumeBooster's native side (plugins/volumeBooster/native.cpp) without Phoenix: the curve over 200%,
// and the volumes set with the menu's sliders, which index.ts keeps (the "sets" helper).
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
// Looks without emptying the list, as the helper does.
static nlohmann::json now() { auto keep = g_sets; auto d = helper()(nlohmann::json::array()); g_sets = keep; return d; }

// The menu item's handler around its call, from 17 bytes before it returns: 2.0.102170 and Canary 2.0.102348.
static uint8_t g_stable[] = {
    0x89, 0xf0, 0xe8, 0x15, 0x0b, 0x0b, 0x07, 0x90, 0x66, 0x0f, 0x6f, 0xc6, 0xe8, 0x30, 0xb7, 0xce, 0x05, 0x90, 0x66, 0x0f,
    0x6f, 0xf0, 0x48, 0x8b, 0x4f, 0x20, 0x48, 0x8b, 0x57, 0x28, 0x80, 0x7f, 0x40, 0x01, 0x75, 0x29, 0x4c, 0x8b, 0x47, 0x38,
    0x8a};
static uint8_t g_canary[] = {
    0x4c, 0x8b, 0x7f, 0x30, 0x44, 0x8a, 0x67, 0x40, 0x66, 0x0f, 0x6f, 0xc6, 0xe8, 0xda, 0x6e, 0xca, 0x08, 0x90, 0x8a, 0x47,
    0x41, 0x48, 0x89, 0x74, 0x24, 0x38, 0x88, 0x44, 0x24, 0x30, 0x66, 0x0f, 0x7e, 0x44, 0x24, 0x20, 0xc6, 0x44, 0x24, 0x28,
    0x00};
// The curve of 2.0.102170 and the start of its way back (+0x71).
static uint8_t g_code[0x180] = {
    0x48, 0x83, 0xec, 0x28, 0x0f, 0x28, 0xc8, 0x0f, 0x57, 0xc0, 0x0f, 0x2e, 0xc1, 0x73, 0x5d, 0x0f, 0x57, 0xc0, 0xf3, 0x0f,
    0x5a, 0xc1, 0xf2, 0x0f, 0x5e, 0x05, 0x2e, 0x0e, 0xfa, 0x09, 0xf2, 0x0f, 0x10, 0x0d, 0xb6, 0x93, 0xe3, 0x09, 0x66, 0x0f,
    0x2e, 0xc8, 0x76, 0x0f, 0xf2, 0x0f, 0x10, 0x0d, 0x18, 0x1d, 0x1d, 0x0d, 0xe8, 0x83, 0x98, 0x93, 0x09, 0xeb, 0x1d, 0xe8,
    0x9c, 0x84, 0x93, 0x09, 0xf2, 0x0f, 0x59, 0x05, 0xe4, 0x4e, 0x17, 0x0a, 0xf2, 0x0f, 0x5e, 0x05, 0xec, 0x1c, 0x1d, 0x0d,
    0xf2, 0x0f, 0x58, 0x05, 0x84, 0x93, 0xe3, 0x09, 0xf2, 0x0f, 0x59, 0x05, 0xec, 0x0d, 0xfa, 0x09, 0xf2, 0x0f, 0x5d, 0x05,
    0xc4, 0xb4, 0xf1, 0x09, 0xf2, 0x0f, 0x5a, 0xc0, 0x48, 0x83, 0xc4, 0x28, 0xc3, 0x48, 0x83, 0xec, 0x28, 0x0f, 0x28, 0xc8,
    0x0f, 0x57, 0xc0, 0x0f, 0x2e, 0xc1, 0x73, 0x5d, 0xf3, 0x0f, 0x5a, 0xd1, 0xf2, 0x0f, 0x5e, 0x15};

int main() {
    g_curve = phoenix_curve;
    check("600% has its own place on the slider", curve_hook(600) > 355 && curve_hook(600) < 365);
    check("below the cap it is Phoenix's curve", curve_hook(150) == phoenix_curve(150));

    check("the way back is found behind the curve", way_back(g_code) == g_code + 0x71);
    g_code[0x71 + 3] = 0x38;
    check("other code there: not found", !way_back(g_code));

    const Handler* stable = handler_at(g_stable + 17);
    const Handler* canary = handler_at(g_canary + 17);
    check("both handlers are known", stable && stable->id == 0x38 && canary && canary->id == 0x30);
    bool every = true;
    for (int i = 0; i < 17 + 24; i++) for (uint8_t* code : {g_stable, g_canary}) {
        const Handler* h = handler_at(code + 17);
        const bool any = i >= 13 && i < 17 ? true : i < 12 ? h->before[i] < 0 : i > 16 && h->after[i - 17] < 0;
        code[i] ^= 0x5a;
        every &= any == !!handler_at(code + 17);
        code[i] ^= 0x5a;
    }
    check("one other byte of them: not known", every);

    struct alignas(8) { uint8_t b[0x48]; } item{};
    auto person = [&](uint64_t id, uint8_t stream) { memset(item.b, 0xee, sizeof item.b); memcpy(item.b + 0x38, &id, 8); item.b[0x40] = stream; };
    const uint64_t ann = 111111111111111111, bob = 222222222222222222;
    check("nothing set yet", now().empty());
    person(ann, 0);
    volume_set(*stable, item.b, (float)position_of(600), 600);
    std::this_thread::sleep_for(std::chrono::milliseconds(20));
    person(bob, 0);
    volume_set(*stable, item.b, (float)position_of(50), 50);
    nlohmann::json d = now();
    check("newest first: the person, the volume, how long ago", d.size() == 2 && d[0][0] == "222222222222222222" && d[0][1] == false && d[0][2] == 50.0
          && d[1][0] == "111111111111111111" && d[1][2] == 600.0 && d[1][3].get<double>() >= 20 && d[0][3].get<double>() < d[1][3].get<double>());
    person(ann, 1);
    volume_set(*stable, item.b, (float)position_of(300), 300);
    check("a person's stream is another than their voice", now().size() == 3 && now()[0][1] == true && now()[2][2] == 600.0);
    person(ann, 0);
    volume_set(*stable, item.b, (float)position_of(250), 250);
    check("set again: only the last", now().size() == 3 && now()[0][1] == false && now()[0][2] == 250.0);
    volume_set(*stable, item.b, 100, 300);
    check("not the curve's way back: nothing", now()[0][2] == 250.0);
    person(7, 0);
    volume_set(*stable, item.b, (float)position_of(300), 300);
    person(bob, 2);
    volume_set(*stable, item.b, (float)position_of(300), 300);
    check("no person's id, or neither voice nor stream: nothing", now().size() == 3 && now()[0][2] == 250.0);
    for (uint64_t i = 0; i < 50; i++) { person(ann + 1 + i, 0); volume_set(*stable, item.b, (float)position_of(300), 300); }
    check("only the last few", now().size() == kSets);
    helper()(nlohmann::json::array());
    check("each is answered once", now().empty());
    g_on = false, g_gen++;
    check("plugin off: Phoenix's curve", curve_hook(600) == 200);
    printf("volumebooster_native: %s\n", g_bad ? "FAILED" : "all pass");
    return g_bad != 0;
}
