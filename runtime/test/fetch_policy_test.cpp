#include "core/fetch.h"
#include <cassert>

int main() {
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
