// The fetch worker (platform/linux/os.cpp's libcurl one) against a local server, without Phoenix:
// redirects followed by default, returned as they are with cinder_fetch_no_redirect, a request that
// goes on as long as something moves, and the
// link schemes __native.openUrl accepts (core/link_schemes.h). Then with test/fake_libcurl.cpp in
// libcurl's place, which refuses options as other versions do. Built and run by test/fetch_test.sh
// (Linux), which starts the server.
#include <future>
#include <chrono>
#include <condition_variable>
#include <cstdarg>
#include <cstdio>
#include <cstdlib>
#include <mutex>
#include <string>
#include <utility>
#include <vector>
#include "core/fetch.h"
#include "core/link_schemes.h"
#include "core/log.h"

static std::mutex g_log_lock;
static std::vector<std::string> g_log;
void vp_log(const char* fmt, ...) {   // core/vpcore.cpp's log
    char line[512];
    va_list a;
    va_start(a, fmt);
    vsnprintf(line, sizeof(line), fmt, a);
    va_end(a);
    std::lock_guard<std::mutex> l(g_log_lock);
    g_log.push_back(line);
}

extern int cinder_fetch_stall_s;   // platform/linux/os.cpp

static int g_checks = 0, g_failed = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_failed++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

static FetchResult wait(void (*fn)(std::string, std::string, std::vector<std::pair<std::string, std::string>>, std::string, std::function<void(FetchResult)>),
                        const std::string& method, const std::string& url, const std::string& body = "") {
    std::mutex m;
    std::condition_variable cv;
    bool done = false;
    FetchResult out;
    fn(method, url, {}, body, [&](FetchResult r) {
        std::lock_guard<std::mutex> l(m);
        out = std::move(r);
        done = true;
        cv.notify_one();
    });
    std::unique_lock<std::mutex> l(m);
    cv.wait(l, [&] { return done; });
    return out;
}
static bool has(const std::string& s, const std::string& part) { return s.find(part) != std::string::npos; }

// With the fake libcurl: which options a request goes out with, or that it doesn't go out. The fake
// answers with what was set.
static int options(const std::string& refuses) {
    auto get = [](auto fn, const char* method = "GET") { return wait(fn, method, "https://example.invalid/"); };
    FetchResult a = get(cinder_fetch), b = get(cinder_fetch_no_redirect), c = get(cinder_fetch, "POST");
    if (refuses == "nothing" || refuses == "names") {
        std::string by = refuses == "names" ? "bits" : "names";
        CHECK(a.body == "tls>=1.2 allowed:http,https/" + by + " redirects:https/" + by + "/10");
        CHECK(b.body == "tls>=1.2 allowed:http,https/" + by + " redirects:none");
        CHECK(c.body == b.body);
    } else if (refuses == "redirect limits") {
        CHECK(a.status == 200 && a.body == "tls>=1.2 allowed:http,https/names redirects:none");
        CHECK(b.body == a.body && c.body == a.body);
    } else {   // "limits", "tls", "body", "hops": no request at all
        for (auto* r : {&a, &b, &c}) CHECK(r->status == 0 && r->body.empty() && has(r->error, "libcurl refused option"));
    }
    // Three requests, but each refusal is in the log once, and never with the address.
    std::lock_guard<std::mutex> l(g_log_lock);
    size_t limit = 0, option = 0;
    for (auto& s : g_log) {
        limit += has(s, "can't limit redirects");
        option += has(s, "libcurl refused option");
        CHECK(!has(s, "example") && !has(s, "://"));
    }
    CHECK(limit == (refuses == "redirect limits" || refuses == "limits"));
    CHECK(option == (refuses == "limits" || refuses == "tls" || refuses == "body" || refuses == "hops"));
    CHECK(g_log.size() == limit + option);
    printf("libcurl that refuses %s: %d/%d passed\n", refuses.c_str(), g_checks - g_failed, g_checks);
    return g_failed ? 1 : 0;
}

// The real libcurl behind the fake one, against the server.
static int through(const std::string& refuses, const std::string& base) {
    FetchResult a = wait(cinder_fetch, "GET", base + "/redirect"), b = wait(cinder_fetch, "GET", base + "/final");
    if (refuses == "redirect limits") CHECK(a.status == 302 && a.body.empty());   // as with cinder_fetch_no_redirect
    else CHECK(a.status == 0 && has(a.error, "protocol"));
    CHECK(b.status == 200 && b.body == "final");
    printf("real libcurl, refusing %s: %d/%d passed\n", refuses.c_str(), g_checks - g_failed, g_checks);
    return g_failed ? 1 : 0;
}

int main(int argc, char** argv) {
    if (argc < 2) { printf("usage: fetch_test <port>\n"); return 2; }
    std::string base = std::string("http://127.0.0.1:") + argv[1];
    if (const char* refuses = getenv("FAKE_CURL_REFUSES")) return getenv("FAKE_CURL_REAL") ? through(refuses, base) : options(refuses);

    // default: followed, and only to https (limit_protocols), so this http redirect
    // is an error rather than the 302
    FetchResult a = wait(cinder_fetch, "GET", base + "/redirect");
    CHECK(a.status == 0 && has(a.error, "protocol"));
    FetchResult a2 = wait(cinder_fetch, "GET", base + "/final");
    CHECK(a2.status == 200 && a2.body == "final");
    // a limit of its own: up to it, and no further
    for (size_t most : {5, 4}) {
        std::promise<FetchResult> p;
        cinder_fetch_limited(base + "/final", most, [&](FetchResult f) { p.set_value(std::move(f)); });
        const FetchResult f = p.get_future().get();
        CHECK(most == 5 ? f.status == 200 && f.body == "final" : f.status == 0 && f.error == "response too large");
    }
    // manual: the 302 with its Location, nothing fetched after it
    FetchResult b = wait(cinder_fetch_no_redirect, "HEAD", base + "/redirect");
    CHECK(b.status == 302);
    CHECK(has(b.headers, "Location: /final") || has(b.headers, "location: /final"));
    FetchResult c = wait(cinder_fetch_no_redirect, "GET", base + "/final");
    CHECK(c.status == 200 && c.body == "final");
    // no body: says so, and doesn't call it a form
    CHECK(wait(cinder_fetch, "PUT", base + "/").body == "0 None");
    {
        std::mutex m;
        std::condition_variable cv;
        std::string got;
        cinder_fetch("PUT", base + "/", {{"content-Type", "text/x-made-up"}}, "", [&](FetchResult r) {
            std::lock_guard<std::mutex> l(m);
            got = r.body + ".";
            cv.notify_one();
        });
        std::unique_lock<std::mutex> l(m);
        cv.wait(l, [&] { return !got.empty(); });
        CHECK(got == "0 text/x-made-up.");
    }
    // no server: an error, not a hang
    FetchResult d = wait(cinder_fetch_no_redirect, "HEAD", "http://127.0.0.1:1/");
    CHECK(d.status == 0 && !d.error.empty());

    // A request ends when nothing moves any more, not after a time in all (this limit: 2 s, /slow: 4 s).
    CHECK(cinder_fetch_stall_s == 60);
    cinder_fetch_stall_s = 2;
    auto seconds = [t = std::chrono::steady_clock::now()]() mutable {
        auto was = std::exchange(t, std::chrono::steady_clock::now());
        return std::chrono::duration<double>(t - was).count();
    };
    const std::string file(16 << 20, 'f');
    FetchResult down = wait(cinder_fetch, "GET", base + "/slow");
    CHECK(down.status == 200 && down.body.size() == 40 && seconds() > 3);
    FetchResult up = wait(cinder_fetch, "POST", base + "/slow", file);
    CHECK(up.status == 200 && up.body == std::to_string(file.size()) && seconds() > 3);
    for (auto* method : {"GET", "POST"}) {
        FetchResult stuck = wait(cinder_fetch, method, base + "/stuck", *method == 'P' ? file : "");
        CHECK(stuck.status == 0 && stuck.error == "timed out");
        double took = seconds();
        CHECK(took >= 2 && took < 40);   // (libcurl takes the average of the last seconds: 2 to 9 s, longer on a busy machine)
        printf("%s /stuck ended after %.1f s\n", method, took);
    }

    // __native.openUrl / plugin replacement links
    CHECK(cinder_allowed_link("https://example.com/"));
    CHECK(cinder_allowed_link("HTTP://example.com/"));
    CHECK(cinder_allowed_link("spotify://track/abc"));
    CHECK(cinder_allowed_link("steam://openurl/https://store.steampowered.com/"));
    CHECK(cinder_allowed_link("com.epicgames.launcher://store/x"));
    CHECK(cinder_allowed_link("tidal://track/1") && cinder_allowed_link("itunes://music.apple.com/us/album/x"));
    CHECK(!cinder_allowed_link("spotify:"));                  // scheme alone
    CHECK(!cinder_allowed_link("file:///etc/passwd"));
    CHECK(!cinder_allowed_link("ms-msdt:/id x"));
    CHECK(!cinder_allowed_link("search-ms:query=x"));
    CHECK(!cinder_allowed_link("javascript:alert(1)"));
    CHECK(!cinder_allowed_link("https://a.com/\"x"));         // quote
    CHECK(!cinder_allowed_link("https://a.com/\nx"));         // control char

    printf("%d/%d passed\n", g_checks - g_failed, g_checks);
    return g_failed ? 1 : 0;
}
