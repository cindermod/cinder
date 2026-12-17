// Every inbound gateway dispatch, as JSON text, on its way into Phoenix's parser: counted and
// logged, offered to JS plugins (rewrite, then flux handlers) and MessageLogger. Portable; the
// parser hooks that call it are per system (core/vpcore.cpp, platform/mac/gateway_mac.cpp).
#include "core/gateway_events.h"
#include "core/js.h"
#include "plugins/messageLogger/logger.h"
#include <cstring>
#include <deque>
#include <mutex>
#include <string>
#include <unordered_map>

void vp_log(const char* fmt, ...);

namespace {
std::unordered_map<std::string, unsigned> g_event_counts;
std::mutex g_events_mu;
std::deque<std::string> g_kept;   // replacement frames, newest at the back
std::mutex g_kept_mu;
constexpr size_t kKeptFrames = 4096;

std::string event_name(const uint8_t* p, size_t len) {
    const char key[] = "\"t\":\"";
    size_t lim = len < 4096 ? len : 4096;
    const char* s = (const char*)p;
    for (size_t i = 0; i + sizeof(key) - 1 < lim; i++) {
        if (memcmp(s + i, key, sizeof(key) - 1) == 0) {
            size_t b = i + sizeof(key) - 1, e = b;
            while (e < lim && s[e] != '"' && e - b < 64) e++;
            return std::string(s + b, e - b);
        }
    }
    return "(no t)";
}

thread_local bool g_injecting = false;   // our own injected frame: already final

const std::string* on_frame(const uint8_t* ptr, size_t len) {
    if (g_injecting) return nullptr;   // our own frame: already in its final form
    std::string name = event_name(ptr, len);
    unsigned n;
    { std::lock_guard<std::mutex> lk(g_events_mu); n = ++g_event_counts[name]; }
    if (n <= 3 || (n & (n - 1)) == 0)  // first few, then powers of two
        vp_log("gateway: %s #%u (%zu bytes)", name.c_str(), n, len);
    std::string js = cinder_js_gateway_rewrite(name, ptr, len);
    if (!js.empty()) {
        ptr = (const uint8_t*)js.data(); len = js.size();
        name = event_name(ptr, len);
    }
    cinder_js_gateway_event(name, ptr, len);
    std::string repl = msglog_on_event(name, ptr, len);
    if (repl.empty()) repl = std::move(js);
    if (repl.empty()) return nullptr;
    vp_log("rewrite: %s -> %zu bytes", name.c_str(), repl.size());
    return cinder_gateway_keep(std::move(repl));
}
}  // namespace

std::string cinder_gateway_event_name(const uint8_t* p, size_t len) { return event_name(p, len); }
const std::string* cinder_gateway_frame(const uint8_t* ptr, size_t len) { return on_frame(ptr, len); }
void cinder_gateway_set_injecting(bool on) { g_injecting = on; }
const std::string* cinder_gateway_keep(std::string frame) {
    std::lock_guard<std::mutex> lk(g_kept_mu);
    g_kept.push_back(std::move(frame));
    if (g_kept.size() > kKeptFrames) g_kept.pop_front();   // deque keeps element addresses stable on push/pop at the ends
    return &g_kept.back();
}
