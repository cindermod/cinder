// core/json_head.h: the first n items of a JSON array (http.cpp cuts a doubled page back with it).
#include "core/json_head.h"
#include <cstdio>

static int bad = 0, total = 0;
static void check(const char* what, const std::string& in, size_t n, bool want_ok, const std::string& want = "") {
    std::string out = "<untouched>";
    bool ok = json_array_head(in, n, &out);
    total++;
    if (ok != want_ok || (ok && out != want) || (!ok && out != "<untouched>")) {
        bad++;
        printf("FAIL %s\n    got %d %s\n", what, ok, out.c_str());
    } else printf("PASS %s\n", what);
}

int main() {
    check("cut to 2", "[1,2,3,4]", 2, true, "[1,2]");
    check("exactly n: untouched", "[1,2]", 2, false);
    check("fewer than n: untouched", "[1]", 2, false);
    check("empty: untouched", "[]", 2, false);
    check("  empty with spaces", " [ ] ", 1, false);
    check("not an array", "{\"a\":[1,2,3]}", 1, false);
    check("objects with nested arrays and commas", "[{\"a\":[1,2],\"b\":{\"c\":3}},{\"d\":4},{\"e\":5}]", 2, true, "[{\"a\":[1,2],\"b\":{\"c\":3}},{\"d\":4}]");
    check("commas, brackets and escaped quotes in strings",
          "[{\"content\":\"a, ] } [ \\\"q\\\", \\\\\"},{\"content\":\"x\"}]", 1, true, "[{\"content\":\"a, ] } [ \\\"q\\\", \\\\\"}]");
    check("whitespace around items", "[ {\"id\":\"1\"} ,\n {\"id\":\"2\"} ]", 1, true, "[ {\"id\":\"1\"}]");
    check("unterminated string: untouched", "[\"abc,\"def", 1, false);
    check("unterminated array: untouched", "[1,2", 5, false);
    check("n=0 never cuts to nothing", "[1,2]", 0, false);
    // 100 messages cut to 50: Discord's page doubled by NoBlockedMessages.
    std::string page = "[", want = "[";
    for (int i = 0; i < 100; i++) {
        std::string m = "{\"id\":\"" + std::to_string(1000 - i) + "\",\"content\":\"hi, [there]\",\"embeds\":[]}";
        page += (i ? "," : "") + m;
        if (i < 50) want += (i ? "," : "") + m;
    }
    check("a doubled messages page back to 50", page + "]", 50, true, want + "]");
    printf("\n%d/%d passed\n", total - bad, total);
    return bad ? 1 : 0;
}
