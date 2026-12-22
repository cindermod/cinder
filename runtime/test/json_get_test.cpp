// core/json_get.h: fields read by their type. nlohmann's value() throws for the same input (checked
// here too), and in a hook or on the start thread that ends Discord.
#include "core/json_get.h"
#include <cstdio>

static int bad = 0, total = 0;
static void check(const char* what, bool ok) {
    total++;
    if (!ok) bad++;
    printf("%s %s\n", ok ? "PASS" : "FAIL", what);
}

int main() {
    using nlohmann::json;
    // A theme file with a number as its id, a loading quotes entry with a text as its switch.
    json theme = json::parse(R"({"id": 5, "base": "dark", "colors": {}})");
    json quotes = json::parse(R"({"discord": "yes", "quotes": []})");
    bool threw = false;
    try { (void)theme.value("base", theme.value("id", std::string())); } catch (const json::exception&) { threw = true; }
    check("value() throws at a theme whose id is a number", threw);
    check("json_str takes its base", json_str(theme, "base", json_str(theme, "id")) == "dark");
    check("a number is not a string", json_str(theme, "id", "none") == "none");
    check("a missing key", json_str(theme, "name", "none") == "none" && json_str(theme, "name").empty());
    check("a text is not a switch", !json_bool(quotes, "discord") && json_bool(quotes, "discord", true));
    check("a bool", json_bool(json{{"a", true}}, "a") && !json_bool(json{{"a", false}}, "a", true));
    check("null", json_str(json{{"a", nullptr}}, "a", "d") == "d" && json_bool(json{{"a", nullptr}}, "a", true));
    for (const json& j : {json(), json(3), json::array({1}), json("text"), json(json::value_t::discarded)})
        check("not an object", json_str(j, "a", "d") == "d" && json_bool(j, "a", true));
    printf("\n%d/%d passed\n", total - bad, total);
    return bad ? 1 : 0;
}
