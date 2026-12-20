// core/json_head.h: the first n items of a JSON array (http.cpp cuts a doubled page back with it).
#include "core/json_head.h"
#include <cstdio>
#include <random>
#include "json.hpp"

// A random JSON value: strings with escapes, brackets, commas and non-ASCII; nested arrays/objects.
static nlohmann::json random_value(std::mt19937& rng, int depth) {
    static const char* bits[] = {"a", ",", "[", "]", "{", "}", "\"", "\\", ":", " ", "\n", "\u00e9", "x y"};
    switch (rng() % (depth > 3 ? 4 : 6)) {
    case 0: return (int)(rng() % 2000) - 1000;
    case 1: return rng() % 2 == 0;
    case 2: return nullptr;
    case 3: { std::string t; for (int k = rng() % 6; k > 0; k--) t += bits[rng() % 13]; return t; }
    case 4: { auto a = nlohmann::json::array(); for (int k = rng() % 4; k > 0; k--) a.push_back(random_value(rng, depth + 1)); return a; }
    default: { auto o = nlohmann::json::object(); for (int k = rng() % 4; k > 0; k--) o["k" + std::to_string(k)] = random_value(rng, depth + 1); return o; }
    }
}

static int bad = 0, total = 0;
static void check(const char* what, const std::string& in, size_t n, bool want_ok, const std::string& want = "", bool tail = false) {
    std::string out = "<untouched>";
    bool ok = tail ? json_array_tail(in, n, &out) : json_array_head(in, n, &out);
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
    // The whole body has to be one array: one cut short, or with something after it, stays as it is
    // (cutting it would hand Phoenix a valid-looking page from a broken body).
    check("cut short after the cut point: untouched", page, 50, false);
    check("cut short inside an item after the cut point: untouched", "[1,2,{\"a\":3", 1, false);
    check("an unterminated string after the cut point: untouched", "[1,2,\"abc", 1, false);
    check("something after the array: untouched", "[1,2,3]x", 1, false);
    check("a second array after it: untouched", "[1,2,3][4]", 1, false);
    check("trailing whitespace after it: still cut", "[1,2,3] \n", 1, true, "[1]");
    check("closed with a brace: untouched", "[1,2,3}", 1, false);
    check("a nested array left open: untouched", "[1,2,[3]", 1, false);
    // The tail: a page after a message, doubled, keeps the oldest (last) items.
    check("tail: the last 2", "[1,2,3,4]", 2, true, "[3,4]", true);
    check("tail: whitespace around items", "[ {\"id\":\"1\"} ,\n {\"id\":\"2\"} ]", 1, true, "[{\"id\":\"2\"}]", true);
    check("tail: nested values and strings with commas", "[{\"a\":[1,2]},\"x,]y\",{\"b\":{\"c\":\"]\"}}]", 2, true, "[\"x,]y\",{\"b\":{\"c\":\"]\"}}]", true);
    check("tail: exactly n: untouched", "[1,2]", 2, false, "", true);
    check("tail: cut short: untouched", "[1,2,3", 1, false, "", true);
    check("tail: something after: untouched", "[1,2,3]x", 1, false, "", true);
    {
        std::string want_tail = "[";
        for (int i = 50; i < 100; i++) {
            std::string m = "{\"id\":\"" + std::to_string(1000 - i) + "\",\"content\":\"hi, [there]\",\"embeds\":[]}";
            want_tail += (i > 50 ? "," : "") + m;
        }
        check("an after page doubled to 100: the oldest 50 (next to the anchor)", page + "]", 50, true, want_tail + "]", true);
    }
    // Fuzz against a real JSON parser: for random arrays, the cut parses to the first n items; for
    // every prefix of one (a body cut short), nothing is cut unless the prefix is still whole JSON.
    std::mt19937 rng(20261220);
    int wrong = 0, cuts = 0, prefixes = 0;
    for (int it = 0; it < 4000 && wrong < 5; it++) {
        auto arr = nlohmann::json::array();
        for (int k = rng() % 8; k > 0; k--) arr.push_back(random_value(rng, 0));
        std::string text = arr.dump(rng() % 3 == 0 ? 1 : -1);
        size_t n = rng() % 6;
        bool tail = rng() % 2;
        std::string out;
        bool ok = json_array_cut(text, n, tail, &out);
        bool want = n > 0 && arr.size() > n;
        if (ok != want) { wrong++; printf("    fuzz: %s n=%zu tail=%d cut=%d\n", text.c_str(), n, tail, ok); continue; }
        if (ok) {
            cuts++;
            auto got = nlohmann::json::parse(out, nullptr, false);
            auto first = tail ? arr.end() - n : arr.begin();
            if (got.is_discarded() || got != nlohmann::json(std::vector<nlohmann::json>(first, first + n))) {
                wrong++;
                printf("    fuzz: %s n=%zu tail=%d gave %s\n", text.c_str(), n, tail, out.c_str());
            }
        }
        if (it % 8 == 0 && text.size() > 1) {
            for (size_t len = 1; len < text.size(); len++) {
                std::string prefix = text.substr(0, len);
                prefixes++;
                if ((json_array_head(prefix, 1, &out) || json_array_tail(prefix, 1, &out)) && nlohmann::json::parse(prefix, nullptr, false).is_discarded()) {
                    wrong++;
                    printf("    fuzz: cut a broken body %s\n", prefix.c_str());
                    break;
                }
            }
        }
    }
    char what[120];
    snprintf(what, sizeof what, "fuzz: 4000 random arrays (%d cut, head and tail) and %d short bodies agree with a JSON parser", cuts, prefixes);
    total++;
    if (wrong) { bad++; printf("FAIL %s\n", what); } else printf("PASS %s\n", what);
    printf("\n%d/%d passed\n", total - bad, total);
    return bad ? 1 : 0;
}
