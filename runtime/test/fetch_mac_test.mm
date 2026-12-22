// platform/mac/fetch_mac.mm without a network: which redirects its session follows, and its lowest TLS
// version. Built and run by test/fetch_mac_test.sh. With addresses as arguments it prints what each one
// answers instead.
#include "../platform/mac/fetch_mac.mm"
#include <cstdio>

static int g_checks = 0, g_failed = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_failed++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

static bool follows(NSString* from, NSString* to) {
    NSHTTPURLResponse* r = [[NSHTTPURLResponse alloc] initWithURL:[NSURL URLWithString:from] statusCode:302 HTTPVersion:@"HTTP/1.1"
                                                     headerFields:@{@"Location": to}];
    NSURLSession* s = [NSURLSession sessionWithConfiguration:fetch_configuration()];
    NSURLSessionTask* t = [s dataTaskWithURL:[NSURL URLWithString:from]];      // (never started)
    __block bool called = false, followed = false;
    [[CinderLimitRedirects new] URLSession:s task:t willPerformHTTPRedirection:r
                                newRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:to]]
                         completionHandler:^(NSURLRequest* q) { called = true; followed = q != nil; }];
    CHECK(called);
    [s invalidateAndCancel];
    return followed;
}

int main(int argc, char** argv) {
    @autoreleasepool {
        for (int i = 1; i < argc; i++) {
            dispatch_semaphore_t done = dispatch_semaphore_create(0);
            const char* url = argv[i];
            cinder_fetch("GET", url, {}, "", [=](FetchResult r) {
                printf("%s: %d %s, %zu bytes\n", url, r.status, r.error.c_str(), r.body.size());
                dispatch_semaphore_signal(done);
            });
            dispatch_semaphore_wait(done, DISPATCH_TIME_FOREVER);
        }
        if (argc > 1) return 0;
        CHECK(follows(@"https://example.com/a", @"https://example.org/b"));
        CHECK(!follows(@"https://example.com/a", @"http://example.com/b"));
        CHECK(!follows(@"HTTPS://example.com/a", @"HTTP://example.com/b"));
        CHECK(follows(@"http://example.com/a", @"https://example.com/b"));
        CHECK(follows(@"http://example.com/a", @"http://example.com/b"));      // as before
        CHECK(!follows(@"https://example.com/a", @"ftp://example.com/b"));
        CHECK(!follows(@"http://example.com/a", @"file:///etc/hosts"));
        CHECK(fetch_configuration().TLSMinimumSupportedProtocolVersion == tls_protocol_version_TLSv12);
        printf("fetch_mac_test: %d/%d passed\n", g_checks - g_failed, g_checks);
        return g_failed ? 1 : 0;
    }
}
