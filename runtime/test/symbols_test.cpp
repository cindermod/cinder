// core/symbols.cpp without Phoenix: the map parser, lookups, the head check and fields.
//   sh test/symbols_test.sh [map.json ...]   (from runtime/; Linux or macOS)
// Each map given (e.g. an installed vp-symbols.json) is also read with the parser symbols.cpp used
// before (substring search, kept below as old_*), and every symbol and field must read the same.
#include "core/symbols.h"
#include "core/features.h"
#include "core/health.h"
#include "core/hook_batch.h"
#include "core/platform.h"
#include "core/safe_mode.h"
#include <MinHook.h>
#include <cstdarg>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <sstream>
#include <string>
#include "json.hpp"
#include "core/log.h"

// What symbols.cpp links against, stubbed.
void vp_log(const char* fmt, ...) { (void)fmt; }
static uint8_t* g_image_end = nullptr;   // nullptr: end unknown, not checked
uint8_t* cinder_exe_hi() { return g_image_end; }
// Linux: the image's readable segments, here [0, 0x40) and [0x80, end) of g_image with an unmapped
// gap between them, as a real image has (platform/linux/win32.cpp). End unknown: all readable.
static uint8_t g_image[0x100];
bool cinder_exe_readable(const void* p, size_t n) {
    if (!g_image_end) return true;
    const uint8_t *a = (const uint8_t*)p, *b = a + n;
    return (a >= g_image && b <= g_image + 0x40) || (a >= g_image + 0x80 && b <= g_image_end);
}
// health.cpp's writer: no data folder, so nothing is written.
plat::fs::path plat::data_dir() { return {}; }
bool plat::write_file_atomic(const plat::fs::path&, const std::string&, int64_t*) { return false; }
static void* g_no_hook = nullptr;   // a function whose hook can't be written
#ifdef __APPLE__   // platform/mac/include/MinHook.h: plain void*, no calling convention
MH_STATUS MH_CreateHook(void*, void*, void**) { return MH_OK; }
MH_STATUS MH_EnableHook(void* t) { return t == g_no_hook ? MH_ERROR_MEMORY_PROTECT : MH_OK; }
MH_STATUS MH_DisableHook(void*) { return MH_OK; }
MH_STATUS MH_QueueEnableHook(void*) { return MH_OK; }
MH_STATUS MH_QueueDisableHook(void*) { return MH_OK; }
MH_STATUS MH_ApplyQueued(void) { return MH_OK; }
const char* MH_StatusToString(MH_STATUS) { return "MH_OK"; }
#else
MH_STATUS WINAPI MH_CreateHook(LPVOID, LPVOID, LPVOID*) { return MH_OK; }
MH_STATUS WINAPI MH_EnableHook(LPVOID t) { return t == g_no_hook ? MH_ERROR_MEMORY_PROTECT : MH_OK; }
MH_STATUS WINAPI MH_DisableHook(LPVOID) { return MH_OK; }
MH_STATUS WINAPI MH_QueueEnableHook(LPVOID) { return MH_OK; }
MH_STATUS WINAPI MH_QueueDisableHook(LPVOID) { return MH_OK; }
MH_STATUS WINAPI MH_ApplyQueued(VOID) { return MH_OK; }
const char* WINAPI MH_StatusToString(MH_STATUS) { return "MH_OK"; }
#endif

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; fprintf(stderr, "%s:%d: CHECK(%s) failed\n", __FILE__, __LINE__, #c); } } while (0)

// The parser symbols.cpp used until the map was parsed with nlohmann (for the differential check).
static bool old_find_symbol(const std::string& json, const char* name, uintptr_t& rva, std::string& head) {
    std::string key = std::string("\"") + name + "\"";
    size_t at = json.find(key);
    if (at == std::string::npos) return false;
    size_t r = json.find("\"rva\"", at), h = json.find("\"head\"", at);
    if (r == std::string::npos || h == std::string::npos) return false;
    rva = strtoull(json.c_str() + json.find(':', r) + 1, nullptr, 10);
    size_t q1 = json.find('"', json.find(':', h) + 1), q2 = json.find('"', q1 + 1);
    head = json.substr(q1 + 1, q2 - q1 - 1);
    return rva != 0 && !head.empty();
}
static bool old_field(const std::string& json, const char* name, int64_t& out) {
    size_t at = json.find("\"fields\"");
    if (at == std::string::npos) return false;
    std::string key = std::string("\"") + name + "\":";
    size_t k = json.find(key, at);
    if (k == std::string::npos) return false;
    const char* p = json.c_str() + k + key.size();
    while (*p == ' ') p++;
    char* end = nullptr;
    long long v = strtoll(p, &end, 10);
    if (end == p) return false;
    out = v;
    return true;
}

// A fake image (g_image, above): lookups only add the rva to it; the head check reads the bytes there.

static void differential(const char* path) {
    std::ifstream f(path);
    if (!f) { fprintf(stderr, "%s: cannot read\n", path); g_fail++; return; }
    std::stringstream ss;
    ss << f.rdbuf();
    std::string text = ss.str();
    nlohmann::json j = nlohmann::json::parse(text);
    cinder_symbols_load(text, g_image);
    size_t n = 0;
    for (auto& [name, e] : j["symbols"].items()) {
        uintptr_t rva = 0;
        std::string head;
        CHECK(old_find_symbol(text, name.c_str(), rva, head));
        CHECK(cinder_symbol_head(name.c_str()) == head);
        CHECK(cinder_symbol_unchecked(name.c_str()) == g_image + rva);
        n++;
    }
    size_t nf = 0;
    for (auto& [name, v] : j["fields"].items()) {
        int64_t old = 0;
        CHECK(old_field(text, name.c_str(), old));
        CHECK(cinder_field(name.c_str(), kNoField) == old);
        nf++;
    }
    CHECK(std::string(cinder_build()) == j.value("version", std::string()));
    printf("%s: %zu symbols and %zu fields read the same as before\n", path, n, nf);
}

// macOS loads the map from main_mac.cpp's constructor, before symbols.cpp's own initialisers run
// (dyld runs them in link order). This file is linked first, so this constructor runs at the same
// point: the tables must already exist and must not be reset afterwards.
static uint8_t g_early_image[0x10];
__attribute__((constructor)) static void load_from_constructor() {
    g_early_image[4] = 0xc3;
    cinder_symbols_load(R"({"version": "early", "symbols": {"early": {"rva": 4, "head": "c3"}},
        "fields": {"early_field": 7}})", g_early_image);
}

int main(int argc, char** argv) {
    // Loaded from a constructor that ran before symbols.cpp's initialisers: still there.
    CHECK(std::string(cinder_build()) == "early");
    CHECK(cinder_symbol("early") == g_early_image + 4);
    CHECK(cinder_field("early_field", -1) == 7);

    // Lookups, the head check, and symbols vs fields as separate names.
    memcpy(g_image + 0x10, "\x55\x48\x89\xe5", 4);
    cinder_symbols_load(R"({"version": "phoenix-2.0.999",
        "fields": {"ui_div": 136, "neg": -8},
        "symbols": {"ui_div": {"rva": 16, "head": "554889e5"},
                    "moved": {"rva": 16, "head": "90909090"},
                    "no_head": {"rva": 32},
                    "zero": {"rva": 0, "head": "55"},
                    "odd": {"rva": 16, "head": "554"}}})", g_image);
    CHECK(std::string(cinder_build()) == "phoenix-2.0.999" && !*cinder_release());
    CHECK(cinder_symbol("ui_div") == g_image + 0x10);
    CHECK(cinder_symbol_opt("ui_div") == g_image + 0x10);
    CHECK(cinder_symbol("moved") == nullptr);               // bytes differ on this build
    CHECK(cinder_symbol_unchecked("moved") == g_image + 0x10);
    CHECK(cinder_symbol_head("moved") == "90909090");
    CHECK(cinder_symbol_opt("no_head") == nullptr);
    CHECK(cinder_symbol_opt("zero") == nullptr);
    CHECK(cinder_symbol_opt("odd") == nullptr);
    CHECK(cinder_symbol_opt("absent") == nullptr);
    CHECK(cinder_field("ui_div", 1) == 136);
    CHECK(cinder_field("neg", 1) == -8);
    CHECK(cinder_field("absent", 1) == kNoField);           // not the baseline build
    // Health: failed lookups are recorded with their reason, hooks with their result.
    CHECK(cinder_hook("ui_div", nullptr, nullptr));
    CHECK(!cinder_hook("gone", nullptr, nullptr));
    {
        nlohmann::json h = nlohmann::json::parse(cinder_health_json());
        auto find = [&](const char* kind, const char* name) {
            for (const auto& e : h["entries"]) if (e["kind"] == kind && e["name"] == name) return e;
            return nlohmann::json();
        };
        CHECK(h["build"] == "phoenix-2.0.999");
        CHECK(find("symbol", "moved")["ok"] == false);
        CHECK(find("symbol", "moved")["why"] == "its first bytes do not match this build");
        CHECK(find("symbol", "absent").is_null());              // cinder_symbol_opt: optional, not recorded
        CHECK(find("field", "absent")["ok"] == false);
        CHECK(find("hook", "ui_div")["ok"] == true && !find("hook", "ui_div").contains("why"));
        CHECK(find("hook", "gone")["ok"] == false);
        CHECK(h["off"].get<int>() >= 4);
    }
    CHECK(!cinder_is_baseline());
    // Which part lost what (core/features.h). A map without "not_found" (Windows, macOS): everything counts as looked for.
    {
        auto want = [](const char* id) {
            const auto s = cinder_features::states()[id];
            return s.state + ": " + s.why;
        };
        CHECK(cinder_feature_try("text.dmRow", [] { return cinder_hook("ui_div", nullptr, nullptr); }) && want("text.dmRow") == "yes: ");
        CHECK(cinder_feature_try("hook.PinDMs", [] { cinder_enable_hook(cinder_symbol_opt("ui_div")); }) && want("hook.PinDMs") == "yes: ");
        // a hook that is only queued counts until the batch couldn't write it
        cinder_hooks_begin("test");
        cinder_feature_try("text.memberRow", [] { return cinder_enable_hook(g_image + 0x20, "row") == MH_OK; });
        g_no_hook = g_image + 0x20;
        CHECK(want("text.memberRow") == "yes: " && cinder_hooks_apply() == 0);
        CHECK(want("text.memberRow") == "missing: its hook could not be put in" && cinder_hook_not_in(g_no_hook));
        g_no_hook = nullptr;
        cinder_feature_try("toast", [] { return cinder_symbol_opt("absent") && cinder_symbol("moved"); });
        CHECK(want("toast") == "missing: not found: absent");
        cinder_feature_try("toast", [] { return cinder_symbol_opt("moved") != nullptr; });   // there, but another function
        CHECK(want("toast") == "missing: not found: moved");
        CHECK(!nlohmann::json::parse(cinder_health_json()).contains("release"));
        const std::string text = R"({"release": "2.0.20261217224052.105", "symbols": {"moved": {"rva": 16, "head": "90909090"}}, "not_found": ["sought", 5]})";
        cinder_symbols_load(text, g_image);
        cinder_feature_try("a", [] { return cinder_symbol_opt("sought") && cinder_symbol_opt("x"); });
        cinder_feature_try("b", [] { return cinder_symbol_opt("unsought") != nullptr; });
        cinder_feature_try("c", [] { return cinder_symbol_opt("moved") != nullptr; });
        CHECK(want("a") == "missing: not found: sought" && want("b") == "no: not looked for on this platform: unsought" && want("c") == "missing: not found: moved");
        nlohmann::json h = nlohmann::json::parse(cinder_health_json());
        CHECK(std::string(cinder_release()) == "2.0.20261217224052.105" && h["release"] == cinder_release());
        CHECK(h["features"]["b"] == (nlohmann::json{{"state", "no"}, {"why", "not looked for on this platform: unsought"}}));
        CHECK(h["features"]["text.dmRow"] == (nlohmann::json{{"state", "yes"}}) && !h.contains("plugins"));
        cinder_health_plugins("{");   // not a list: nothing
        CHECK(!nlohmann::json::parse(cinder_health_json()).contains("plugins"));
        cinder_health_plugins(R"([{"name": "PinDMs", "on": true, "off": "x"}])");
        CHECK(nlohmann::json::parse(cinder_health_json())["plugins"][0]["name"] == "PinDMs");
        CHECK(!nlohmann::json::parse(cinder_health_json()).contains("safe"));
        g_safe_mode = SafeMode::Asked;   // (not every plugin's native side is in then, so its reader has to know)
        CHECK(nlohmann::json::parse(cinder_health_json())["safe"] == true);
        g_safe_mode = SafeMode::Off;
    }
    // A name that is only a field, written before the symbols: the old parser found the field's
    // name, then took the next symbol's "rva" and "head" as its own.
    const char* clash = R"({"fields": {"only_field": 5}, "symbols": {"y": {"rva": 16, "head": "55"}}})";
    uintptr_t rva = 0;
    std::string head;
    CHECK(old_find_symbol(clash, "only_field", rva, head) && rva == 16);   // the old bug
    cinder_symbols_load(clash, g_image);
    CHECK(cinder_symbol_opt("only_field") == nullptr);
    CHECK(cinder_symbol_opt("y") == g_image + 0x10);
    // Fields first, symbols after (the old parser needed "fields" after "symbols").
    cinder_symbols_load(R"({"fields": {"x": 7}, "symbols": {"x": {"rva": 16, "head": "55"}}, "version": "phoenix-2.0.101321"})", g_image);
    CHECK(cinder_symbol("x") == g_image + 0x10);
    CHECK(cinder_field("x", 1) == 7);
    // The baseline build: a field the map lacks is the caller's baseline value.
    CHECK(cinder_is_baseline());
    CHECK(cinder_field("absent", 42) == 42);
    // Not JSON: no symbols, no crash.
    cinder_symbols_load("{\"symbols\": {\"a\": ", g_image);
    CHECK(cinder_symbol_opt("a") == nullptr);
    CHECK(*cinder_build() == 0 && !*cinder_release());
#ifdef __linux__
    CHECK(cinder_symbol_opt("rust_dealloc") != nullptr);    // built in on Linux, never in the map
    // A map from another build: an rva past the image's end is refused before its head is read.
    g_image_end = g_image + sizeof g_image;
    memcpy(g_image + 0xfe, "\x55\x48", 2);
    cinder_symbols_load(R"({"symbols": {"last": {"rva": 254, "head": "5548"}, "straddle": {"rva": 255, "head": "4800"},
        "past": {"rva": 4096, "head": "55"}, "far": {"rva": 1099511627776, "head": "55"}}})", g_image);
    CHECK(cinder_symbol("last") == g_image + 0xfe);
    CHECK(cinder_symbol("straddle") == nullptr);
    CHECK(cinder_symbol("past") == nullptr);
    CHECK(cinder_symbol_opt("far") == nullptr);
    CHECK(cinder_symbol_unchecked("last") == g_image + 0xfe);
    CHECK(cinder_symbol_unchecked("past") == nullptr);
    CHECK(cinder_symbol_head("past") == "55");
    // An rva in the gap between two segments (inside the image's range, but not mapped) is refused
    // too, and so is a head that runs off the end of a segment into the gap.
    memcpy(g_image + 0x50, "\x55\x48", 2);
    memcpy(g_image + 0x3f, "\x55\x48", 2);
    cinder_symbols_load(R"({"symbols": {"last": {"rva": 254, "head": "5548"}, "gap": {"rva": 80, "head": "5548"},
        "runs_off": {"rva": 63, "head": "5548"}}})", g_image);
    CHECK(cinder_symbol("last") == g_image + 0xfe);
    CHECK(cinder_symbol("gap") == nullptr);
    CHECK(cinder_symbol_unchecked("gap") == nullptr);
    CHECK(cinder_symbol("runs_off") == nullptr);
    g_image_end = nullptr;
#endif

    for (int i = 1; i < argc; i++) differential(argv[i]);
    printf("%d checks, %d failed\n", g_checks, g_fail);
    return g_fail ? 1 : 0;
}
