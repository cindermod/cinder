// The Discord ids of a plugin's authors (core/plugin_authors.h). Run from runtime/: sh test/plugin_authors_test.sh, or
// test\plugin_authors_test.cmd.
#include <cstdio>
#include "core/plugin_authors.h"

static int g_failed = 0, g_count = 0;
static void check(const char* what, bool ok) {
    g_count++;
    if (!ok) { g_failed++; printf("FAIL %s\n", what); }
}

int main() {
    using nlohmann::json;
    using Ids = std::vector<uint64_t>;
    const uint64_t alice = 100000000000000001ull;
    check("an id", parse_author_id("100000000000000001") == alice);
    check("17 digits and the largest number that fits", parse_author_id("10000000000000001") == 10000000000000001ull && parse_author_id("18446744073709551615") == UINT64_MAX);
    for (const char* bad : {"", "0", "123", "1000000000000001", "18446744073709551616", "99999999999999999999", "100000000000000000001", "00000000000000000001",
                            "-10000000000000001", "+10000000000000001", " 10000000000000001", "10000000000000001 ", "10000000000000001n", "1e0000000000000001", "10000000000000001/../x"})
        check(bad, parse_author_id(bad) == 0);

    auto read = [](const char* text, size_t count) { return read_author_ids(json::parse(text), count); };
    check("each author's own", read(R"({"authorIds": ["", "100000000000000001"]})", 2) == Ids{0, alice});
    check("none given", read("{}", 2) == Ids{0, 0});
    check("no authors", read(R"({"authorIds": ["100000000000000001"]})", 0).empty());
    check("another number of ids than authors: none", read(R"({"authorIds": ["100000000000000001"]})", 2) == Ids{0, 0} && read(R"({"authorIds": ["100000000000000001", ""]})", 1) == Ids{0});
    check("one of another type is none, the others stay", read(R"({"authorIds": [100000000000000001, null, {}, "100000000000000001"]})", 4) == Ids{0, 0, 0, alice});
    check("a list of another type is none", read(R"({"authorIds": "100000000000000001"})", 1) == Ids{0} && read(R"({"authorIds": {"0": "1"}})", 1) == Ids{0} && read("[]", 1) == Ids{0});
    printf("%d/%d passed\n", g_count - g_failed, g_count);
    return g_failed != 0;
}
