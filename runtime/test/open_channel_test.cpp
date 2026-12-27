// platform/linux/open_channel.cpp: the open channel read from what Phoenix writes to its key-value store. Build and run
// test/open_channel_test.sh from runtime/.
#include <cstdio>
#include <string>
#include <vector>
#include <cstring>
#include "platform/linux/open_channel.cpp"

static bool g_have = true;
static void* g_detour = nullptr;
static int g_logs = 0;
void vp_log(const char*, ...) { g_logs++; }
static uint8_t g_byte;
uint8_t* cinder_symbol_opt(const char*) { return g_have ? &g_byte : nullptr; }
static std::vector<std::string> g_written;
static bool phoenix_set(void*, const char* key, size_t n, const char* value, size_t len) {
    g_written.push_back(std::string(key, n) + "=" + (value ? std::string(value, len) : "none"));
    return true;
}
bool cinder_hook(const char*, void* detour, void** original) { g_detour = detour; *original = (void*)&phoenix_set; return true; }

static int g_bad = 0;
static void check(const char* name, bool ok) { if (!ok) { g_bad++; printf("FAIL %s\n", name); } }
static std::vector<uint64_t> g_seen;
static bool set(const char* key, const char* value) {
    return ((KvSet)g_detour)(nullptr, key, strlen(key), value, value ? strlen(value) : 0);
}

int main() {
    g_have = false;
    open_channel_install();
    check("no store on this build: said in the log, nothing hooked", g_logs == 1 && !g_detour);
    g_have = true;
    open_channel_install();
    check("hooked", g_detour);

    check("Phoenix's own write goes on, its answer comes back", set("selected_channel", "100000000000000001") && g_written.back() == "selected_channel=100000000000000001");
    open_channel_listen([](uint64_t id) { g_seen.push_back(id); });
    check("what is open already is told at once", g_seen == std::vector<uint64_t>{100000000000000001});
    set("selected_location", "1");
    set("selected_channel_x", "5");
    set("selected_channeL", "5");
    check("other keys aren't channels", g_seen.size() == 1 && g_written.size() == 4);
    set("selected_channel", "100000000000000001");
    check("the same channel again: told again, another account may have opened it", g_seen == std::vector<uint64_t>{100000000000000001, 100000000000000001});
    g_seen.erase(g_seen.begin());
    set("selected_channel", "100000000000000002");
    set("selected_channel", nullptr);
    check("another one, then none", g_seen == std::vector<uint64_t>{100000000000000001, 100000000000000002, 0});
    check("none is written as none", g_written.back() == "selected_channel=none");
    set("selected_channel", "100000000000000003");
    set("selected_channel", "100000000000000003//shop");
    check("each one opened is counted", cinder_places_opened == 6);
    check("a page has no channel", g_seen.back() == 0 && g_seen.size() == 5);

    check("an id's digits", open_channel_id("18446744073709551615") == UINT64_MAX && open_channel_id("7") == 7);
    check("no number", !open_channel_id("") && !open_channel_id("18446744073709551616") && !open_channel_id("99999999999999999999") && !open_channel_id("123456789012345678901") && !open_channel_id("-1") && !open_channel_id("1 "));
    printf("%s\n", g_bad ? "open_channel: FAILED" : "open_channel: all pass");
    return g_bad != 0;
}
