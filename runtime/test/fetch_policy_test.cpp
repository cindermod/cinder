#include "core/fetch.h"
#include <cassert>

int main() {
    for (int scenario : {0, 1, 2}) {
        FetchResult result;
        result.status = 200;
        result.most = 1;
        int reads = 0;
        fetch_read_body(result, [&](char* bytes, size_t, size_t& count) {
            if (++reads > 2) return false;
            if (reads == 2 && scenario == 1) return false;
            count = reads == 1 || scenario == 2 ? 1 : 0;
            bytes[0] = 'x';
            return true;
        });
        if (scenario == 0) assert(result.status == 200 && result.body == "x" && result.error.empty());
        else {
            assert(result.status == 0 && result.body.empty());
            assert(result.error == (scenario == 1 ? "response interrupted" : "response too large"));
        }
    }
    const std::string url = "https://example.invalid/";
    assert(fetch_can_follow("GET", url, {}, ""));
    assert(fetch_can_follow("HEAD", url, {}, ""));
    assert(!fetch_can_follow("POST", url, {}, ""));
    assert(!fetch_can_follow("GET", url, {}, "data"));
    assert(!fetch_can_follow("GET", "https://user@example.invalid/", {}, ""));
    for (auto k : {"Authorization", "cookie", "X-Custom"}) {
        assert(!fetch_can_follow("GET", url, {{k, "fixture"}}, ""));
    }
}
