// plugins/replyTimestamp/native.cpp: the name on a reply preview, with one function that builds them and with two
// (reply_quote_b). Build and run test/replytimestamp_native_test.sh from runtime/.
#include <cstdio>
#include <cstdlib>
#include <set>
#include "plugins/replyTimestamp/native.cpp"

static uint8_t g_exe[4];
static int g_bad = 0, g_first = 0, g_second = 0;
static bool g_two = false;
static fn_t g_detours[2] = {};
static std::string g_name_from_js;
static void check(const char* name, bool ok) { if (!ok) { g_bad++; printf("FAIL %s\n", name); } }

static std::set<void*> g_alive;
void* native_alloc(size_t, size_t size) { void* p = calloc(1, size); g_alive.insert(p); return p; }
static void phoenix_dealloc(void* p, size_t, size_t) { check("released once", g_alive.erase(p) == 1); free(p); }

static const u64 kReplied = 1100000000000000000ull, kReply = kReplied + (5000ull << 22), kAuthor = 1000000000000000001ull;
static u64 build(u64* out) {
    u64* arc = (u64*)native_alloc(8, 24);
    arc[0] = arc[1] = 1;
    memcpy(arc + 2, "Wumpus", 6);
    out[0] = 1, out[1] = kAuthor, out[0x10 / 8] = 1, out[0x18 / 8] = kReplied, out[0x110 / 8] = (u64)arc, out[0x118 / 8] = 6;
    return 5;
}
static u64 first(ARGS12) { g_first++; check("the first gets all its arguments", a3 == 3 && a11 == 11 && a12 == 12); return build((u64*)a1); }
static u64 second(ARGS12) { g_second++; check("the second gets all its arguments", a3 == 3 && a11 == 11 && a12 == 12); return build((u64*)a1); }

void vp_log(const char*, ...) {}
int cinder_clock_hours() { return 24; }
bool cinder_plugin_enabled(const char*, bool) { return false; }   // (another plugin's name; the time needs a time zone)
bool cinder_js_message_reply_name(uint64_t answered, uint64_t author, uint64_t reply, const std::string& name, std::string& out) {
    check("the plugins are asked about this reply", answered == kReplied && author == kAuthor && reply == kReply && name == "Wumpus");
    out = g_name_from_js;
    return true;
}
int64_t cinder_field(const char*, int64_t usual) { return usual; }
uint8_t* cinder_exe_base() { return g_exe; }
uint8_t* cinder_symbol_opt(const char* name) {
    if (!strcmp(name, "rust_dealloc")) return (uint8_t*)&phoenix_dealloc;
    if (!strcmp(name, "reply_quote")) return g_exe + 1;
    return g_two && !strcmp(name, "reply_quote_b") ? g_exe + 2 : nullptr;
}
MH_STATUS WINAPI MH_CreateHook(LPVOID target, LPVOID detour, LPVOID* original) {
    const int n = target == g_exe + 2;
    g_detours[n] = (fn_t)detour, *original = n ? (void*)&second : (void*)&first;
    return MH_OK;
}
const char* WINAPI MH_StatusToString(MH_STATUS) { return ""; }
MH_STATUS cinder_enable_hook(void*, const char*) { return MH_OK; }
NativePatch::NativePatch(const char* p, NativeInstallFn i, bool all, const char* f) : plugin(p), install(i), portable(all), feature(f) {}
#ifndef _WIN32
// (a moment after the reply; the calendar isn't asked for here)
void GetSystemTimeAsFileTime(FILETIME* t) {
    const u64 now = ((kReply >> 22) + kEpoch + 60000 + 11644473600000ull) * 10000;
    t->dwLowDateTime = (DWORD)now, t->dwHighDateTime = (DWORD)(now >> 32);
}
BOOL FileTimeToLocalFileTime(const FILETIME*, FILETIME*) { return FALSE; }
BOOL FileTimeToSystemTime(const FILETIME*, SYSTEMTIME*) { return FALSE; }
BOOL SystemTimeToFileTime(const SYSTEMTIME*, FILETIME*) { return FALSE; }
CinderFaultGuard::CinderFaultGuard() {}
CinderFaultGuard::~CinderFaultGuard() {}
void CinderFaultGuard::caught() noexcept {}
void CinderFaultGuard::stopped() noexcept {}
#endif

static std::string shown(fn_t preview) {
    static u64 out[0x130 / 8], props[0x200 / 8];
    props[0x1e8 / 8] = kReply;
    check("Phoenix's answer comes back", preview((u64)out, (u64)props, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12) == 5);
    u64* arc = (u64*)out[0x110 / 8];
    const std::string s((char*)(arc + 2), out[0x118 / 8]);
    check("the name is Phoenix's to release", arc[0] == 1 && g_alive.size() == 1);
    phoenix_dealloc(arc, 0, 8);
    return s;
}

int main() {
    start();
    check("one function: one hook", g_detours[0] && !g_detours[1]);
    check("the name stays without a plugin", shown(g_detours[0]) == "Wumpus" && g_first == 1);
    g_two = true;
    start();
    check("two copies: both are hooked", g_detours[0] && g_detours[1] && g_detours[0] != g_detours[1]);
    g_name_from_js = "Nelly";
    g_first = 0;
    check("the first shows the plugin's name", shown(g_detours[0]) == "Nelly" && g_first == 1 && g_second == 0);
    check("and so does the second, which goes on to its own", shown(g_detours[1]) == "Nelly" && g_first == 1 && g_second == 1);
    printf("replytimestamp_native: %s\n", g_bad ? "FAILED" : "all pass");
    return g_bad != 0;
}
