// What Phoenix's first frames ask Cinder for, on Linux: the connecting screen's tip (core/loading_quotes.cpp) and an
// embedded icon (core/asset_overrides.cpp). The two files run here as they are; Phoenix's tip function and asset lookup, the
// symbol map and the settings are made up, and a hook is the detour itself.
//   sh test/first_frame_test.sh  (Linux)
#include <windows.h>
#include <cstdarg>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <map>
#include <string>
#include "MinHook.h"
#include "core/asset_overrides.h"
#include "core/hook_batch.h"
#include "core/loading_quotes.h"
#include "core/settings.h"
#include "core/smolstr.h"
#include "core/symbols.h"

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; printf("line %d: %s failed\n", __LINE__, #c); } } while (0)

// ---- Phoenix. The tip: {tag, text of 24 bytes}, and before anything else `cmp rsi, 0x39`.
struct Tip { uint64_t tag; char text[24]; };
static int g_tips = 0;
extern "C" void* phoenix_tip_body(Tip* out, uint64_t idx) {
    g_tips++;
    out->tag = 1;
    snprintf(out->text, sizeof out->text, "discord %d", (int)idx);
    return out;
}
extern "C" void* phoenix_tip(Tip* out, uint64_t idx);
extern "C" void* phoenix_tip_other(Tip* out, uint64_t idx);
__asm__(".text\n.globl phoenix_tip\nphoenix_tip:\n cmpq $0x39, %rsi\n jmp phoenix_tip_body\n"
        ".globl phoenix_tip_other\nphoenix_tip_other:\n cmpq $0x39, %rdx\n jmp phoenix_tip_body\n .zero 64\n");

// The bundles: a Vec of its own for each path they hold, else -2.
struct Vec { uint64_t cap; char* ptr; uint64_t len; };
static std::map<std::string, std::string> g_bundle = {{"icons/Star.svg", "<star>"}, {"icons/Fire.svg", "<fire>"}};
static uint64_t* phoenix_asset(uint64_t* out, void*, const char* path, size_t len) {
    auto f = g_bundle.find(std::string(path, len));
    if (f == g_bundle.end()) { out[0] = 0xfffffffffffffffeull; return out; }
    auto* v = (Vec*)out;
    v->cap = v->len = f->second.size();
    memcpy(v->ptr = (char*)malloc(v->cap), f->second.data(), v->len);
    return out;
}

// ---- what the two files use of the runtime
static uint8_t* g_tip_at = (uint8_t*)&phoenix_tip;
static std::map<std::string, void*> g_detours;
static nlohmann::json g_saved = nlohmann::json::object();
static void (*g_when_out[4])() = {};
static int g_outs = 0;
void vp_log(const char*, ...) {}
static void* rust_alloc(size_t n, size_t) { return malloc(n); }
uint8_t* cinder_symbol_opt(const char* name) {
    if (!strcmp(name, "loading_tip_text")) return g_tip_at;
    if (!strcmp(name, "asset_embedded_get")) return (uint8_t*)&phoenix_asset;
    return !strcmp(name, "rust_alloc") ? (uint8_t*)&rust_alloc : nullptr;
}
bool cinder_hook(const char* name, void* detour, void** orig) {
    *orig = cinder_symbol_opt(name);
    g_detours[name] = detour;
    return true;
}
void cinder_hooks_when_out(void*, void (*fn)()) { g_when_out[g_outs++] = fn; }
bool cinder_smolstr_can_make() { return true; }
bool cinder_smolstr_make(void* out, const char* p, size_t n) { memset(out, 0, 24); memcpy(out, p, n < 23 ? n : 23); return true; }
bool cinder_plugin_enabled(const char* name, bool) { return !strcmp(name, "On"); }
nlohmann::json cinder_setting(const char*, const char*) { return g_saved; }
bool cinder_setting_set(const char*, const char*, const nlohmann::json& v) { g_saved = v; return true; }

static AssetOverride native_on("On", "icons/Native.svg", "icons/Fire.svg"), native_off("Off", "icons/Star.svg", "icons/Fire.svg");

static std::string asset(const char* path) {
    auto get = (uint64_t* (*)(uint64_t*, void*, const char*, size_t))g_detours["asset_embedded_get"];
    uint64_t out[3] = {};
    if (get(out, nullptr, path, strlen(path)) != out) return "?";
    if (out[0] == 0xfffffffffffffffeull) return "none";
    const Vec v = *(Vec*)out;
    std::string s(v.ptr, v.len);
    free(v.ptr);   // as Phoenix does with its own
    return v.cap == v.len ? s : "?";
}

int main() {
    // The index in the wrong register: another function, off.
    g_tip_at = (uint8_t*)&phoenix_tip_other;
    loading_quotes_install();
    CHECK(!loading_quotes_active() && g_detours.empty());

    // The quotes of the last time are there before any plugin runs, those of plugins that are off aren't.
    g_tip_at = (uint8_t*)&phoenix_tip;
    g_saved = {{"On", {{"quotes", {"mine"}}, {"discord", false}}}, {"Off", {{"quotes", {"theirs"}}}}};
    loading_quotes_install();
    CHECK(loading_quotes_active());
    auto tip = (void* (*)(Tip*, uint64_t))g_detours["loading_tip_text"];
    Tip t{};
    for (uint64_t i = 0; i < 58; i++) {
        memset(&t, 0xff, sizeof t);
        CHECK(tip(&t, i) == &t && t.tag == 0 && !strcmp(t.text, "mine"));
    }
    CHECK(g_tips == 0);
    // Discord's own stay in the draw, and one index keeps its text.
    CHECK(loading_quotes_set(R"({"On": {"quotes": ["a", "b"], "discord": true}})"));
    int own = 0;
    for (uint64_t i = 0; i < 58; i++) {
        Tip a{}, b{};
        tip(&a, i), tip(&b, i);
        CHECK(a.tag == b.tag && !strcmp(a.text, b.text));
        own += a.tag == 0;
    }
    CHECK(own < 58 && g_tips == 2 * (58 - own));
    // None left: Discord's.
    CHECK(loading_quotes_set("{}"));
    CHECK(tip(&t, 7) && t.tag == 1 && !strcmp(t.text, "discord 7"));

    asset_overrides_install();
    CHECK(asset_overrides_active());
    CHECK(asset("icons/Star.svg") == "<star>");       // its plugin is off
    CHECK(asset("icons/Native.svg") == "<fire>");
    CHECK(asset("icons/None.svg") == "none");
    CHECK(asset_overrides_set(R"({"icons/Star.svg": {"data": "<mine>"}, "icons/Native.svg": {"path": "icons/Star.svg"}, "icons/Fire.svg": {"path": "icons/Gone.svg"}})"));
    CHECK(asset("icons/Star.svg") == "<mine>");
    CHECK(asset("icons/Native.svg") == "<star>");     // a replacement is Discord's own file, not what replaces that
    CHECK(asset("icons/Fire.svg") == "<fire>");       // the replacement isn't in the bundle: as it was
    CHECK(asset_overrides_set("{}") && asset("icons/Star.svg") == "<star>");

    // Queued, and then not written: both say that they are off.
    CHECK(g_outs == 2);
    for (int i = 0; i < g_outs; i++) g_when_out[i]();
    CHECK(!loading_quotes_active() && !asset_overrides_active());

    printf("first frame: %d of %d checks passed\n", g_checks - g_fail, g_checks);
    return g_fail != 0;
}
