// core/http.cpp with stand-ins for Phoenix: what plugins are never shown (the routes that sign in) isn't read either, and
// a plugin can't point a request of Discord's at one of those. No network. Made-up texts.
// Run from runtime/: test\http_private_test.cmd
#include <cstdarg>
#include <cstdio>
#include "core/http.cpp"
#include <cstdio>
#include "core/token_guard.h"

static int total, bad;
static void check(const char* name, bool ok) { total++; if (!ok) bad++; printf("%s  %s\n", ok ? "ok  " : "FAIL", name); }

// ---- the rest of Cinder: a plugin listens to everything
struct Told { std::string key, body, request_id; };
static std::vector<Told> g_told;
static std::string g_url_answer, g_log;
void vp_log(const char* f, ...) { char b[512]; va_list a; va_start(a, f); vsnprintf(b, sizeof b, f, a); va_end(a); g_log += std::string(b) + "\n"; }
bool cinder_js_wants(const std::string& key) { return key.compare(0, 6, "block:") != 0; }
std::string cinder_js_http(const std::string& key, const std::string&, int, const std::string& body, const std::string&, const std::string& request_id) {
    g_told.push_back({key, body, request_id});
    return key.compare(0, 4, "url:") == 0 ? g_url_answer : std::string();
}
bool cinder_js_starting() { return false; }
bool cinder_js_wait_started(uint32_t) { return true; }
bool cinder_plugin_enabled(const char*, bool) { return false; }
void rest_capture(const uint8_t*) {}
std::string msglog_guard_outgoing(const std::string&, const std::string&, const std::string&) { return {}; }
namespace plat { uint64_t now_ms() { return 1; } }
uint8_t* cinder_exe_base() { return nullptr; }
uint8_t* cinder_exe_end() { return nullptr; }
uint8_t* cinder_symbol(const char*) { return nullptr; }
uint8_t* cinder_symbol_opt(const char*) { return nullptr; }
bool cinder_hook(const char*, void*, void**) { return false; }
int64_t cinder_field(const char*, int64_t otherwise) { return otherwise; }

// ---- Phoenix's memory: a text that nobody may read, and how often somebody did
static uint8_t* g_locked;
static int g_reads;
static LONG CALLBACK on_fault(EXCEPTION_POINTERS* e) {
    const EXCEPTION_RECORD* r = e->ExceptionRecord;
    if (r->ExceptionCode == EXCEPTION_ACCESS_VIOLATION && r->ExceptionInformation[1] >= (ULONG_PTR)g_locked && r->ExceptionInformation[1] < (ULONG_PTR)g_locked + 4096) g_reads++;
    return EXCEPTION_CONTINUE_SEARCH;
}
// Callback tests need readable bodies. Keep the read-count tests on the inaccessible page.
static const uint8_t kJson[] = { '{', '}' };
static bool g_readable, g_bodyless;
static const uint8_t* fake_bytes() { return g_readable ? kJson : g_locked; }
static size_t fake_size() { return g_readable ? sizeof kJson : 100; }
static void* __fastcall fake_encode(int64_t* out, void*, void*) {
    out[0] = -1; out[1] = g_bodyless ? 0 : 1;
    out[2] = 0; out[3] = (int64_t)fake_bytes(); out[4] = fake_size(); out[5] = 0;
    return out;
}
static const char* g_sent_path;
static size_t g_sent_len;
static void* __fastcall fake_poll(int64_t* out, uint8_t* self, void*) {
    int64_t body[8] = {};
    g_sent_path = *(const char**)(self + 0x20); g_sent_len = *(size_t*)(self + 0x28);
    hook_encode(body, nullptr, nullptr);
    memset(out, 0, 0x88);   // Ready(Ok(200, a body))
    *(uint16_t*)((uint8_t*)out + 0x60) = 200;
    uint64_t* b = (uint64_t*)((uint8_t*)out + 0x68);
    b[1] = (uint64_t)fake_bytes(); b[2] = fake_size();
    return out;
}
static std::string request(int method, const std::string& path) {   // from its first poll to its answer; the keys that were told
    static uint8_t self[512];
    memset(self, 0, sizeof self);
    self[0] = (uint8_t)method;
    *(const char**)(self + 0x20) = path.data();
    *(size_t*)(self + 0x28) = path.size();
    g_told.clear(); g_reads = 0;
    alignas(16) int64_t out[0x20] = {};
    hook_poll(out, self, nullptr);
    std::string keys;
    for (const Told& t : g_told) { keys += t.key + ";"; if (!t.body.empty()) keys += "(with a body)"; }
    return keys;
}
static int tag(const char* name) { for (int i = 0; i < 10; i++) if (kMethods[i] && !strcmp(kMethods[i], name)) return i; return -1; }

int main() {
    g_locked = (uint8_t*)VirtualAlloc(nullptr, 4096, MEM_COMMIT | MEM_RESERVE, PAGE_NOACCESS);
    AddVectoredExceptionHandler(1, on_fault);
    g_poll = (decltype(g_poll))&fake_poll;
    g_encode = (decltype(g_encode))&fake_encode;
    g_state_off = 256;
    request(tag("POST"), "/users/@me/channels");
    check("a request for plugins: both texts are read", g_reads >= 2);
    g_readable = true;
    auto pair = [](const char* method, const char* path, bool paired = true) {
        request(tag(method), path);
        const Told *sent = nullptr, *received = nullptr;
        for (const Told& t : g_told) {
            if (t.key.compare(0, 4, "req:") == 0) sent = &t;
            if (t.key.compare(0, 4, "res:") == 0) received = &t;
        }
        check("both callbacks ran with the expected bodies",
              sent && received && sent->body == (g_bodyless ? "" : "{}") && received->body == "{}");
        if (!sent || !received) return std::string();
        if (paired)
            check("request and reply share a nonempty ID", !sent->request_id.empty() && sent->request_id == received->request_id);
        else
            check("ordinary request and reply have no pairing ID", sent->request_id.empty() && received->request_id.empty());
        return sent->request_id;
    };
    pair("POST", "/users/@me/channels", false);
    pair("POST", "/invites/12345");
    auto first = pair("POST", "/invites/test");
    check("two uses of the same invite have different IDs", first != pair("POST", "/invites/test"));
    g_bodyless = true;
    pair("PUT", "/guilds/11/members/@me");
    g_bodyless = false;
    pair("POST", "/channels/22/attachments");
    g_readable = false;
    check("a sign-in: nothing told, neither text read", request(tag("POST"), "/auth/login").empty() && g_reads == 0);
    check("... written in another way", request(tag("POST"), "/%61uth/login").empty() && g_reads == 0);
    check("a changed account: the same", request(tag("PATCH"), "/users/@me").empty() && g_reads == 0);
    check("somebody logs out: told without a text, and not read", request(tag("POST"), "/auth/logout") == "req:POST /auth/logout;" && g_reads == 0);

    g_url_rewrites = true;
    auto goes_to = [](const char* answer) { g_url_answer = answer; g_log.clear(); request(tag("GET"), "/users/@me/channels"); return std::string(g_sent_path, g_sent_len); };
    check("a plugin's address for one of Discord's requests", goes_to("/users/@me/guilds") == "/users/@me/guilds");
    for (const char* to : {"/gateway", "/auth/x", "/%67ateway", "/mfa/x", "/users/@me/remote-auth/x"}) {
        check("... not one that signs in", goes_to(to) == "/users/@me/channels");
    }
    check("... and the log says so", g_log.find("a sign-in route") != std::string::npos);
    printf("%d/%d passed\n", total - bad, total);
    return bad != 0;
}
