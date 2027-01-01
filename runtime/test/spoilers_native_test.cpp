// The opened-spoiler lookup's hook (ui/spoilers.cpp) without Phoenix: symbols and MinHook are stubbed.
//   sh test/spoilers_native_test.sh   (from runtime/; Linux)
#include <windows.h>
#include <MinHook.h>
#include "hook_at_once.h"
#include <atomic>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>
#include <thread>
#include <vector>

bool spoilers_install();
bool spoilers_reveal(const std::vector<uint64_t>& ids);

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; fprintf(stderr, "%s:%d: CHECK(%s) failed\n", __FILE__, __LINE__, #c); } } while (0)

static std::string g_build;
static uint8_t g_fn[0xc1];
static bool g_found = true;
static MH_STATUS g_enable = MH_OK;
static int g_removed = 0;
static void* g_hook = nullptr;

void vp_log(const char*, ...) {}
const char* cinder_build() { return g_build.c_str(); }
uint8_t* cinder_symbol_opt(const char* n) { return g_found && std::string(n) == "spoiler_is_open" ? g_fn : nullptr; }

struct Key { uint64_t message; uint16_t index; };
static const void* g_set;
static std::atomic<int> g_asked{0};
// Phoenix's own: only spoiler 1 of message 7 was opened by hand.
static uint8_t __fastcall phoenix(const void* set, const Key* k) { g_set = set; g_asked++; return k->message == 7 && k->index == 1; }
MH_STATUS WINAPI MH_CreateHook(LPVOID, LPVOID detour, LPVOID* orig) { g_hook = detour; *orig = (void*)&phoenix; return MH_OK; }
MH_STATUS WINAPI MH_EnableHook(LPVOID) { return g_enable; }
MH_STATUS WINAPI MH_RemoveHook(LPVOID) { g_removed++; return MH_OK; }
const char* WINAPI MH_StatusToString(MH_STATUS) { return ""; }

static bool open(uint64_t id, uint16_t index = 0) {
    static int set;
    Key k{id, index};
    bool r = ((uint8_t(__fastcall*)(const void*, const Key*))g_hook)(&set, &k) != 0;
    if (g_set != &set || k.message != id || k.index != index) g_fail++;
    return r;
}

int main() {
    for (const char* b : {"", "phoenix-2.0.101652", "phoenix-2.0.1019890", "phoenix-2.0.10217", "linux-000000000000"}) { g_build = b; CHECK(!spoilers_install()); }
    g_build = "phoenix-2.0.101989";
    g_found = false;
    CHECK(!spoilers_install() && !g_hook && !spoilers_reveal({5}));
    g_found = true;
    const uint8_t start[] = {0x56, 0x57, 0x48, 0x83, 0xec, 0x28, 0x48, 0x83, 0x79, 0x18, 0x00, 0x0f, 0x84, 0x9b, 0x00, 0x00, 0x00};
    const uint8_t compare[] = {0x4c, 0x3b, 0x4f, 0xf0, 0x75, 0x09, 0xb1, 0x01, 0x66, 0x44, 0x3b, 0x57, 0xf8, 0x74, 0x25};
    CHECK(!spoilers_install() && !g_hook);                       // other code there
    memcpy(g_fn, start, sizeof start);
    CHECK(!spoilers_install() && !g_hook);
    memcpy(g_fn + 0x7a, compare, sizeof compare);
    g_enable = MH_ERROR_MEMORY_ALLOC;
    CHECK(!spoilers_install() && g_removed == 1 && !spoilers_reveal({5}));
    g_enable = MH_OK;
    for (const char* b : {"phoenix-2.0.102344", "phoenix-2.0.102335", "phoenix-2.0.102170", "phoenix-2.0.101989"}) { g_build = b; CHECK(spoilers_install()); }
    // Linux's: the same lookup with its arguments in other registers.
    const uint8_t lx_start[] = {0x48, 0x83, 0x7f, 0x18, 0x00, 0x0f, 0x84, 0xa6, 0x00, 0x00, 0x00, 0x41, 0x56, 0x53, 0x50};
    const uint8_t lx_compare[] = {0x49, 0x3b, 0x7b, 0xf0, 0x75, 0x09, 0xb1, 0x01, 0x66, 0x45, 0x3b, 0x43, 0xf8, 0x74, 0x2c};
    g_build = "linux-7d70c30ec215";
    memcpy(g_fn, lx_start, sizeof lx_start);
    CHECK(!spoilers_install());                                  // the start alone isn't it
    memcpy(g_fn + 0x7c, lx_compare, sizeof lx_compare);
    CHECK(spoilers_install());

    CHECK(!open(5) && !open(7, 0) && open(7, 1) && !open(0));
    CHECK(spoilers_reveal({5, 0, 5}));
    CHECK(open(5) && open(5, 65535) && !open(6) && !open(0) && open(7, 1) && !open(7, 0));
    CHECK(spoilers_reveal({6}) && !open(5) && open(6));          // replaces the list
    CHECK(spoilers_reveal({}) && !open(6) && open(7, 1));        // Phoenix's own stay

    // The last 1000 count, whatever slots they fall into (ids that collide, and real looking ones).
    for (uint64_t step : {1ull, 2048ull, 1ull << 53, 4194304ull * 977}) {
        std::vector<uint64_t> ids;
        for (uint64_t i = 1; i <= 1500; i++) ids.push_back(1400000000000000000ull + i * step);
        CHECK(spoilers_reveal(ids));
        int old = 0, last = 0;
        for (size_t i = 0; i < ids.size(); i++) (i < 500 ? old : last) += open(ids[i]);
        CHECK(old == 0 && last == 1000 && !open(1400000000000000000ull + 1501 * step));
    }

    // Asking while the list changes: a message in both lists may be missed for a moment, but one
    // that is in neither is never open, and at rest every answer is right.
    std::atomic<bool> stop{false};
    std::atomic<int> wrong{0};
    std::thread reader([&] {
        auto ask = (uint8_t(__fastcall*)(const void*, const Key*))g_hook;
        while (!stop) for (uint64_t i = 1; i < 300; i++) { Key k{900000 + i, 0}; wrong += ask(nullptr, &k); }
    });
    for (int r = 0; r < 2000; r++) {
        std::vector<uint64_t> ids;
        for (uint64_t i = 1; i <= 400; i++) ids.push_back(100000 + i * (r % 7 + 1));
        spoilers_reveal(ids);
    }
    stop = true;
    reader.join();
    CHECK(wrong == 0 && open(100001 + 4) );
    CHECK(g_asked > 0);

    printf("spoilers_native_test: %d checks, %d failed\n", g_checks, g_fail);
    return g_fail ? 1 : 0;
}
