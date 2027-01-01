// NoMaskedUrlPaste's native side (plugins/noMaskedUrlPaste/native.cpp) on Linux, without Phoenix.
//   sh test/nomaskedurlpaste_native_test.sh   (from runtime/; Linux)
#include "test/plugin_native.h"

struct Text { int64_t cap; const char* ptr; size_t len; };
static const char* g_given[2];
static void* masked(void* out, const char* sel, size_t, const char* pasted, size_t len) {
    g_given[0] = sel, g_given[1] = pasted;
    *(Text*)out = {4, pasted, len};
    return out;
}

int main() {
    g_plugin = "NoMaskedUrlPaste";
    start({{"masked_link_paste", (void*)&masked}});
    auto* h = hooked(&masked);
    CHECK(h);
    if (!h) return finish();
    const char *sel = "words", *url = "https://example.com";
    Text out{1, nullptr, 2};
    CHECK(h(&out, sel, 5, url, 19) == &out && out.cap == -1);   // None: "not a link"
    g_enabled = false;
    CHECK(h(&out, sel, 5, url, 19) == &out && out.cap == 4 && out.len == 19 && g_given[0] == sel && g_given[1] == url);
    return finish();
}
