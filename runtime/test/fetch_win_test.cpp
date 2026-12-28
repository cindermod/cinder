// core/fetch.cpp (WinHTTP) against a local server: what a request asks of WinHTTP, and what happens
// where a Windows refuses it. Built and run by test/fetch_win_test.cmd. With addresses as arguments it
// prints what each one answers instead.
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <winhttp.h>
#include <atomic>
#include <cstdarg>
#include <cstdio>
#include <future>
#include <map>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

static std::map<DWORD, DWORD> g_set;                        // option -> the value WinHTTP has now
static bool g_no_tls13, g_no_tls, g_no_policy, g_no_disable;  // what this "Windows" refuses
static BOOL test_set_option(HINTERNET h, DWORD option, void* value, DWORD size) {
    DWORD v = size == sizeof(DWORD) ? *(DWORD*)value : 0;
    if ((option == WINHTTP_OPTION_SECURE_PROTOCOLS && (g_no_tls || (g_no_tls13 && (v & WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_3)))) ||
        (option == WINHTTP_OPTION_REDIRECT_POLICY && g_no_policy) || (option == WINHTTP_OPTION_DISABLE_FEATURE && g_no_disable)) {
        SetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    if (!WinHttpSetOption(h, option, value, size)) return FALSE;
    g_set[option] = v;
    return TRUE;
}
static std::mutex g_log_lock;
static std::vector<std::string> g_log;
void vp_log(const char* fmt, ...) {     // core/vpcore.cpp's
    char line[512];
    va_list a;
    va_start(a, fmt);
    vsnprintf(line, sizeof(line), fmt, a);
    va_end(a);
    std::lock_guard<std::mutex> l(g_log_lock);
    g_log.push_back(line);
}
#define WinHttpSetOption test_set_option
#include "../core/fetch.cpp"
#undef WinHttpSetOption

static int g_checks = 0, g_failed = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_failed++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

static std::atomic<int> g_hits{0};
static std::atomic<int> g_hello{0};     // what a TLS client offered: 1 = it asked for TLS, 2 = 1.3 too, 4 = 1.0 or 1.1 too

static int read_hello(const std::string& in) {     // its list of versions (extension 43): 00 2b, length, count, versions
    int out = 1;
    for (size_t i = 0; i + 5 < in.size(); i++) {
        size_t n = (unsigned char)in[i + 4];
        if (in[i] || in[i + 1] != 0x2b || in[i + 2] || (unsigned char)in[i + 3] != n + 1 || n % 2 || i + 5 + n > in.size()) continue;
        for (size_t k = i + 5; k < i + 5 + n; k += 2)
            if (in[k] == 3) out |= in[k + 1] == 4 ? 2 : in[k + 1] < 3 ? 4 : 0;
    }
    return out;
}
static void serve(SOCKET l) {      // /redirect answers 302 to /final, everything else "final"
    for (SOCKET s; (s = accept(l, nullptr, nullptr)) != INVALID_SOCKET; closesocket(s)) {
        std::string in;
        char buf[2048];
        for (int n; in.find("\r\n\r\n") == std::string::npos && (in.empty() || in[0] != 0x16) && (n = recv(s, buf, sizeof(buf), 0)) > 0;) in.append(buf, n);
        g_hits++;
        if (!in.empty() && in[0] == 0x16) {     // a TLS hello: noted and hung up on
            g_hello = read_hello(in);
            continue;
        }
        std::string out = in.find(" /redirect ") != std::string::npos
            ? "HTTP/1.1 302 Found\r\nLocation: /final\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            : "HTTP/1.1 200 OK\r\nContent-Length: 5\r\nConnection: close\r\n\r\nfinal";
        send(s, out.data(), (int)out.size(), 0);
        shutdown(s, SD_SEND);
    }
}
static FetchResult get(const std::string& url, bool follow = true, const char* method = "GET") {
    g_set.clear();
    g_hits = 0;
    std::promise<FetchResult> p;
    (follow ? cinder_fetch : cinder_fetch_no_redirect)(method, url, {}, "", [&](FetchResult r) { p.set_value(std::move(r)); });
    return p.get_future().get();
}

// The same request twice more, then: this refusal is in the log once, without the address.
static bool logged_once(const std::string& url, const char* what) {
    get(url);
    get(url);
    std::lock_guard<std::mutex> l(g_log_lock);
    bool ok = g_log.size() == 1 && g_log[0].find(what) != std::string::npos && g_log[0].find("127.0.0.1") == std::string::npos &&
              g_log[0].find("http:") == std::string::npos;
    if (!ok) for (auto& s : g_log) printf("logged: %s\n", s.c_str());
    g_log.clear();
    return ok;
}

int main(int argc, char** argv) {
    if (argc > 1) {
        for (int i = 1; i < argc; i++) {
            FetchResult r = get(argv[i]);
            printf("%s: %d %s, %zu bytes\n", argv[i], r.status, r.error.c_str(), r.body.size());
        }
        return 0;
    }
    WSADATA w;
    if (WSAStartup(MAKEWORD(2, 2), &w)) return 2;
    SOCKET l = socket(AF_INET, SOCK_STREAM, 0);
    sockaddr_in a{};
    a.sin_family = AF_INET;
    a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    int len = sizeof(a);
    if (bind(l, (sockaddr*)&a, len) || listen(l, 8) || getsockname(l, (sockaddr*)&a, &len)) return 2;
    std::thread(serve, l).detach();
    std::string base = "http://127.0.0.1:" + std::to_string(ntohs(a.sin_port));
    const DWORD tls12 = WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_2, tls13 = WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_3;

    // From http a redirect to http is followed; the policy is about https.
    FetchResult r = get(base + "/redirect");
    CHECK(r.status == 200 && r.body == "final" && g_hits == 2);
    CHECK(g_set[WINHTTP_OPTION_REDIRECT_POLICY] == WINHTTP_OPTION_REDIRECT_POLICY_DISALLOW_HTTPS_TO_HTTP);
    CHECK((g_set[WINHTTP_OPTION_SECURE_PROTOCOLS] & ~tls13) == tls12);
    CHECK(!g_set.count(WINHTTP_OPTION_DISABLE_FEATURE));
    // A limit of its own: up to it, and no further.
    for (size_t most : {5, 4}) {
        std::promise<FetchResult> p;
        cinder_fetch_limited(base + "/final", most, [&](FetchResult f) { p.set_value(std::move(f)); });
        const FetchResult f = p.get_future().get();
        CHECK(most == 5 ? f.status == 200 && f.body == "final" : f.status == 0 && f.error == "response too large");
    }
    // Asked not to, or not a request that may be sent on: the 302 itself.
    r = get(base + "/redirect", false);
    CHECK(r.status == 302 && g_hits == 1);
    r = get(base + "/redirect", true, "POST");
    CHECK(r.status == 302 && g_hits == 1);

    g_no_tls13 = true;
    r = get(base + "/final");
    CHECK(r.status == 200 && g_set[WINHTTP_OPTION_SECURE_PROTOCOLS] == tls12);
    g_no_tls13 = false;
    // The same on the wire.
    std::string tls = "https" + base.substr(4) + "/";
    r = get(tls);
    CHECK(r.status == 0 && (g_hello & 1) && !(g_hello & 4));
    g_no_tls13 = true;
    g_hello = 0;
    r = get(tls);
    CHECK(r.status == 0 && g_hello == 1);
    g_no_tls13 = false;
    CHECK(g_log.empty());   // (nothing was refused for good so far)
    g_no_tls = true;        // not sent at all
    r = get(base + "/final");
    CHECK(r.status == 0 && !r.error.empty() && g_hits == 0);
    CHECK(logged_once(base + "/final", "TLS 1.2"));
    g_no_tls = false;
    g_no_policy = true;     // no redirect is followed
    r = get(base + "/redirect");
    CHECK(r.status == 302 && g_hits == 1);
    CHECK(logged_once(base + "/redirect", "limit redirects"));
    g_no_disable = true;    // nor sent where that can't be switched off
    r = get(base + "/redirect");
    CHECK(r.status == 0 && !r.error.empty() && g_hits == 0);
    CHECK(logged_once(base + "/redirect", "switch redirects off"));

    printf("fetch_win_test: %d/%d passed\n", g_checks - g_failed, g_checks);
    fflush(stdout);
    _exit(g_failed ? 1 : 0);
}
