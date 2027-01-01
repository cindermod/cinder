// core/http_refuse.h: encode_body()'s error in place of a request (run: sh test/http_refuse_test.sh).
#include "core/http_refuse.h"
#include <cstdio>
#include <vector>

static int failed = 0;
static void check(const char* what, bool ok) {
    printf("%s %s\n", ok ? "ok  " : "FAIL", what);
    failed += !ok;
}

int main() {
    using namespace http_refuse;
    // The end of encode_body() on 2.0.102170: the error with a text, then the good result.
    const std::vector<uint8_t> text_error = {0x48, 0x89, 0x46, 0x18, 0x0F, 0x11, 0x46, 0x08, 0x48, 0xC7, 0x06, 0x09, 0, 0, 0};
    const std::vector<uint8_t> good = {0x48, 0xC7, 0x06, 0xFF, 0xFF, 0xFF, 0xFF, 0x48, 0x89, 0xF0};
    auto code = [&](std::vector<std::vector<uint8_t>> parts) {
        std::vector<uint8_t> c(0x40, 0x90);
        for (const auto& p : parts) c.insert(c.end(), p.begin(), p.end());
        return c;
    };
    auto known = [](const std::vector<uint8_t>& c) { return has_text_error(c.data(), c.size()); };
    check("the error with a text is found", known(code({text_error, good})));
    check("... as the last thing in the code", known(code({good, text_error})));
    check("not there: not used", !known(code({good})));
    check("there twice: not used", !known(code({text_error, text_error})));
    auto other = text_error;
    other[11] = 8;
    check("another kind: not used", !known(code({other, good})));
    auto wide = text_error;
    wide[12] = 1;
    check("a kind that only ends the same: not used", !known(code({wide, good})));
    auto cut = code({text_error});
    cut.pop_back();
    check("cut off at the end of the code: not used (and not read past it)", !known(cut));
    check("no code", !has_text_error(nullptr, 0));

    int64_t out[13];
    for (auto& w : out) w = 0x1111;
    out[0] = -1;   // a good result
    make_error(out);
    check("the result is an error, not a request", out[0] == 9);
    check("... with an empty text that owns no memory", out[1] == 0 && out[2] == 1 && out[3] == 0);
    check("... and nothing else is touched", out[4] == 0x1111 && out[12] == 0x1111);
    printf("%s\n", failed ? "FAILED" : "all passed");
    return failed != 0;
}
