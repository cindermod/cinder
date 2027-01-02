// The boost animations of a theme (ui/theme_lottie.cpp), good, broken and hostile ones, and what Discord gets for them
// (ui/theme_boost.cpp). test/theme_lottie_test.sh, which also runs it with the sanitizers.
#include "ui/theme_boost.cpp"
#include "ui/theme_lottie.h"
#include <cstdio>
#include <cstring>
#include <fstream>
#include <functional>
#include <iterator>
#include <map>

using nlohmann::json;
using namespace theme_lottie;
static int g_checks = 0, g_failed_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_failed_checks++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

// ---- stand-ins for Cinder (none for a redraw: theme_boost.cpp never asks for one. An animation runs for as long as Discord
// shows it, and with the mouse gone it ends as Discord's own does)
static std::map<std::string, std::string> g_files;              // what the overrides answer
static std::map<std::string, std::string> g_by_plugin;
static bool g_active = true, g_take = true;
static std::map<std::string, uint8_t> g_map = {{"boost_peek_lottie", 1}, {"boost_row_lottie", 2}};
static int g_hooks = 0;
static std::string g_started;
static void* own_start(void*, void*, const char* p, size_t n, float size) { CHECK(size == 196.0f); g_started.assign(p, n); return nullptr; }
static Start g_entry_peek = &own_start, g_entry_row = &own_start;
static void (*g_listener)(const theme_assets::Media&) = nullptr;
void vp_log(const char*, ...) {}
bool asset_overrides_active() { return g_active; }
bool asset_overrides_theme(const std::string& p, const std::string& d) { if (!g_take) return false; if (d.empty()) g_files.erase(p); else g_files[p] = d; return true; }
bool asset_overridden(const char* p, size_t n) { return g_by_plugin.contains(std::string(p, n)); }
uint8_t* cinder_symbol_opt(const char* n) { const auto it = g_map.find(n); return it == g_map.end() ? nullptr : &it->second; }
bool cinder_hook(const char* n, void* fn, void** orig) {
    g_hooks++;
    Start& entry = std::string(n) == "boost_peek_lottie" ? g_entry_peek : g_entry_row;
    *orig = (void*)entry, entry = (Start)fn;
    return true;
}
void themes_on_media(void (*fn)(const theme_assets::Media&)) { g_listener = fn; }

// ---- animations made here
static json still(json k) { return {{"a", 0}, {"k", k}}; }
static json square() {
    return json::parse(R"({"ty":"gr","it":[{"ty":"rc","p":{"a":0,"k":[0,0]},"s":{"a":0,"k":[50,50]},"r":{"a":0,"k":0}},
        {"ty":"fl","c":{"a":0,"k":[1,0.5,0,1]},"o":{"a":0,"k":100}},{"ty":"tr","p":{"a":0,"k":[50,50]}}]})");
}
static json layer() { return {{"ty", 4}, {"ind", 1}, {"ip", 0}, {"op", 60}, {"st", 0}, {"ks", json::object()}, {"shapes", json::array({square()})}}; }
static json good() { return {{"v", "5.7.4"}, {"fr", 30}, {"ip", 0}, {"op", 60}, {"w", 100}, {"h", 100}, {"assets", json::array()}, {"layers", json::array({layer()})}}; }
static std::string why(const json& j, int layers = kMaxLayers) { Animation a; return read_lottie(j.dump(), 60, "x-", layers, a); }
static std::string with(const char* at, json v) { json j = good(); j[json::json_pointer(at)] = std::move(v); return why(j); }
static json keys(std::initializer_list<double> times, json s) { json k = json::array(); for (double t : times) k.push_back({{"t", t}, {"s", s}}); return {{"a", 1}, {"k", k}}; }

// What Discord's player would have to follow: every composition is there and none shows itself; every parent is there.
static void sound(const json& j) {
    std::map<std::string, const json*> comps;
    for (const json& a : j["assets"]) CHECK(comps.emplace(a["id"], &a["layers"]).second);
    std::function<void(const json&, int)> walk = [&](const json& layers, int deep) {
        CHECK(deep < 15);
        std::map<int, int> inds;
        for (const json& l : layers) CHECK(inds.emplace(l["ind"].get<int>(), 0).second);
        for (const json& l : layers) {
            CHECK(!l.contains("parent") || inds.contains(l["parent"].get<int>()));
            CHECK(l["op"].get<double>() >= l["ip"].get<double>());
            if (l["ty"] == 0 && deep < 15) { CHECK(comps.contains(l["refId"])); walk(*comps.at(l["refId"]), deep + 1); }
        }
    };
    walk(j["layers"], 0);
}

static void reading() {
    Animation a;
    CHECK(read_lottie(good().dump(), 60, "x-", kMaxLayers, a).empty() && a.frames == 120 && a.w == 100 && a.layers.size() == 1 && a.drawn == 1);
    CHECK(a.layers[0]["op"] == 120);                                                       // 30 frames a second became 60
    // Names, and everything that isn't known, doesn't get through.
    json j = good();
    j["layers"][0]["nm"] = "secret", j["layers"][0]["shapes"][0]["zz"] = {1, 2}, j["meta"] = "secret", j["layers"][0]["cl"] = "secret";
    CHECK(read_lottie(j.dump(), 60, "x-", kMaxLayers, a).empty() && a.layers.dump().find("secret") == std::string::npos && a.layers.dump().find("zz") == std::string::npos);

    for (const char* s : {"", "x", "{}", "[]", "null", "12", "{\"layers\":[]}", "<svg/>", "{\"layers\":1,\"fr\":30}", "{\"fr\":30,\"layers\":[]"})
        CHECK(!read_lottie(s, 60, "x-", kMaxLayers, a).empty());
    CHECK(read_lottie("\x89PNG\r\n\x1a\n", 60, "x-", kMaxLayers, a).starts_with("a picture"));
    CHECK(read_lottie(std::string(kMaxFile + 1, ' '), 60, "x-", kMaxLayers, a) == "too big");
    CHECK(read_lottie(std::string(900000, '['), 60, "x-", kMaxLayers, a) == "a damaged animation");
    CHECK(read_lottie("{\"a\":" + std::string(400000, '[') + std::string(400000, ']') + "}", 60, "x-", kMaxLayers, a) == "a damaged animation");
    const std::string whole = good().dump();
    for (size_t n = 0; n < whole.size(); n++) CHECK(!read_lottie(whole.substr(0, n), 60, "x-", kMaxLayers, a).empty());

    // ---- sizes, lengths, numbers
    for (json v : {json(0), json(15), json(-5), json(1025), json(1e300), json("100"), json(nullptr), json(0.5)}) CHECK(!with("/w", v).empty() && !with("/h", v).empty());
    for (json v : {json(0), json(61), json(-1), json(1e-9), json("30"), json(nullptr)}) CHECK(!with("/fr", v).empty());
    CHECK(with("/op", 301) == "longer than 10 seconds" && with("/op", 300).empty());
    CHECK(with("/op", 10) == "shorter than half a second" && !with("/op", 0).empty() && !with("/op", -60).empty() && !with("/ip", 1e18).empty());
    CHECK(!with("/layers/0/shapes/0/it/0/s/k", {1e9, 5}).empty() && !with("/layers/0/shapes/0/it/0/s/k", {-1, 5}).empty());
    CHECK(!with("/layers/0/shapes/0/it/0/s/k", {5}).empty() && !with("/layers/0/shapes/0/it/0/s/k", json::array()).empty() && !with("/layers/0/shapes/0/it/0/s/k", "5").empty());
    CHECK(!with("/layers/0/shapes/0/it/1/c/k", {255, 0, 0, 255}).empty());
    CHECK(!with("/layers/0/ks", {{"s", still({1e6, 1e6, 100})}}).empty() && !with("/layers/0/ks", {{"p", still({1e6, 0, 0})}}).empty());
    CHECK(!with("/layers/0/st", 1e9).empty() && !with("/layers/0/sr", 0).empty() && !with("/layers/0/sr", 2).empty());

    // ---- keys
    const std::string p = "/layers/0/ks";
    CHECK(with(p.c_str(), {{"p", keys({0, 10, 60}, {1, 2, 0})}}).empty());
    CHECK(!with(p.c_str(), {{"p", keys({10, 0}, {1, 2, 0})}}).empty());                     // back in time
    CHECK(with(p.c_str(), {{"p", keys({5, 5}, {1, 2, 0})}}).empty());                       // two at once: the later one
    CHECK(!with(p.c_str(), {{"p", keys({0, 1e12}, {1, 2, 0})}}).empty());
    CHECK(!with(p.c_str(), {{"p", {{"a", 1}, {"k", {{{"t", 0}}, {{"t", 5}}}}}}}).empty());  // no values
    json many = json::array();
    for (int i = 0; i < 301; i++) many.push_back({{"t", i}, {"s", {i % 100}}});
    CHECK(with(p.c_str(), {{"o", {{"a", 1}, {"k", many}}}}) == "too much in it");
    // older files say where a key ends
    json old = good();
    old["layers"][0]["ks"]["o"] = json::parse(R"({"a":1,"k":[{"t":0,"s":[0],"e":[100],"i":{"x":[2],"y":[1]},"o":{"x":[-1],"y":[0]}},{"t":30}]})");
    CHECK(read_lottie(old.dump(), 60, "x-", kMaxLayers, a).empty());
    CHECK(a.layers[0]["ks"]["o"]["k"][1]["s"] == json::array({100}) && a.layers[0]["ks"]["o"]["k"][1]["t"] == 60);
    CHECK(a.layers[0]["ks"]["o"]["k"][0]["i"]["x"] == json::array({1}) && a.layers[0]["ks"]["o"]["k"][0]["o"]["x"] == json::array({0}));
    // its own first frame isn't 0: everything moves with it
    json late = good();
    late["ip"] = 30, late["op"] = 90, late["layers"][0]["ip"] = 30, late["layers"][0]["op"] = 90, late["layers"][0]["ks"]["o"] = keys({30, 60}, {50});
    CHECK(read_lottie(late.dump(), 60, "x-", kMaxLayers, a).empty() && a.frames == 120 && a.layers[0]["ip"] == 0 && a.layers[0]["op"] == 120 && a.layers[0]["st"] == -60);
    CHECK(a.layers[0]["ks"]["o"]["k"][0]["t"] == 0 && a.layers[0]["ks"]["o"]["k"][1]["t"] == 60);

    // ---- what Discord's own animations don't have
    CHECK(with("/layers/0/ks", {{"r", {{"a", 0}, {"k", 0}, {"x", "var $bm_rt; while(1);"}}}}) == "it uses expressions");
    CHECK(with("/layers/0/ef", json::array({json::object()})) == "it uses effects" && with("/layers/0/tt", 1) == "it uses masks");
    CHECK(with("/layers/0/masksProperties", json::array({json::object()})) == "it uses masks" && with("/layers/0/tm", still(0)) == "it changes the time of a layer");
    CHECK(with("/layers/0/ddd", 1) == "it is three-dimensional" && with("/layers/0/bm", 3) == "it uses blend modes");
    for (int ty : {1, 2, 5, 6, 13, 99}) CHECK(!with("/layers/0/ty", ty).empty());
    CHECK(!with("/layers/0/ty", "4").empty() && !with("/layers/0/ty", 4.5).empty() && !with("/layers/0", 7).empty() && !with("/layers", "x").empty());
    for (const char* ty : {"rp", "mm", "gs", "zz", "", "no"}) CHECK(!with("/layers/0/shapes/0/it/0/ty", ty).empty());
    CHECK(!with("/layers/0/shapes/0/it/0", {{"ty", "sr"}, {"sy", 1}}).empty() && with("/layers/0/shapes/0/it/0", {{"ty", "sr"}, {"sy", 2}, {"or", still(20)}}).empty());
    CHECK(!with("/layers/0/shapes/0/it/0", {{"ty", "sr"}, {"sy", 2}, {"pt", still(1e6)}}).empty());
    CHECK(!with("/layers/0/shapes/0/it/1", {{"ty", "st"}, {"w", still(3)}, {"d", json::array({{{"n", "d"}, {"v", still(0)}}})}}).empty());
    CHECK(with("/layers/0/shapes/0/it/1", {{"ty", "st"}, {"w", still(3)}, {"lc", 3}}).empty());
    // a picture, from the file, from the internet or from the disk
    for (const char* src : {"data:image/png;base64,AAAA", "https://example.com/a.png", "file:///etc/passwd", "../../x.png"}) {
        json pic = good();
        pic["assets"] = json::array({{{"id", "p"}, {"w", 10}, {"h", 10}, {"u", ""}, {"p", src}, {"e", 1}}});
        CHECK(read_lottie(pic.dump(), 60, "x-", kMaxLayers, a).empty() && a.comps.empty());       // nothing shows it: it isn't there
        pic["layers"][0] = {{"ty", 2}, {"ind", 1}, {"ip", 0}, {"op", 60}, {"refId", "p"}};
        CHECK(why(pic) == "it has a picture in it");
    }

    // ---- paths and colours
    auto path = [](json v, json i, json o) { return json{{"ty", "sh"}, {"ks", {{"a", 0}, {"k", {{"c", true}, {"v", v}, {"i", i}, {"o", o}}}}}}; };
    const json three = {{0, 0}, {1, 0}, {1, 1}}, two = json::array({json::array({0, 0}), json::array({1, 1})});
    CHECK(with("/layers/0/shapes/0/it/0", path(three, three, three)).empty());
    CHECK(!with("/layers/0/shapes/0/it/0", path(three, two, three)).empty() && !with("/layers/0/shapes/0/it/0", path(json::array(), json::array(), json::array())).empty());
    json huge = json::array();
    for (int i = 0; i < 401; i++) huge.push_back({i, i});
    CHECK(with("/layers/0/shapes/0/it/0", path(huge, huge, huge)) == "too much in it");
    auto fill = [](json p, json k) { return json{{"ty", "gf"}, {"t", 1}, {"g", {{"p", p}, {"k", still(k)}}}}; };
    CHECK(with("/layers/0/shapes/0/it/1", fill(2, {0, 1, 1, 1, 1, 0, 0, 0})).empty());
    CHECK(with("/layers/0/shapes/0/it/1", fill(2, {0, 1, 1, 1, 1, 0, 0, 0, 0, 1, 1, 0})).empty());
    for (auto [n, k] : std::initializer_list<std::pair<json, json>>{{3, {0, 1, 1, 1, 1, 0, 0, 0}}, {1e9, {0, 1, 1, 1}}, {2, {1, 1, 1, 1, 0, 0, 0, 0}}, {2, json::array()}, {-1, {0, 1, 1, 1}}})
        CHECK(!with("/layers/0/shapes/0/it/1", fill(n, k)).empty());

    // ---- too much of it
    json lots = good();
    for (int i = 2; i <= kMaxLayers; i++) { lots["layers"].push_back(layer()); lots["layers"].back()["ind"] = i; }
    CHECK(why(lots).empty());
    lots["layers"].push_back(layer()); lots["layers"].back()["ind"] = 999;
    CHECK(why(lots) == "too much in it");
    json shapes = good();
    for (int i = 0; i < 700; i++) shapes["layers"][0]["shapes"].push_back(square());
    CHECK(why(shapes) == "too much in it");
    json deep = good();
    json g = square();
    for (int i = 0; i < 12; i++) g = {{"ty", "gr"}, {"it", json::array({g})}};
    deep["layers"][0]["shapes"][0] = g;
    CHECK(why(deep) == "too much in it");
    // each composition shows the next ten times over: ten to the seventh layers from a small file
    auto comp = [](const std::string& id, json layers) { return json{{"id", id}, {"layers", layers}}; };
    auto show = [](const std::string& id, int ind) { return json{{"ty", 0}, {"ind", ind}, {"ip", 0}, {"op", 60}, {"refId", id}, {"w", 100}, {"h", 100}}; };
    json bomb = good();
    for (int i = 0; i < 6; i++) { json l = json::array(); for (int n = 0; n < 10; n++) l.push_back(show("c" + std::to_string(i + 1), n)); bomb["assets"].push_back(comp("c" + std::to_string(i), l)); }
    bomb["assets"].push_back(comp("c6", json::array({layer()})));
    bomb["layers"] = json::array({show("c0", 1)});
    CHECK(why(bomb) == "too much in it");
    // ---- in circles
    json self = good();
    self["assets"] = json::array({comp("a", json::array({show("b", 1)})), comp("b", json::array({show("a", 1)}))});
    self["layers"].push_back(show("a", 2));
    CHECK(why(self) == "a damaged animation");
    json gone = good();
    gone["layers"].push_back(show("nobody", 2));
    CHECK(why(gone) == "a damaged animation");
    json nested = good();
    nested["assets"] = json::array({comp("a", json::array({layer()}))});
    nested["layers"] = json::array({show("a", 1), show("a", 2)});
    CHECK(read_lottie(nested.dump(), 60, "x-", kMaxLayers, a).empty() && a.comps.size() == 1 && a.drawn == 4 && a.layers[0]["refId"] == "x-1");
    json hang = good();
    hang["layers"].push_back(layer());
    hang["layers"][1]["ind"] = 2, hang["layers"][0]["parent"] = 2, hang["layers"][1]["parent"] = 1;
    CHECK(why(hang) == "a damaged animation");
    hang["layers"][1]["parent"] = 7;
    CHECK(why(hang) == "a damaged animation");
    hang["layers"][1].erase("parent");
    CHECK(why(hang).empty());
    hang["layers"][1]["ind"] = 1;
    CHECK(why(hang) == "a damaged animation");                                               // two with one number
    // ---- larger and larger: each step is allowed, all of them together aren't
    const json twenty = {{"s", still({2000, 2000, 100})}};
    CHECK(with("/layers/0/ks", twenty).empty());
    json grow = good();
    grow["layers"][0]["ks"] = twenty, grow["layers"].push_back(layer());
    grow["layers"][1]["ind"] = 2, grow["layers"][1]["parent"] = 1, grow["layers"][1]["ks"] = twenty;
    CHECK(why(grow) == "a number in it is too large or too small");
    grow = nested;
    grow["layers"][0]["ks"] = twenty;
    CHECK(why(grow).empty());
    grow["assets"][0]["layers"][0]["ks"] = {{"s", keys({0, 9}, {2000, 2000, 100})}};
    CHECK(why(grow) == "a number in it is too large or too small");
    grow = good();
    grow["layers"][0]["ks"] = twenty, grow["layers"][0]["shapes"][0]["it"][2]["s"] = still({-2000, 2000});
    CHECK(why(grow) == "a number in it is too large or too small");
    json nothing = good();
    nothing["layers"][0]["hd"] = true;
    CHECK(why(nothing) == "there is nothing to see in it");
    // Any one value in it changed to something else: never a crash, and what gets through is whole.
    const json flat = nested.flatten();
    for (const auto& [at, was] : flat.items())
        for (const json& v : {json(nullptr), json(-1), json(1e308), json("x"), json::array(), json::object(), json(true), json::array({json::array({json::object()})})}) {
            json j = nested;
            j[json::json_pointer(at)] = v;
            CHECK(read_lottie(j.dump(), 60, "x-", kMaxLayers, a).size() < 100);
        }
}

static std::map<std::string, std::string> g_theme;       // the theme's files
static std::vector<std::string> g_notes;
static theme_assets::Boost boost(json b) {
    g_notes.clear();
    return load({{"boost", std::move(b)}}, [](const std::string& p, size_t max, std::string& out) -> std::string {
        const auto it = g_theme.find(p);
        if (it == g_theme.end()) return "the file isn't there";
        if (it->second.size() > max) return "too big";
        out = it->second;
        return "";
    }, g_notes);
}
static json file(const std::shared_ptr<const std::string>& s) { return json::parse(*s); }

static void themes() {
    json wide = good();
    wide["w"] = 448, wide["h"] = 64, wide["fr"] = 60;
    g_theme = {{"art/a.json", good().dump()}, {"art/row.json", wide.dump()}, {"art/bad.json", "{"}, {"art/a.png", "\x89PNG"}};
    CHECK(!load(json::object(), nullptr, g_notes).any() && g_notes.empty());
    // The short form, and the same in full.
    const auto one = boost("art/a.json");
    CHECK(g_notes.empty() && one.peeks() && !one.row);
    CHECK(*boost({{"character", "art/a.json"}}).corner[1] == *one.corner[1]);
    for (int i = 0; i < theme_assets::CORNERS; i++) {
        const json j = file(one.corner[i]);
        sound(j);
        CHECK(j["w"] == 196 && j["h"] == 196 && j["fr"] == 60 && j["op"] == 201);
        const json& ks = j["layers"][0]["ks"];
        const double x = ks["p"]["k"][1]["s"][0], y = ks["p"]["k"][1]["s"][1];        // where it stays
        CHECK(x == (i % 2 ? 116 : 80) && y == (i < 2 ? 80 : 116));
        CHECK((ks["s"]["k"][0].get<double>() < 0) == (i % 2 == 0) && (ks["s"]["k"][1].get<double>() < 0) == (i < 2));
        const double out_x = ks["p"]["k"][0]["s"][0], out_y = ks["p"]["k"][0]["s"][1];   // and out of sight
        CHECK((i % 2 ? out_x - 80 > 196 : out_x + 80 < 0) && (i < 2 ? out_y + 80 < 0 : out_y - 80 > 196));
    }
    // 2 seconds of it, until 201 frames are full
    const json j = file(one.corner[0]);
    for (const json& c : j["assets"]) if (c["id"] == "character") CHECK(c["layers"].size() == 2 && c["layers"][1]["st"] == 120 && c["layers"][1]["op"] == 201);
    // With everything: a corner's own isn't turned over, and eight of the particles fly.
    const auto all = boost({{"character", "art/a.json"}, {"particles", "art/a.json"}, {"row", "art/row.json"}, {"top-left", "art/a.json"}});
    CHECK(g_notes.empty() && all.row);
    CHECK(file(all.corner[0])["layers"][0]["ks"]["s"]["k"][0] == 160 && file(all.corner[2])["layers"][0]["ks"]["s"]["k"][0] == -160);
    for (const auto& c : all.corner) { sound(file(c)); CHECK(file(c)["layers"].size() == 9); }
    // They end inside the picture, with every corner however they are turned: Discord cuts off what is beyond it.
    const auto flat = boost({{"character", "art/row.json"}, {"particles", "art/a.json"}});
    json high = good(), near = good();
    high["w"] = 64, high["h"] = 448, near["h"] = 80;
    g_theme["art/tall.json"] = high.dump(), g_theme["art/near.json"] = near.dump();
    const auto tall = boost({{"character", "art/tall.json"}, {"particles", "art/a.json"}});
    const auto usual = boost({{"character", "art/near.json"}, {"particles", "art/a.json"}});
    for (const auto* set : {&all, &flat, &tall, &usual}) for (const auto& c : set->corner) {
        CHECK(c);
        const json whole = file(c);
        for (int i = 1; i <= 8; i++) for (const json& key : whole["layers"][i]["ks"]["p"]["k"])
            for (int at : {0, 1}) CHECK(key["s"][at].get<double>() >= 21.2 && key["s"][at].get<double>() <= 196 - 21.2);
    }
    // Where they begin and end with a character that has room for them, for the corner at the bottom right. The others mirror it.
    const double places[8][4] = {{86.1445, 129.0595, 21.216, 122.6646}, {101.8581, 105.5424, 56.7847, 21.216}, {89.5424, 117.8581, 21.216, 81.3369}, {113.0595, 102.1445, 105.0887, 21.216},
                                 {96.9682, 108.8097, 27.1849, 23.7785}, {87.2918, 123.2915, 21.216, 103.2476}, {107.2915, 103.2918, 82.394, 21.216}, {92.8097, 112.9682, 21.216, 54.2128}};
    for (int i = 0; i < 4; i++) {
        const json whole = file(usual.corner[i]);
        for (int n = 0; n < 8; n++) for (int v = 0; v < 4; v++) {
            const double at = whole["layers"][n + 1]["ks"]["p"]["k"][v / 2]["s"][v % 2];
            CHECK(std::abs(((v % 2 ? i < 2 : i % 2 == 0) ? 196 - at : at) - places[n][v]) < 1e-9);
        }
    }
    const json r = file(all.row);
    sound(r);
    CHECK(r["w"] == 224 && r["h"] == 32 && r["fr"] == 30 && r["op"] == 376 && r["layers"][0]["ks"]["s"]["k"][0] == 50);
    // Only the row, or only one corner.
    CHECK(!boost({{"row", "art/row.json"}}).peeks() && g_notes.empty());
    const auto corner = boost({{"bottom-right", "art/a.json"}});
    CHECK(corner.corner[3] && !corner.corner[0] && !corner.corner[1] && !corner.corner[2] && g_notes.empty());
    // What can't be used is left out, and the rest stays.
    const auto half = boost({{"character", "art/a.json"}, {"row", "art/bad.json"}, {"particles", "art/none.json"}, {"zzz", "art/a.json"}});
    CHECK(half.peeks() && !half.row && g_notes.size() == 3);
    for (json p : {json("../a.json"), json("a.json"), json("/art/a.json"), json("art/../a.json"), json("art/a.js"), json("http://x/art/a.json"), json("art\\a.json"), json(5), json(nullptr)})
        CHECK(!boost({{"character", p}}).any() && g_notes.size() == 1);
    CHECK(!boost("art/a.png").any() && g_notes.size() == 1 && g_notes[0].find("only a Lottie") != std::string::npos);
    CHECK(!boost({{"particles", "art/a.json"}}).any() && g_notes.size() == 1);
    for (json b : {json(5), json::array(), json(nullptr), json(true)}) CHECK(!boost(b).any() && g_notes.size() == 1);
    // A particle is there eight times, so it has to be a small one.
    json big = good();
    for (int i = 2; i < 20; i++) { big["layers"].push_back(layer()); big["layers"].back()["ind"] = i; }
    g_theme["art/big.json"] = big.dump();
    CHECK(boost({{"character", "art/big.json"}, {"particles", "art/big.json"}}).peeks() && g_notes.size() == 1);
    // All of its files together
    g_theme["art/fat.json"] = good().dump() + std::string(kMaxFile - 2000, ' ');
    boost({{"character", "art/fat.json"}, {"row", "art/fat.json"}, {"top-left", "art/fat.json"}, {"top-right", "art/fat.json"}});
    CHECK(g_notes.size() == 1);
}

constexpr const char *kEgg = "lottie/boost_easter_egg/top_left_noleaf.json", *kRow = "lottie/server_boost_highlight.json";
static std::string starts(Start& entry, const std::string& path) { entry(nullptr, nullptr, path.data(), path.size(), 196.0f); return g_started; }

static void in_discord() {
    {
        std::ifstream f("ui/theme_boost.cpp");
        const std::string code{std::istreambuf_iterator<char>(f), {}};
        for (const char* asks : {"redraw", "request_frame", "start_thread", "Timer", "Sleep"}) CHECK(!code.empty() && code.find(asks) == std::string::npos);
    }
    theme_assets::Media m, none;
    CHECK(*theme_boost_note(true, true) == 0);
    theme_boost_install();
    g_listener(none);
    CHECK(!g_hooks && g_files.empty());                                     // no theme with one: nothing of Discord's is touched
    m.boost = boost({{"character", "art/a.json"}});
    g_listener(m);
    CHECK(g_hooks == 1);
    const std::string mine = starts(g_entry_peek, kEgg);
    CHECK(mine != kEgg && g_files.at(mine) == *m.boost.corner[0]);
    CHECK(starts(g_entry_peek, "lottie/quest_confetti.json") == "lottie/quest_confetti.json" && starts(g_entry_row, kRow) == kRow);
    g_by_plugin[kEgg] = "x";                                                // a plugin has the same file: its one
    CHECK(starts(g_entry_peek, kEgg) == kEgg);
    g_by_plugin.clear();
    g_listener(none);                                                       // off: Discord's own from the next one on
    CHECK(starts(g_entry_peek, kEgg) == kEgg && g_files.contains(mine));
    g_listener(none);
    CHECK(g_files.empty());
    g_listener(m);                                                          // on again: what Discord still has in memory fits
    CHECK(starts(g_entry_peek, kEgg) == mine && g_files.contains(mine));
    m.boost.row = boost({{"row", "art/row.json"}}).row;
    g_listener(m);
    CHECK(g_hooks == 2 && g_files.at(starts(g_entry_row, kRow)) == *m.boost.row && !*theme_boost_note(true, true));
    // Changed over and over: there is an end to it, and it says so.
    for (int i = 0; i < 80; i++) { m.boost.row = std::make_shared<const std::string>("row " + std::to_string(i)); g_listener(m); CHECK(g_files.size() <= 8); }
    CHECK(starts(g_entry_row, kRow) == kRow && *theme_boost_note(false, true));
    g_listener(none);
    CHECK(!*theme_boost_note(false, true));
    g_take = false;
    m.boost = boost({{"row", "art/a.json"}});
    g_listener(m);
    CHECK(starts(g_entry_row, kRow) == kRow && *theme_boost_note(false, true));
    g_take = true;
    g_listener(none);
    g_listener(none);
    // A Discord where the function isn't known: its file itself, which shows after a restart.
    g_files.clear(), g_map.clear();
    g_way[0] = g_way[1] = NOT_YET;
    m.boost = boost({{"character", "art/a.json"}, {"row", "art/row.json"}});
    CHECK(*theme_boost_note(true, false));
    g_listener(m);
    CHECK(g_files.size() == 7 && g_files.at(kRow) == *m.boost.row && g_files.at(kEgg) == *m.boost.corner[0]);
    CHECK(std::string(theme_boost_note(false, true)).find("after a restart") != std::string::npos);
    g_listener(none);
    CHECK(g_files.empty());
    g_active = false;
    CHECK(*theme_boost_note(true, false) && !*theme_boost_note(false, false));
}

int main(int argc, char** argv) {
    for (int i = 1; i < argc; i++) {
        std::ifstream f(argv[i], std::ios::binary);
        Animation a;
        const std::string no = read_lottie(std::string(std::istreambuf_iterator<char>(f), {}), 60, "x-", kMaxLayers, a);
        printf("%s: %s\n", argv[i], no.empty() ? "ok" : no.c_str());
    }
    if (argc > 1) return 0;
    reading();
    themes();
    in_discord();
    printf("theme_lottie: %d checks, %d failed\n", g_checks, g_failed_checks);
    return g_failed_checks != 0;
}
