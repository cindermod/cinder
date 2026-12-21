#include "core/plugins.h"
#include <cassert>
#include <string>

// This standalone test has no host logger.
void vp_log(const char*, ...) {}

int main() {
    using json = nlohmann::json;
    const auto* helper = cinder_native_helper("ByteCount", "utf8Size");
    assert(helper && helper->portable);
    assert(helper->fn(json::array({""})) == 0);
    assert(helper->fn(json::array({"hi"})) == 2);
    assert(helper->fn(json::array({"\xc3\xa9"})) == 2);
    assert(helper->fn(json::array({"\xe6\xb0\xb4"})) == 3);
    assert(helper->fn(json::array({"\xf0\x9f\x91\x8b"})) == 4);
    assert(helper->fn(json::array({42})).is_null());
    assert(helper->fn(json::array()).is_null());
}
