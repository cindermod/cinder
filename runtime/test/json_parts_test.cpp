// core/json_parts.h: new values put into a JSON text, the rest untouched, compared with nlohmann::json on random texts.
// Run: sh test/json_parts_test.sh
#include <cstdio>
#include <random>
#include "core/json_parts.h"
using nlohmann::json;

static int bad = 0;
static void check(const char* what, bool pass) { std::printf("%s %s\n", pass ? "ok  " : "FAIL", what); bad += !pass; }
static std::string put(std::string_view text, std::string_view parts) {
    std::string out;
    return json_parts::put(text, parts, &out) ? out : out.empty() ? "(no)" : "(no, but it left " + out + ")";
}

int main() {
    const char* t = R"({ "t":"READY", "d" : {"user":{"id":"1","n":1.0},"guilds":[{"id":"a","channels":[1,{"x":[]},"]}"]}, {"id":"b"}],"e":{},"f":[] } ,"s":2})";
    check("one value, the rest as it was, its spaces too", put(t, R"([["d","user"],{"id":"1"}])")
        == R"({ "t":"READY", "d" : {"user":{"id":"1"},"guilds":[{"id":"a","channels":[1,{"x":[]},"]}"]}, {"id":"b"}],"e":{},"f":[] } ,"s":2})");
    check("several, in any order, in arrays too", put(t, R"([["s"],3,["d","guilds",1,"id"],"c",["d","guilds",0,"channels",1],null,["d","guilds",0,"channels",2],"x,]"])")
        == R"({ "t":"READY", "d" : {"user":{"id":"1","n":1.0},"guilds":[{"id":"a","channels":[1,null,"x,]"]}, {"id":"c"}],"e":{},"f":[] } ,"s":3})");
    check("a part inside another one: the outer value has it", put(R"({"a":{"b":1}})", R"([["a","b"],2,["a"],{"b":2,"c":3}])") == R"({"a":{"b":2,"c":3}})");
    check("a name written with \\u", put(R"({"a":1})", R"([["a"],2])") == R"({"a":2})");
    for (const char* parts : {R"([["x"],1])", R"([["d","guilds",2],1])", R"([["d","guilds","id"],1])", R"([["d","e","x"],1])", R"([["d","f",0],1])", R"([["s","x"],1])", R"([["s"]])", R"([[],1])", "[]", "", R"([["s"],)", R"([["s"],1]x)"})
        check((std::string("no place, or not clear: ") + parts).c_str(), put(t, parts) == "(no)");
    check("a name twice", put(R"({"a":1,"a":2})", R"([["a"],3])") == "(no)");
    check("a text cut short", put(R"({"a":1,"b":[1,2)", R"([["a"],3])") == "(no)");
    check("something after it", put(R"({"a":1}})", R"([["a"],3])") == "(no)");

    std::mt19937 rnd(5);
    auto dice = [&](int n) { return (int)(rnd() % n); };
    auto make = [&](auto& self, int depth) -> json {
        const int k = dice(depth ? 8 : 4);
        if (k == 0) return dice(1000);
        if (k == 1) return std::string(dice(2) ? "\"}],\\" : "caf\xc3\xa9\n");
        if (k == 2) return nullptr;
        if (k == 3) return dice(2) == 1;
        json j = k < 6 ? json::object() : json::array();
        for (int i = dice(6); i-- > 0;) k < 6 ? void(j[std::string(1, (char)('a' + dice(8))) + (dice(9) ? "" : "\"")] = self(self, depth - 1)) : j.push_back(self(self, depth - 1));
        return j;
    };
    int same = 0, all = 0;
    for (int run = 0; run < 20000; run++) {
        json j = json::object();
        j["a"] = make(make, 4); j["b"] = make(make, 4); j["c"] = make(make, 4);
        const std::string text = j.dump(run % 3 ? -1 : 1);
        std::string parts;
        for (int n = 1 + dice(4); n-- > 0;) {   // a walk to a random place that is there
            json* at = &j;
            json path = json::array();
            for (int steps = 1 + dice(5); steps-- > 0 && at->is_structured() && !at->empty();) {
                const int k = dice((int)at->size());
                if (at->is_array()) { path.push_back(k); at = &(*at)[k]; }
                else { auto it = at->begin(); std::advance(it, k); path.push_back(it.key()); at = &it.value(); }
            }
            const json value = make(make, 2);
            *at = value;
            parts = parts.empty() ? "[" + path.dump() + "," + value.dump() + "]" : parts.substr(0, parts.size() - 1) + "," + path.dump() + "," + value.dump() + "]";
        }
        // (a later one may have replaced what an earlier one is in, or changed something inside it: give the values as they are now, as cinder.js does)
        json list = json::parse(parts), now = json::array();
        bool there = true;
        for (size_t i = 0; i < list.size(); i += 2) {
            json* at = &j;
            for (const json& step : list[i]) {
                if (step.is_number() ? !at->is_array() || step.get<size_t>() >= at->size() : !at->is_object() || !at->contains(step.get<std::string>())) { there = false; break; }
                at = step.is_number() ? &(*at)[step.get<size_t>()] : &(*at)[step.get<std::string>()];
            }
            if (!there) break;
            now.push_back(list[i]); now.push_back(*at);
        }
        if (!there) continue;
        all++;
        std::string out;
        // A place inside a value that was replaced as a whole need not be in the old text.
        if (json_parts::put(text, now.dump(), &out) && json::parse(out, nullptr, false) == j) same++;
        else if (all - same < 4) std::printf("     %s\n     %s\n     %s\n", text.c_str(), now.dump().c_str(), out.c_str());
    }
    std::printf("     %d of %d random texts\n", same, all);
    check("random texts and places", same == all && all > 10000);
    return bad != 0;
}
