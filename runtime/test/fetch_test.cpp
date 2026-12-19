// The fetch worker (platform/linux/os.cpp's libcurl one) against a local server, without Phoenix:
// redirects followed by default, returned as they are with cinder_fetch_no_redirect, and the
// link schemes __native.openUrl accepts (core/link_schemes.h). Built and run by
// test/fetch_test.sh (Linux), which starts the server.
#include <condition_variable>
#include <cstdio>
#include <mutex>
#include <string>
#include "core/fetch.h"
#include "core/link_schemes.h"
#include "core/log.h"

void vp_log(const char*, ...) {}   // core/vpcore.cpp's log

static int g_checks = 0, g_failed = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_failed++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

static FetchResult wait(void (*fn)(std::string, std::string, std::vector<std::pair<std::string, std::string>>, std::string, std::function<void(FetchResult)>),
                        const std::string& method, const std::string& url) {
    std::mutex m;
    std::condition_variable cv;
    bool done = false;
    FetchResult out;
    fn(method, url, {}, "", [&](FetchResult r) {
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

int main(int argc, char** argv) {
    if (argc < 2) { printf("usage: fetch_test <port>\n"); return 2; }
    std::string base = std::string("http://127.0.0.1:") + argv[1];

    // default: followed, and only to https (CURLOPT_REDIR_PROTOCOLS_STR), so this http redirect
    // is an error rather than the 302
    FetchResult a = wait(cinder_fetch, "GET", base + "/redirect");
    CHECK(a.status == 0 && has(a.error, "protocol"));
    FetchResult a2 = wait(cinder_fetch, "GET", base + "/final");
    CHECK(a2.status == 200 && a2.body == "final");
    // manual: the 302 with its Location, nothing fetched after it
    FetchResult b = wait(cinder_fetch_no_redirect, "HEAD", base + "/redirect");
    CHECK(b.status == 302);
    CHECK(has(b.headers, "Location: /final") || has(b.headers, "location: /final"));
    FetchResult c = wait(cinder_fetch_no_redirect, "GET", base + "/final");
    CHECK(c.status == 200 && c.body == "final");
    // no server: an error, not a hang
    FetchResult d = wait(cinder_fetch_no_redirect, "HEAD", "http://127.0.0.1:1/");
    CHECK(d.status == 0 && !d.error.empty());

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
