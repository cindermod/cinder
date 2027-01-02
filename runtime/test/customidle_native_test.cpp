// CustomIdle's "remain in idle" on the native side (plugins/customIdle/native.cpp) with core/plugins.cpp, without Phoenix:
// goOnline makes Phoenix send its status once, at once and by itself, for the account you came back to idle in; what goes
// idle and comes back later reaches Phoenix as it was; and a client that is signed out is neither used nor kept alive.
// "Phoenix" here is two functions, the presence they keep, and clients counted as Rust's Arc does. MinHook is a stand-in.
//   sh test/customidle_native_test.sh   (from runtime/; Linux)
#include <windows.h>
#include <MinHook.h>
#include <atomic>
#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <map>
#include <mutex>
#include <string>
#include <vector>
#include "core/js.h"
#include "core/plugins.h"
#include "json.hpp"
#include "test/hook_at_once.h"   // (no batch in a test: hooks go in at once)

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; fprintf(stderr, "%s:%d: CHECK(%s) failed\n", __FILE__, __LINE__, #c); } } while (0)

// ---- stubs: what native.cpp and plugins.cpp link against
static std::mutex g_mu;
static std::vector<std::string> g_logs;
static std::map<std::string, uint8_t*> g_symbols;
static std::atomic<uint64_t> g_accounts{1};
static uint8_t g_exe[16];
void vp_log(const char* fmt, ...) {
    char buf[512];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(buf, sizeof buf, fmt, ap);
    va_end(ap);
    std::lock_guard<std::mutex> lk(g_mu);
    g_logs.push_back(buf);
}
const char* cinder_build() { return "test"; }
uint8_t* cinder_exe_base() { return g_exe; }
uint8_t* cinder_symbol_opt(const char* name) { auto it = g_symbols.find(name); return it == g_symbols.end() ? nullptr : it->second; }
uint8_t* cinder_symbol_unchecked(const char*) { return nullptr; }
int64_t cinder_field_opt(const char*, int64_t absent) { return absent; }
bool cinder_plugin_enabled(const char*, bool) { return true; }
unsigned cinder_settings_generation() { return 1; }
nlohmann::json cinder_setting(const char*, const char*) { return nullptr; }
uint64_t cinder_js_accounts_epoch() { return g_accounts; }

static std::map<void*, void*> g_hooks;
MH_STATUS WINAPI MH_CreateHook(LPVOID target, LPVOID detour, LPVOID* orig) { g_hooks[target] = detour; *orig = target; return MH_OK; }
MH_STATUS WINAPI MH_EnableHook(LPVOID) { return MH_OK; }
MH_STATUS WINAPI MH_RemoveHook(LPVOID) { return MH_OK; }
const char* WINAPI MH_StatusToString(MH_STATUS) { return "MH_OK"; }

// ---- "Phoenix"
struct Arc { std::atomic<int64_t> strong{1}, weak{1}; std::string name; };
static std::vector<int> g_states;          // what set_idle got
static std::vector<std::string> g_sent;    // "client always late"
static int g_answer = -1;
static void (*g_while_sending)() = nullptr;
static void* __fastcall set_idle(void* out, Arc* const*, uint8_t state, uint8_t) {
    g_states.push_back(state);
    *(int32_t*)out = -1;
    return out;
}
static void* __fastcall send_presence(void* out, Arc* const* client, uint8_t always, uint8_t late) {
    std::lock_guard<std::mutex> lk(g_mu);
    memset(out, 0, 0x80);
    *(int32_t*)out = g_answer;
    if ((*client)->strong.load() < 1) g_sent.push_back("a client that is gone");
    if (g_while_sending) g_while_sending();
    g_sent.push_back((*client)->name + (always ? " always" : " changed") + (late ? " late" : ""));
    return out;
}
// As Phoenix calls it: through the hook, with a client it holds.
static void phoenix(Arc& c, int state, int reason) {
    using Fn = void*(__fastcall*)(void*, Arc* const*, uint8_t, uint8_t);
    alignas(16) uint8_t out[0x80];
    Arc* p = &c;
    ((Fn)g_hooks[(void*)&set_idle])(out, &p, (uint8_t)state, (uint8_t)reason);
}
static bool helper(const char* name) {
    const NativeHelper* h = cinder_native_helper("CustomIdle", name);
    return h && h->fn(nlohmann::json::array()) == true;
}
static std::vector<std::string> sent() {
    std::lock_guard<std::mutex> lk(g_mu);
    return g_sent;
}
// The sends so far, once there are n of them and then a moment longer, as one too many would come late.
static std::vector<std::string> sent(size_t n) {
    for (int i = 0; i < 200 && sent().size() < n; i++) Sleep(5);
    Sleep(30);
    return sent();
}
using Sent = std::vector<std::string>;
static void clear() {
    std::lock_guard<std::mutex> lk(g_mu);
    g_sent.clear();
    g_states.clear();
}

int main() {
    g_symbols["idle_state_set"] = (uint8_t*)&set_idle;
    g_symbols["presence_send"] = (uint8_t*)&send_presence;
    CHECK(helper("canRemain"));
    cinder_install_native_patches();
    CHECK(g_hooks.count((void*)&set_idle) == 1);
    CHECK(g_hooks.size() == 1);

    CHECK(!helper("goOnline"));   // nobody went idle yet: nothing known to do it for
    CHECK(sent(0).empty());

    static Arc a, b;
    a.name = "a";
    b.name = "b";
    phoenix(a, 1, 0);
    phoenix(a, 0, 1);
    clear();
    CHECK(helper("goOnline"));
    CHECK(sent(1) == Sent{"a always"});   // at once, without any input
    CHECK(a.strong == 1 && a.weak == 2);
    // The next times away and back are Phoenix's own, hours later too.
    for (int state : {1, 0, 2, 1, 0}) phoenix(a, state, state ? 0 : 1);
    CHECK((g_states == std::vector<int>{1, 0, 2, 1, 0}));
    CHECK(sent(1).size() == 1);
    CHECK(a.weak == 2);   // counted once, however often it is seen

    clear();
    g_answer = 4;   // no connection: signing in sends the status
    CHECK(helper("goOnline"));
    CHECK(sent(1) == Sent{"a always"});
    g_answer = -1;
    CHECK(a.strong == 1);

    // Another account: nothing of the first one's, until this one is known.
    clear();
    g_accounts++;
    CHECK(!helper("goOnline"));
    CHECK(sent(0).empty());
    phoenix(b, 2, 6);   // (its READY)
    CHECK(helper("goOnline"));
    CHECK(sent(1) == Sent{"b always"});
    // The first one's timer still runs: it only looks, and doesn't count.
    phoenix(a, 2, 0);
    clear();
    CHECK(helper("goOnline"));
    CHECK(sent(1) == Sent{"b always"});
    // The one you came back in counts.
    phoenix(a, 0, 1);
    clear();
    CHECK(helper("goOnline"));
    CHECK(sent(1) == Sent{"a always"});

    // Signed out: not used, and not brought back.
    clear();
    a.strong = 0;
    CHECK(!helper("goOnline"));
    CHECK(sent(0).empty());
    CHECK(a.strong == 0);
    phoenix(b, 2, 0);
    CHECK(helper("goOnline"));
    CHECK(sent(1) == Sent{"b always"});

    // Phoenix lets go of it while its status is sent: the last reference stays instead of being dropped without its end.
    clear();
    g_while_sending = [] { b.strong--; };
    CHECK(helper("goOnline"));
    CHECK(sent(1) == Sent{"b always"});
    g_while_sending = nullptr;
    CHECK(b.strong == 1);

    printf("%d checks, %d failed\n", g_checks, g_fail);
    return g_fail != 0;
}
