// The connecting screen's tips (core/loading_quotes.cpp) without Phoenix: symbols, the hook and the settings are stubbed.
//   sh test/loadingquotes_native_test.sh   (from runtime/; Linux)
#include <windows.h>
#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <set>
#include <string>
#include <vector>
#include "json.hpp"

void loading_quotes_install();
bool loading_quotes_set(const std::string& json);
bool loading_quotes_active();

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; fprintf(stderr, "%s:%d: CHECK(%s) failed\n", __FILE__, __LINE__, #c); } } while (0)

static uint8_t g_fn[0x40];
static bool g_found = false, g_can_make = false, g_hook_works = false;
static void* g_hook = nullptr;
static nlohmann::json g_saved;
static std::set<std::string> g_on;
static std::string g_log;

void vp_log(const char* fmt, ...) {
    char buf[512];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(buf, sizeof buf, fmt, ap);
    va_end(ap);
    g_log += std::string(buf) + "\n";
}
uint8_t* cinder_symbol_opt(const char* n) { return g_found && !strcmp(n, "loading_tip_text") ? g_fn : nullptr; }
bool cinder_smolstr_can_make() { return g_can_make; }
bool cinder_smolstr_make(void* out, const char* p, size_t n) {   // a pointer and a length, not Phoenix's own form
    static std::set<std::string> keep;
    const std::string& s = *keep.emplace(p, n).first;
    const char* at = s.data();
    memcpy(out, &at, 8);
    memcpy((char*)out + 8, &n, 8);
    return true;
}
nlohmann::json cinder_setting(const char*, const char*) { return g_saved; }
bool cinder_setting_set(const char*, const char*, const nlohmann::json& v) { g_saved = v; return true; }
bool cinder_plugin_enabled(const char* name, bool) { return g_on.count(name) > 0; }

static uint8_t* phoenix(uint8_t* out, uint64_t idx) { *(uint64_t*)out = 100 + idx; return out; }
bool cinder_hook(const char*, void* detour, void** orig) {
    if (!g_hook_works) return false;
    g_hook = detour;
    *orig = (void*)&phoenix;
    return true;
}

// What the screen shows for tip number idx: a quote, or "#idx" for Discord's own.
static std::string tip(uint64_t idx) {
    uint8_t out[32] = {0xff};
    CHECK(((uint8_t * (*)(uint8_t*, uint64_t)) g_hook)(out, idx) == out);   // (Phoenix may read the result from rax)
    if (*(uint64_t*)out) return "#" + std::to_string(*(uint64_t*)out - 100);
    const char* p; size_t n;
    memcpy(&p, out + 8, 8);
    memcpy(&n, out + 16, 8);
    return {p, n};
}
static std::set<std::string> all() {
    std::set<std::string> s;
    for (uint64_t i = 0; i < 58; i++) { s.insert(tip(i)); CHECK(tip(i) == tip(i)); }
    return s;
}

int main() {
    auto stays_off = [] { loading_quotes_install(); return !loading_quotes_active() && !g_hook && !loading_quotes_set("{}"); };
    CHECK(stays_off());                       // not on this version of Discord
    g_found = true;
    CHECK(stays_off());                       // no way to make a text
    g_can_make = true;
    CHECK(stays_off());                       // another function there
    const uint8_t windows[] = {0x48, 0x83, 0xfa, 0x39}, linux_[] = {0x48, 0x83, 0xfe, 0x39}, small[] = {0x48, 0x83, 0xfe, 0x03};
    memcpy(g_fn + 0x13, windows, 4);          // idx in rdx: not this platform's
    CHECK(stays_off());
    memcpy(g_fn + 0x13, small, 4);
    CHECK(stays_off());
    memcpy(g_fn + 0x13, linux_, 4);
    CHECK(stays_off());                       // the hook didn't go in
    g_hook_works = true;
    g_saved = {{"LoadingQuotes", {{"quotes", {"saved"}}, {"discord", false}}}, {"Other", {{"quotes", {"off"}}, {"discord", true}}}};
    g_on = {"LoadingQuotes"};
    g_log.clear();
    loading_quotes_install();
    CHECK(loading_quotes_active() && g_log.find("on at +") != std::string::npos && g_log.find("58 Discord tips") != std::string::npos);
    CHECK(all() == std::set<std::string>{"saved"});   // those of the last time, of plugins that are on

    CHECK(loading_quotes_set(R"({"LoadingQuotes": {"quotes": ["a", "", 5, "b"], "discord": false}})"));
    CHECK((all() == std::set<std::string>{"a", "b"}));
    CHECK(g_saved["LoadingQuotes"]["quotes"].size() == 4);
    CHECK(loading_quotes_set(R"({"LoadingQuotes": {"quotes": ["a"], "discord": true}})"));
    const std::set<std::string> mixed = all();
    CHECK(mixed.size() > 20);                 // most draws are Discord's own tips now
    CHECK(loading_quotes_set("{}"));
    CHECK(tip(3) == "#3" && all().size() == 58 && !all().count("a"));
    CHECK(!loading_quotes_set("nope") && !loading_quotes_set("[1]"));

    printf("loadingquotes_native_test: %d checks, %d failed\n", g_checks, g_fail);
    return g_fail ? 1 : 0;
}
