// core/notice_id.h: which ids noticeShow and noticeClear take.
// sh test/notice_id_test.sh (from runtime).
#include "core/notice_id.h"
#include <cstdio>
#include <limits>
#include <string>

static int bad = 0, all = 0;
static void check(const char* what, const std::string& got, const std::string& want) {
    all++;
    if (got == want) return;
    bad++;
    printf("FAIL %s\n    got  %s\n    want %s\n", what, got.c_str(), want.c_str());
}
static std::string id(bool number, double v) {
    uint64_t out = 77;
    return notice_id(number, v, &out) ? std::to_string(out) : "refused (" + std::to_string(out) + ")";
}

int main() {
    const double nan = std::numeric_limits<double>::quiet_NaN(), inf = std::numeric_limits<double>::infinity();
    check("the first", id(true, 1), "1");
    check("one of many", id(true, 123456), "123456");
    check("the last whole number a double holds exactly", id(true, 9007199254740991.0), "9007199254740991");
    check("one past it", id(true, 9007199254740992.0), "refused (77)");
    check("NaN (what a text id became)", id(true, nan), "refused (77)");
    check("0: notice_clear's \"the one that is up\"", id(true, 0), "refused (77)");
    check("below", id(true, -3), "refused (77)");
    check("a fraction", id(true, 2.5), "refused (77)");
    check("infinity", id(true, inf), "refused (77)");
    check("not a number in JavaScript, also when it reads as one", id(false, 5), "refused (77)");
    printf("%d/%d passed\n", all - bad, all);
    return bad ? 1 : 0;
}
