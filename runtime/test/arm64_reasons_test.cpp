// core/arm64_reasons.h: the cards' reasons on Windows ARM64, from a describe() a user's plugin file may have changed.
// Linux: sh test/arm64_reasons_test.sh. Windows: test\arm64_reasons_test.cmd
#include "core/arm64_reasons.h"
#include <cstdio>
#include <map>
#include <string>

static int bad = 0;
static void check(const char* name, bool ok) { printf("%s  %s\n", ok ? "ok  " : "FAIL", name); bad += !ok; }

// name -> why ("-": it can run), and how many were left out
static std::map<std::string, std::string> run(const char* describe, size_t* left_out = nullptr) {
    std::map<std::string, std::string> got;
    const nlohmann::json list = nlohmann::json::parse(describe, nullptr, false);
    const size_t n = arm64_reasons::each(list, [&](const std::string& name, const std::string* why) { got[name] = why ? *why : "-"; });
    if (left_out) *left_out = n;
    return got;
}

int main() {
    size_t n = 0;
    check("describe returns [1]: left out, nothing thrown", run("[1]", &n).empty() && n == 1);
    check("a list of other things", run(R"([null, "a", [], true, 2.5])", &n).empty() && n == 5);
    check("a name that is no text", run(R"([{"name": 3}, {"name": {"x": 1}}])", &n).empty() && n == 2);
    check("unusable that is no boolean", run(R"([{"name": "a", "unusable": "yes"}])", &n).empty() && n == 1);
    check("no name", run(R"([{"unusable": true}])", &n).empty() && n == 1);
    check("not a list at all", run(R"({"name": "a"})", &n).empty() && n == 0 && run("not json", &n).empty() && n == 0);

    auto got = run(R"([{"name": "ok"}, 1, {"name": "off", "unusable": true, "notes": ["one", 2, "two"]},
                       {"name": "bare", "unusable": true}, {"name": "odd notes", "unusable": true, "notes": "x"}])", &n);
    check("one bad entry, the others go on", n == 1 && got.size() == 4);
    check("one that can run", got["ok"] == "-");
    check("its notes, text only", got["off"] == "one\ntwo");
    check("no notes: the default", got["bare"] == arm64_reasons::kNotYet && got["odd notes"] == arm64_reasons::kNotYet);
    return bad;
}
