// A theme's animations for boosts: see theme_lottie.h.
#include "ui/theme_lottie.h"
#include <algorithm>
#include <cmath>
#include <map>
#include <set>

namespace theme_lottie {

using nlohmann::json;
using theme_assets::Boost;
using theme_assets::CORNERS;

const char* const kCornerNames[CORNERS] = {"top-left", "top-right", "bottom-left", "bottom-right"};

namespace {

struct Bad { std::string why; };
[[noreturn]] void bad(std::string why) { throw Bad{std::move(why)}; }
constexpr const char* kDamaged = "a damaged animation";
constexpr const char* kTooMuch = "too much in it";
constexpr const char* kRange = "a number in it is too large or too small";

constexpr double kFar = 10000;             // pixels
constexpr double kMostGrown = 200;         // how much larger all that a thing is in can make it, together: curves get more points then
constexpr int kMaxKeys = 300, kMaxAllKeys = 4000, kMaxPoints = 400, kMaxAllPoints = 20000, kMaxParts = 2000, kMaxDeep = 8, kMaxComps = 50;

// Brackets inside brackets: counted before the text is read, which takes memory for each.
bool too_deep(const std::string& s) {
    int deep = 0;
    bool text = false;
    for (size_t i = 0; i < s.size(); i++) {
        const char c = s[i];
        if (text) { if (c == '\\') i++; else if (c == '"') text = false; }
        else if (c == '"') text = true;
        else if (c == '[' || c == '{') { if (++deep > 64) return true; }
        else if (c == ']' || c == '}') deep--;
    }
    return false;
}

json plain(double v) {
    v = std::round(v * 10000) / 10000;
    return v == std::floor(v) ? json((int64_t)v) : json(v);
}
double number(const json& j, double low, double high) {
    if (!j.is_number()) bad(kDamaged);
    const double v = j.get<double>();
    if (!std::isfinite(v) || v < low || v > high) bad(kRange);
    return v;
}
double number(const json& o, const char* key, double low, double high, double otherwise) {
    const auto it = o.find(key);
    return it == o.end() || it->is_null() ? otherwise : number(*it, low, high);
}
int whole(const json& o, const char* key, int low, int high, int otherwise) {
    const double v = number(o, key, low, high, otherwise);
    if (v != std::floor(v)) bad(kDamaged);
    return (int)v;
}
bool yes(const json& o, const char* key) {
    const auto it = o.find(key);
    return it != o.end() && ((it->is_boolean() && it->get<bool>()) || (it->is_number() && it->get<double>() != 0));
}
const json& list(const json& o, const char* key) {
    static const json none = json::array();
    const auto it = o.find(key);
    if (it == o.end() || it->is_null()) return none;
    if (!it->is_array()) bad(kDamaged);
    return *it;
}
std::string text(const json& o, const char* key) {
    const auto it = o.find(key);
    return it != o.end() && it->is_string() ? it->get<std::string>() : std::string();
}
json still(json k) { return {{"a", 0}, {"k", std::move(k)}}; }

// The largest that a scale gets, 1 at least.
double grown(const json& scale) {
    double most = 1;
    auto look = [&](const json& v) { for (const json& n : v) most = std::max(most, std::abs(n.get<double>()) / 100); };
    if (scale["a"] == 0) look(scale["k"]);
    else for (const json& key : scale["k"]) look(key["s"]);
    return most;
}

// One kind of value: how many numbers it has, and how far they go.
struct Kind { int least, most; double low, high; bool place = false; };
constexpr Kind kPlace{2, 3, -kFar, kFar, true}, kScale{2, 3, -10000, 10000}, kTurn{1, 1, -36000, 36000}, kPart{1, 1, 0, 100}, kColour{3, 4, 0, 1},
               kSize{2, 3, 0, kFar}, kLength{1, 1, 0, kFar}, kSkew{1, 1, -85, 85};

class Reader {
public:
    Reader(const json& file, double rate, std::string prefix, int max_layers)
        : file_(file), prefix_(std::move(prefix)), max_layers_(max_layers), rate_(rate) {}

    void run(Animation& out) {
        if (!file_.is_object() || !file_.contains("layers") || !file_.contains("fr")) bad("not a Lottie animation");
        const double fr = number(file_, "fr", 1, 60, 0);
        const double from = number(file_, "ip", -kFar, kFar, 0), to = number(file_, "op", -kFar, kFar, 0);
        out.w = (int)number(file_, "w", kMinSide, kMaxSide, 0), out.h = (int)number(file_, "h", kMinSide, kMaxSide, 0);
        if (to <= from || !out.w || !out.h) bad(kDamaged);
        const double seconds = (to - from) / fr;
        if (seconds > kMaxSeconds + 0.001) bad("longer than 10 seconds");
        if (seconds < kMinSeconds - 0.001) bad("shorter than half a second");
        if (yes(file_, "ddd")) bad("it is three-dimensional");
        by_ = rate_ / fr;
        from_ = from;
        out.frames = (to - from) * by_;
        const json& assets = list(file_, "assets");
        if (assets.size() > 500) bad(kTooMuch);
        for (const json& a : assets) {
            if (!a.is_object()) bad(kDamaged);
            if (a.contains("layers")) assets_[text(a, "id")] = &a;
        }
        double grow = 1;
        out.layers = layers(list(file_, "layers"), from_, 0, out.drawn, grow);
        if (!shapes_) bad("there is nothing to see in it");
        out.comps = std::move(comps_);
    }

private:
    const json& file_;
    const std::string prefix_;
    const int max_layers_;
    const double rate_;
    double by_ = 1, from_ = 0;             // the file's frames to ours
    std::map<std::string, const json*> assets_;
    struct Comp { std::string id; int drawn = 0; double grow = 1; bool open = true; };
    std::map<std::string, Comp> done_;
    json comps_ = json::array();
    int layers_ = 0, parts_ = 0, keys_ = 0, points_ = 0, shapes_ = 0;

    json time(const json& o, const char* key, double otherwise, double start = 0) {
        return plain((number(o, key, -kFar * 10, kFar * 10, otherwise) - start) * by_);
    }

    static json numbers(const json& v, const Kind& k) {
        json out = json::array();
        if (v.is_number()) out.push_back(plain(number(v, k.low, k.high)));
        else {
            if (!v.is_array()) bad(kDamaged);
            if ((int)v.size() > 4) bad(kDamaged);
            for (const json& n : v) {
                if ((int)out.size() == k.most) break;     // (some programs write more than there is)
                out.push_back(plain(number(n, k.low, k.high)));
            }
        }
        if ((int)out.size() < k.least) bad(kDamaged);
        return out;
    }

    // The ease at a key: points of a curve from 0 to 1. One number, or one for each of the value's.
    static json ease(const json& key, const char* which, double otherwise) {
        json out = json::object();
        const auto it = key.find(which);
        for (const char* axis : {"x", "y"}) {
            const json* v = it != key.end() && it->is_object() && it->contains(axis) ? &(*it)[axis] : nullptr;
            json all = json::array();
            auto add = [&](const json& n) {
                const double most = *axis == 'x' ? 1 : 10;
                all.push_back(plain(std::clamp(number(n, -1000, 1000), *axis == 'x' ? 0 : -most, most)));
            };
            if (v && v->is_array()) {
                if (v->empty() || v->size() > 4) bad(kDamaged);
                for (const json& n : *v) add(n);
            } else if (v) add(*v);
            else all.push_back(otherwise);
            out[axis] = v && v->is_array() ? all : all[0];
        }
        return out;
    }

    // A value that stays or changes. value(j) writes one of it anew.
    template <class F>
    json changing(const json& p, const Kind* k, F value) {
        if (!p.is_object() || !p.contains("k")) bad(kDamaged);
        if (p.contains("x") && p["x"].is_string()) bad("it uses expressions");
        const json& of = p["k"];
        if (!of.is_array() || of.empty() || !of[0].is_object() || !of[0].contains("t")) return still(value(of));
        if ((int)of.size() > kMaxKeys || (keys_ += (int)of.size()) > kMaxAllKeys) bad(kTooMuch);
        json keys = json::array();
        double before = -1e9;
        const json* end = nullptr;             // older files: what a key ends with, for the next one without a start
        for (size_t i = 0; i < of.size(); i++) {
            const json& key = of[i];
            if (!key.is_object() || !key.contains("t")) bad(kDamaged);
            if (key.contains("x") && key["x"].is_string()) bad("it uses expressions");
            const double at = number(key, "t", -kFar * 10, kFar * 10, 0);
            const bool start = key.contains("s") && !key["s"].is_null();
            if (!start && (!end || i + 1 != of.size())) bad(kDamaged);
            json v = value(start ? key["s"] : *end);
            end = key.contains("e") ? &key["e"] : start ? &key["s"] : end;
            if (at < before) bad(kDamaged);
            if (at == before) keys.erase(keys.size() - 1);       // (two at one time: the later one counts)
            before = at;
            json out = {{"t", plain((at - shift_) * by_)}, {"s", std::move(v)}};
            if (i + 1 < of.size()) {
                if (yes(key, "h")) out["h"] = 1;
                out["o"] = ease(key, "o", 0);
                out["i"] = ease(key, "i", 1);
                if (k && k->place)
                    for (const char* bend : {"to", "ti"})
                        if (key.contains(bend) && !key[bend].is_null()) out[bend] = numbers(key[bend], kPlace);
            }
            keys.push_back(std::move(out));
        }
        if (keys.size() == 1) return still(keys[0]["s"]);
        return {{"a", 1}, {"k", std::move(keys)}};
    }

    json value(const json& p, const Kind& k) {
        if (k.place && p.is_object() && yes(p, "s") && p.contains("x") && p.contains("y")) {
            constexpr Kind line{1, 1, -kFar, kFar};
            return {{"s", true}, {"x", value(p["x"], line)}, {"y", value(p["y"], line)}};
        }
        json out = changing(p, &k, [&](const json& v) { return numbers(v, k); });
        if (out["a"] == 0 && k.most == 1) out["k"] = json(out["k"][0]);
        return out;
    }
    json value(const json& o, const char* key, const Kind& k, json otherwise) {
        const auto it = o.find(key);
        return it == o.end() || it->is_null() ? still(std::move(otherwise)) : value(*it, k);
    }

    json path(const json& p) {
        size_t count = 0;
        return changing(p, nullptr, [&](const json& given) {
            const json& v = given.is_array() && given.size() == 1 ? given[0] : given;
            if (!v.is_object()) bad(kDamaged);
            json out = {{"c", yes(v, "c")}};
            const size_t n = list(v, "v").size();
            if (!n || (count && n != count)) bad(kDamaged);
            count = n;
            if (n > (size_t)kMaxPoints || (points_ += (int)n) > kMaxAllPoints) bad(kTooMuch);
            for (const char* which : {"i", "o", "v"}) {
                const json& all = list(v, which);
                if (all.size() != n) bad(kDamaged);
                json points = json::array();
                for (const json& point : all) {
                    if (!point.is_array() || point.size() < 2) bad(kDamaged);
                    points.push_back({plain(number(point[0], -kFar, kFar)), plain(number(point[1], -kFar, kFar))});
                }
                out[which] = std::move(points);
            }
            // As a key's value it is a list with one shape in it.
            return given.is_array() ? json::array({std::move(out)}) : out;
        });
    }

    json colours(const json& s) {
        const auto it = s.find("g");
        if (it == s.end() || !it->is_object() || !it->contains("k")) bad(kDamaged);
        const int stops = whole(*it, "p", 2, 16, 0);
        if (stops < 2) bad(kDamaged);
        size_t size = 0;
        json k = changing((*it)["k"], nullptr, [&](const json& v) {
            if (!v.is_array() || v.size() < (size_t)stops * 4 || v.size() > (size_t)stops * 4 + 32 || (v.size() - stops * 4) % 2 ||
                v.size() == (size_t)stops * 4 + 2 || (size && v.size() != size)) bad(kDamaged);
            size = v.size();
            json out = json::array();
            double last[2] = {};
            for (size_t i = 0; i < v.size(); i++) {
                const double n = std::clamp(number(v[i], -1, 2), 0.0, 1.0);
                const bool see = i >= (size_t)stops * 4;
                if (see ? i % 2 == 0 : i % 4 == 0) {          // where the colour is, or how much is seen through there: in order
                    if (n < last[see]) bad(kDamaged);
                    last[see] = n;
                }
                out.push_back(plain(n));
            }
            return out;
        });
        return {{"p", stops}, {"k", std::move(k)}};
    }

    json place(const json& o, bool layer) {
        json out = {{"o", value(o, "o", kPart, 100)}, {"r", value(o, "r", kTurn, 0)}, {"p", value(o, "p", kPlace, {0, 0, 0})},
                    {"a", value(o, "a", kPlace, {0, 0, 0})}, {"s", value(o, "s", kScale, {100, 100, 100})}};
        if (!layer) out["ty"] = "tr", out["sk"] = value(o, "sk", kSkew, 0), out["sa"] = value(o, "sa", kTurn, 0);
        else if (o.contains("sk") && value(o["sk"], kSkew) != still(0)) bad("it uses a slanted layer");
        return out;
    }

    json parts(const json& all, int deep, double& grow) {
        if (deep > kMaxDeep) bad(kTooMuch);
        json out = json::array();
        for (const json& s : all) {
            if (!s.is_object()) bad(kDamaged);
            if (++parts_ > kMaxParts) bad(kTooMuch);
            if (yes(s, "hd")) continue;
            if (yes(s, "bm")) bad("it uses blend modes");
            const std::string ty = text(s, "ty");
            json p;
            if (ty == "gr") {
                double inside = 1;
                json in = parts(list(s, "it"), deep + 1, inside);
                // The last part of a group says where it is.
                const auto at = std::find_if(in.begin(), in.end(), [](const json& x) { return x["ty"] == "tr"; });
                json where = at != in.end() ? *at : place(json::object(), false);
                if (at != in.end()) in.erase(at);
                for (const json& x : in) if (x["ty"] == "tr") bad(kDamaged);
                grow = std::max(grow, inside * grown(where["s"]));
                in.push_back(std::move(where));
                const int n = (int)in.size();
                p = {{"it", std::move(in)}, {"np", n}, {"cix", 2}, {"bm", 0}};
            } else if (ty == "tr") {
                if (!deep) bad(kDamaged);
                p = place(s, false);
            } else if (ty == "sh") {
                if (!s.contains("ks")) bad(kDamaged);
                p = {{"ind", 0}, {"ks", path(s["ks"])}};
            } else if (ty == "rc") p = {{"d", 1}, {"s", value(s, "s", kSize, {0, 0})}, {"p", value(s, "p", kPlace, {0, 0})}, {"r", value(s, "r", kLength, 0)}};
            else if (ty == "el") p = {{"d", 1}, {"s", value(s, "s", kSize, {0, 0})}, {"p", value(s, "p", kPlace, {0, 0})}};
            else if (ty == "sr") {
                if (whole(s, "sy", 1, 2, 1) != 2) bad("it uses a star: turn it into a path");
                p = {{"sy", 2}, {"d", 1}, {"pt", value(s, "pt", Kind{1, 1, 3, 50}, 5)}, {"p", value(s, "p", kPlace, {0, 0})}, {"r", value(s, "r", kTurn, 0)},
                     {"or", value(s, "or", kLength, 0)}, {"os", value(s, "os", kPart, 0)}};
            } else if (ty == "rd") p = {{"r", value(s, "r", kLength, 0)}};
            else if (ty == "tm") p = {{"s", value(s, "s", kPart, 0)}, {"e", value(s, "e", kPart, 100)}, {"o", value(s, "o", kTurn, 0)}, {"m", whole(s, "m", 1, 2, 1)}};
            else if (ty == "fl" || ty == "gf" || ty == "st") {
                shapes_++;
                p = {{"o", value(s, "o", kPart, 100)}, {"bm", 0}};
                if (ty == "gf") {
                    const int round = whole(s, "t", 1, 2, 1);
                    p["t"] = round, p["g"] = colours(s), p["s"] = value(s, "s", kPlace, {0, 0}), p["e"] = value(s, "e", kPlace, {100, 0});
                    if (round == 2) p["h"] = value(s, "h", Kind{1, 1, -99, 99}, 0), p["a"] = value(s, "a", kTurn, 0);
                } else p["c"] = value(s, "c", kColour, {0, 0, 0, 1});
                if (ty == "st") {
                    if (!list(s, "d").empty()) bad("it uses dashed lines");
                    p["w"] = value(s, "w", Kind{1, 1, 0, 500}, 1);
                    // (3, a square end and a cut corner, is in none of Discord's: round instead)
                    p["lc"] = std::min(whole(s, "lc", 1, 3, 2), 2), p["lj"] = std::min(whole(s, "lj", 1, 3, 2), 2);
                    if (p["lj"] == 1) p["ml"] = (int)number(s, "ml", 1, 100, 4);
                } else p["r"] = whole(s, "r", 1, 2, 1);
            } else if (ty == "mm") bad("it uses merged paths");
            else if (ty == "rp") bad("it uses a repeater");
            else if (ty == "gs") bad("it uses a line with a gradient");
            else bad("it uses a kind of shape that can't be used");
            p["ty"] = ty, p["nm"] = "-", p["hd"] = false;
            out.push_back(std::move(p));
        }
        return out;
    }

    // The layers of the animation, or of a composition that one of them shows.
    json layers(const json& all, double start, int deep, int& drawn, double& grow) {
        const double shift = shift_;
        shift_ = start;
        json out = json::array();
        std::map<int, double> own, inner;          // how much a layer makes its others larger, and what is in it
        std::map<int, int> over;                   // a layer's number, and the one it hangs on
        for (const json& y : all) {
            if (!y.is_object()) bad(kDamaged);
            if (++layers_ > max_layers_) bad(kTooMuch);
            const bool hidden = yes(y, "hd");
            const int ty = whole(y, "ty", 0, 100, -1);
            if (!hidden) {
                if (ty == 1) bad("it uses a layer of one colour: draw a rectangle instead");
                if (ty == 2) bad("it has a picture in it");
                if (ty == 5) bad("it has text in it: turn it into shapes");
                if (ty != 0 && ty != 3 && ty != 4) bad("it uses a kind of layer that can't be used");
                if (yes(y, "ddd")) bad("it is three-dimensional");
                if (yes(y, "bm")) bad("it uses blend modes");
                if (yes(y, "tt") || yes(y, "td") || yes(y, "hasMask") || !list(y, "masksProperties").empty()) bad("it uses masks");
                if (!list(y, "ef").empty() || !list(y, "sy").empty()) bad("it uses effects");
                if (y.contains("tm") && !y["tm"].is_null()) bad("it changes the time of a layer");
                if (yes(y, "ao")) bad("it turns a layer along its path");
            }
            if (number(y, "sr", 0.0001, 1000, 1) != 1) bad("it changes the time of a layer");
            json l = {{"ddd", 0}, {"ao", 0}, {"bm", 0}, {"sr", 1}, {"nm", "-"}};
            const double from = number(y, "ip", -kFar * 10, kFar * 10, start), to = number(y, "op", -kFar * 10, kFar * 10, kFar);
            l["ip"] = plain((from - start) * by_), l["op"] = plain((std::max(from, to) - start) * by_);
            l["st"] = time(y, "st", start, start);
            static const json none = json::object();
            l["ks"] = place(y.contains("ks") && y["ks"].is_object() ? y["ks"] : none, true);
            const int ind = whole(y, "ind", 0, 1000000, -1 - (int)out.size());
            if (!over.emplace(ind, whole(y, "parent", 0, 1000000, -1)).second) bad(kDamaged);
            l["ind"] = ind >= 0 ? ind : 1000000 - ind;
            if (over[ind] >= 0) l["parent"] = over[ind];
            own[ind] = grown(l["ks"]["s"]);
            double& inside = inner[ind] = 1;
            if (++drawn > max_layers_) bad(kTooMuch);
            if (hidden || ty == 3) l["ty"] = 3;        // one that is hidden can still have others that hang on it
            else if (ty == 4) l["ty"] = 4, l["shapes"] = parts(list(y, "shapes"), 0, inside);
            else {
                l["ty"] = 0, l["w"] = (int)number(y, "w", 1, kMaxSide, 1), l["h"] = (int)number(y, "h", 1, kMaxSide, 1);
                const Comp& c = comp(text(y, "refId"), deep + 1);
                l["refId"] = c.id;
                inside = c.grow;
                if ((drawn += c.drawn) > max_layers_) bad(kTooMuch);
            }
            out.push_back(std::move(l));
        }
        for (const auto& [ind, parent] : over) {       // no layer may hang on itself, or on one that isn't there
            int at = parent;
            double all_of_it = own[ind] * inner[ind];
            for (int steps = 0; at >= 0; steps++) {
                const auto it = over.find(at);
                if (it == over.end() || steps > 30) bad(kDamaged);
                all_of_it *= own[at];
                at = it->second;
            }
            if (all_of_it > kMostGrown) bad(kRange);
            grow = std::max(grow, all_of_it);
        }
        shift_ = shift;
        return out;
    }
    double shift_ = 0;

    const Comp& comp(const std::string& name, int deep) {
        const auto a = assets_.find(name);
        if (a == assets_.end() || deep > kMaxDeep) bad(a == assets_.end() ? kDamaged : kTooMuch);
        const auto [it, fresh] = done_.try_emplace(name);
        Comp& c = it->second;
        if (!fresh) {
            if (c.open) bad(kDamaged);                  // it shows itself
            return c;
        }
        if (done_.size() > (size_t)kMaxComps) bad(kTooMuch);
        c.id = prefix_ + std::to_string(done_.size());
        json l = layers(list(*a->second, "layers"), 0, deep, c.drawn, c.grow);
        comps_.push_back({{"id", c.id}, {"nm", "-"}, {"fr", plain(rate_)}, {"layers", std::move(l)}});
        c.open = false;
        return c;
    }
};

// ---- the animations that Discord gets

json key(double t, json s, double out = 0.3, double in = 0.7) {
    return {{"t", t}, {"s", std::move(s)}, {"o", {{"x", out}, {"y", 0}}}, {"i", {{"x", in}, {"y", 1}}}};
}
json last(double t, json s) { return {{"t", t}, {"s", std::move(s)}}; }
json moving(json keys) { return {{"a", 1}, {"k", std::move(keys)}}; }

json shown(const std::string& id, int w, int h, double from, double to, double start, json ks) {
    return {{"ddd", 0}, {"ty", 0}, {"nm", "-"}, {"refId", id}, {"sr", 1}, {"ao", 0}, {"bm", 0}, {"w", w}, {"h", h},
            {"ip", plain(from)}, {"op", plain(to)}, {"st", plain(start)}, {"ks", std::move(ks)}};
}

json numbered(json layers) {
    int n = 0;
    for (json& l : layers) l["ind"] = ++n;
    return layers;
}

// The animation over and over for `frames`: a composition `id`.
void repeated(json& comps, const Animation& a, const std::string& id, double rate, double frames) {
    for (const json& c : a.comps) comps.push_back(c);
    comps.push_back({{"id", id + "-once"}, {"nm", "-"}, {"fr", rate}, {"layers", a.layers}});
    json all = json::array();
    const json as_it_is = {{"o", still(100)}, {"r", still(0)}, {"p", still({0, 0, 0})}, {"a", still({0, 0, 0})}, {"s", still({100, 100, 100})}};
    for (double at = 0; at < frames; at += a.frames) all.push_back(shown(id + "-once", a.w, a.h, at, std::min(at + a.frames, frames), at, as_it_is));
    comps.push_back({{"id", id}, {"nm", "-"}, {"fr", rate}, {"layers", numbered(std::move(all))}});
}

// As text. What a thing is comes first in it, as in the files of the programs that make them: some players need it there.
void write(const json& j, std::string& out) {
    if (!j.is_structured()) { out += j.dump(); return; }
    const bool object = j.is_object();
    out += object ? '{' : '[';
    bool first = true;
    auto put = [&](const std::string* name, const json& v) {
        if (!first) out += ',';
        first = false;
        if (name) out += json(*name).dump() + ':';
        write(v, out);
    };
    static const std::string kind = "ty";
    if (object && j.contains(kind)) put(&kind, j[kind]);
    if (object) { for (const auto& [name, v] : j.items()) if (name != kind) put(&name, v); }
    else for (const json& v : j) put(nullptr, v);
    out += object ? '}' : ']';
}

std::string whole_file(int w, int h, double rate, double frames, json comps, json layers) {
    const json all = {{"v", "5.7.4"}, {"fr", rate}, {"ip", 0}, {"op", frames}, {"w", w}, {"h", h}, {"nm", "-"}, {"ddd", 0},
            {"assets", std::move(comps)}, {"layers", numbered(std::move(layers))}, {"markers", json::array()}};
    std::string out;
    write(all, out);
    return out;
}

// Discord's character is 196 x 196 with 60 frames a second, and Discord shows these parts of it: 0 to 23 it comes, to 120 it
// looks around, to 164 (after a click) a leaf falls, to 201 it goes.
constexpr int kSide = 196, kIn = 23, kOut = 180, kEnd = 201;
constexpr double kTall = 160;                          // the larger side of a theme's character

std::string peek(const Animation& character, const Animation* particles, int corner, bool turned) {
    const bool left = corner % 2 == 0, top = corner < 2;
    json comps = json::array(), all = json::array();
    repeated(comps, character, "character", 60, kEnd);
    const double by = kTall / std::max(character.w, character.h) * 100;
    // In its corner, and out of sight beyond it.
    const double half_w = character.w * by / 200, half_h = character.h * by / 200;
    auto at = [&](double out) {
        const double x = kSide - half_w + out * (half_w * 2 + 10), y = kSide - half_h + out * (half_h * 2 + 10);
        return json{plain(left ? kSide - x : x), plain(top ? kSide - y : y), 0};
    };
    // A file for all corners is drawn for the one at the bottom right, and turned over for the others, as Discord's is.
    const double sx = turned && left ? -by : by, sy = turned && top ? -by : by;
    all.push_back(shown("character", character.w, character.h, 0, kEnd, 0,
        {{"o", still(100)}, {"r", still(0)}, {"a", still({plain(character.w / 2.0), plain(character.h / 2.0), 0})}, {"s", still({plain(sx), plain(sy), 100})},
         {"p", moving({key(0, at(1)), key(kIn, at(0)), key(kOut, at(0)), last(kEnd - 1, at(1))})}}));
    if (particles) {
        repeated(comps, *particles, "particle", 60, 60);
        constexpr int kCount = 8;
        constexpr double kAcross = 30, kRoom = kAcross * 0.7072;       // half of its diagonal, as it turns
        const double size = kAcross / std::max(particles->w, particles->h) * 100;
        for (int i = 0; i < kCount; i++) {
            const double turn = (i * 5 % kCount + 0.5) / kCount * 1.5707963267948966, from = 20 + i * 12;
            // Not past the picture's edge: Discord cuts it off there.
            const double far = std::min({120.0 + 20 * (i % 3), (kSide - half_w - kRoom) / std::cos(turn), (kSide - half_h - kRoom) / std::sin(turn)});
            auto to = [&](double d) {
                // (the middle of a flat or narrow character is nearer to its own edge than a particle has room)
                const double x = std::min(kSide - half_w - std::cos(turn) * d, kSide - kRoom), y = std::min(kSide - half_h - std::sin(turn) * d, kSide - kRoom);
                return json{plain(left ? kSide - x : x), plain(top ? kSide - y : y), 0};
            };
            all.push_back(shown("particle", particles->w, particles->h, from, from + 60, from,
                {{"a", still({plain(particles->w / 2.0), plain(particles->h / 2.0), 0})}, {"s", still({plain(size), plain(size), 100})},
                 {"r", moving({key(from, {i % 2 ? -30 : 30}), last(from + 59, {i % 2 ? 60 : -60})})},
                 {"o", moving({key(from, {0}), key(from + 12, {100}), key(from + 40, {100}), last(from + 59, {0})})},
                 {"p", moving({key(from, to(30), 0.2, 0.5), last(from + 59, to(far))})}}));
        }
    }
    return whole_file(kSide, kSide, 60, kEnd, std::move(comps), std::move(all));
}

// The boost row: 224 x 32, 30 frames a second. Discord shows frame 0 to 76 once and then 76 to 376 over and over.
std::string row(const Animation& a) {
    constexpr int kW = 224, kH = 32, kFrames = 376;
    json comps = json::array();
    repeated(comps, a, "row", 30, kFrames);
    const double by = std::min((double)kW / a.w, (double)kH / a.h) * 100;
    json all = json::array({shown("row", a.w, a.h, 0, kFrames, 0,
        {{"o", still(100)}, {"r", still(0)}, {"p", still({kW / 2, kH / 2, 0})}, {"a", still({plain(a.w / 2.0), plain(a.h / 2.0), 0})},
         {"s", still({plain(by), plain(by), 100})}})});
    return whole_file(kW, kH, 30, kFrames, std::move(comps), std::move(all));
}

std::string lower(std::string s) {
    for (char& c : s) if (c >= 'A' && c <= 'Z') c = (char)(c + 32);
    return s;
}

}  // namespace

std::string read_lottie(const std::string& file, double rate, const std::string& prefix, int max_layers, Animation& out) {
    if (file.size() > kMaxFile) return "too big";
    if (file.starts_with("\x89PNG")) return "a picture: only a Lottie animation can be used here";
    if (too_deep(file)) return kDamaged;
    const json j = json::parse(file, nullptr, false);
    if (j.is_discarded()) return "not a Lottie animation";
    try {
        Animation a;
        Reader(j, rate, prefix, max_layers).run(a);
        out = std::move(a);
        return "";
    } catch (const Bad& b) {
        return b.why;
    } catch (const json::exception&) {
        return kDamaged;
    }
}

Boost load(const json& theme, const theme_assets::Read& read, std::vector<std::string>& notes) {
    Boost out;
    const auto it = theme.find("boost");
    if (it == theme.end()) return out;
    const json files = it->is_string() ? json{{"character", *it}} : *it;
    if (!files.is_object()) { notes.push_back("\"boost\" is not a file, or a list of names and files"); return out; }
    size_t left = kMaxAll;
    // "" in `why`, or why this one can't be used. Nothing at all for a name that isn't there.
    auto get = [&](const char* name, double rate, int max_layers) -> std::shared_ptr<Animation> {
        const auto f = files.find(name);
        if (f == files.end()) return nullptr;
        std::string why, bytes;
        auto a = std::make_shared<Animation>();
        if (!f->is_string()) why = "no file";
        else {
            const std::string path = f->get<std::string>();
            if (!theme_assets::good_path_in(path, "art/", lower(path).ends_with(".png") ? ".png" : ".json")) why = "it has to be a .json in the folder \"art\"";
            else if ((why = read(path, std::min(kMaxFile, left), bytes)).empty()) {
                left -= std::min(left, bytes.size());
                why = read_lottie(bytes, rate, std::string(name) + "-", max_layers, *a);
            }
        }
        if (why.empty()) return a;
        notes.push_back("boost \"" + std::string(name) + "\" left out: " + why);
        return nullptr;
    };
    int unknown = 0;
    for (const auto& [name, file] : files.items())
        if (name != "character" && name != "particles" && name != "row" && std::none_of(kCornerNames, kCornerNames + CORNERS, [&](const char* c) { return name == c; })) unknown++;
    if (unknown) notes.push_back("unknown names in \"boost\": " + std::to_string(unknown));
    const auto character = get("character", 60, kMaxLayers), particles = get("particles", 60, kMaxParticleLayers);
    for (int i = 0; i < CORNERS; i++) {
        const auto own = get(kCornerNames[i], 60, kMaxLayers);
        if (own || character) out.corner[i] = std::make_shared<const std::string>(peek(own ? *own : *character, particles.get(), i, !own));
    }
    if (particles && !out.peeks()) notes.push_back("boost \"particles\" needs a \"character\"");
    if (const auto a = get("row", 30, kMaxLayers)) out.row = std::make_shared<const std::string>(row(*a));
    return out;
}

}  // namespace theme_lottie
