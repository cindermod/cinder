#pragma once
// Plugin element trees: the interpreter. Reads a description made by js/cinder/ui.js,
//   {"t":"div","dir":"row"|"col","st":{...},"click":id,"c":[...]} or {"t":"text","s":"...","st":{...}}
// and says what to build in widget terms (a row, a text, a style, an input) to a widget adapter
// (ui/native_page.cpp's GpuiWidgets builds it out of Phoenix's Div functions). It knows nothing of
// Phoenix's memory, so test/element_tree_test.cpp drives it with a fake adapter.
#include <algorithm>
#include <cctype>
#include <cstdint>
#include <cstring>
#include <deque>
#include <string>
#include <unordered_map>
#include "json.hpp"

namespace element_tree {

// "st" of a node, read once: every key the adapter can apply. Unset keys stay unset (the Div keeps
// its default). Values are taken as the description gives them; ranges are checked here.
struct TreeStyle {
    struct Edges { bool set[4] = {}; float v[4] = {}; };
    bool any = false;   // the description had an "st" with at least one key
    bool has_color = false, has_size = false, has_weight = false, has_w = false, has_h = false, has_bg = false,
         has_radius = false, has_maxh = false, has_layer = false, has_gap = false;
    uint32_t color = 0, bg = 0;
    float size = 0, weight = 0, w = 0, h = 0, radius = 0, maxh = 0, gap = 0;
    double layer = 0;
    Edges p, m, inset;
    bool full_width = false, center = false, pointer = false, clip = false, scroll = false;
    int justify = -1, align = -1, pos = -1;   // -1: unset
    char sid[24] = {};                         // scroll id, at most 23 bytes ("" = none)
};

inline bool num(const nlohmann::json& st, const char* k, float& out) {
    auto it = st.find(k);
    if (it == st.end() || !it->is_number()) return false;
    out = it->get<float>();
    return true;
}
inline void edges(TreeStyle::Edges& e, const nlohmann::json& st, const char* k) {
    auto it = st.find(k);
    if (it == st.end() || !it->is_array() || it->size() != 4) return;
    for (int i = 0; i < 4; i++)
        if ((*it)[i].is_number()) { e.set[i] = true; e.v[i] = (*it)[i].get<float>(); }
}

inline TreeStyle parse_style(const nlohmann::json& st) {
    TreeStyle s;
    if (!st.is_object() || st.empty()) return s;
    s.any = true;
    float v;
    if (num(st, "color", v)) { s.has_color = true; s.color = st["color"].get<uint32_t>(); }
    if (num(st, "size", v)) { s.has_size = true; s.size = v; }
    if (num(st, "weight", v)) { s.has_weight = true; s.weight = v; }
    edges(s.p, st, "p");
    edges(s.m, st, "m");
    s.full_width = st.value("fullWidth", 0) != 0;
    if (num(st, "w", v)) { s.has_w = true; s.w = v; }
    if (num(st, "h", v)) { s.has_h = true; s.h = v; }
    if (num(st, "bg", v)) { s.has_bg = true; s.bg = st["bg"].get<uint32_t>(); }
    if (num(st, "radius", v)) { s.has_radius = true; s.radius = v; }
    s.center = st.value("center", 0) != 0;
    // taffy's enums: JustifyContent start 0, end 1, flex-start 2, flex-end 3, center 4, stretch 5,
    // space-between 6, space-evenly 7, space-around 8; AlignItems ... center 4, baseline 5, stretch 6.
    if (num(st, "justify", v) && v >= 0 && v <= 8) s.justify = (int)(uint8_t)v;
    if (num(st, "align", v) && v >= 0 && v <= 6) s.align = (int)(uint8_t)v;
    s.pointer = st.value("pointer", 0) != 0;
    if (num(st, "maxh", v)) { s.has_maxh = true; s.maxh = v; }
    if (num(st, "pos", v) && (v == 0 || v == 1)) s.pos = (int)v;
    if (auto it = st.find("inset"); it != st.end() && it->is_array() && it->size() == 4)
        for (int i = 0; i < 4; i++)
            if ((*it)[i].is_number()) { s.inset.set[i] = true; s.inset.v[i] = (*it)[i].get<float>(); }
    s.clip = st.value("clip", 0) != 0;
    // Scrolling needs a stable id (from cinder/ui.js), at most 23 bytes so it stays inline.
    std::string sid = st.value("sid", std::string());
    if (st.value("scroll", 0) && !sid.empty() && sid.size() < sizeof s.sid) {
        s.scroll = true;
        memcpy(s.sid, sid.data(), sid.size());
    }
    if (auto it = st.find("layer"); it != st.end() && it->is_number()) { s.has_layer = true; s.layer = it->get<double>(); }
    if (st.contains("gap") && st["gap"].is_number()) { s.has_gap = true; s.gap = st["gap"].get<float>(); }
    return s;
}

// A text input's two-way sync with JS ({"t":"input","id":..,"ph":..,"v":..}). Every build compares
// the field's text with the last text reported: a change is typing and goes to JS (onChange); a "v"
// from JS that differs from both is pushed into the field (a controlled value). "sent" holds the
// last texts reported: a "v" found there is JS catching up with typing that has gone further since,
// not a new value, and must not overwrite the field.
struct InputSync {
    std::string synced, pushed;
    std::deque<std::string> sent;
    enum Act { kNone, kReport, kPush };
    // cur: the field's text now; v: the description's value when has_v.
    Act step(const std::string& cur, bool has_v, const std::string& v) {
        bool echo = has_v && std::find(sent.begin(), sent.end(), v) != sent.end();
        if (has_v && !sent.empty() && v == sent.back()) sent.clear();   // JS caught up
        if (cur != synced) {
            synced = cur;
            sent.push_back(cur);
            if (sent.size() > 8) sent.pop_front();
            if (has_v) pushed = v;
            return kReport;
        }
        if (has_v && v != pushed && v != cur && !echo) {
            synced = pushed = v;
            sent.clear();
            return kPush;
        }
        if (has_v) pushed = v;
        return kNone;
    }
};

using Click = void (*)(uint8_t* div, uint64_t id);
constexpr int kMaxDepth = 24;

// The interpreter, over a widget adapter W:
//   W::Box (a box being built), W::Field (a text field's entity, kept for the session),
//   column(Box&), row(Box&), gap(Box&, float), text(Box&, const std::string&),
//   add(Box& parent, Box& child, const TreeStyle& child_style), style(Box&, const TreeStyle&),
//   press(Box&, uint64_t id, Click), pointer(Box&) (a pointer cursor), hover(Box&, uint64_t id),
//   fields(app, window), field_new(Field&, app, window), field_text(app, Field&, std::string&),
//   field_set(app, Field&, const std::string&), input(Box& parent, Field&, placeholder, const TreeStyle&).
// One instance lives for the session (its text inputs are kept by id).
template <class W>
class Tree {
public:
    explicit Tree(W& w) : w_(w) {}
    void set_context(void* app, void* window) { app_ = app; window_ = window; }
    void set_input_listener(void (*fn)(const std::string& id, const std::string& text)) { input_cb_ = fn; }

    // Builds n into out; returns n's style (its parent needs "layer").
    TreeStyle build(typename W::Box& out, const nlohmann::json& n, int depth, Click click) {
        static const nlohmann::json kEmpty = nlohmann::json::object();
        const nlohmann::json& st = n.contains("st") && n["st"].is_object() ? n["st"] : kEmpty;
        TreeStyle s = parse_style(st);
        if (n.value("dir", std::string("col")) == "row") w_.row(out); else w_.column(out);
        if (s.has_gap) w_.gap(out, s.gap);
        if (n.contains("c") && n["c"].is_array() && depth < kMaxDepth) {
            for (const auto& c : n["c"]) {
                if (!c.is_object()) continue;
                if (c.value("t", std::string()) == "text") {
                    std::string text = c.value("s", std::string());
                    if (text.empty()) continue;
                    const nlohmann::json& cst = c.contains("st") && c["st"].is_object() ? c["st"] : kEmpty;
                    if (cst.value("upper", 0)) for (auto& ch : text) ch = (char)toupper((unsigned char)ch);
                    TreeStyle ts = parse_style(cst);
                    if (!ts.any) { w_.text(out, text); continue; }
                    typename W::Box span;   // styled text: its own box carrying the text style (a
                    w_.column(span);        // column, so the text takes the parent's width and wraps)
                    w_.text(span, text);
                    w_.style(span, ts);
                    w_.add(out, span, TreeStyle{});
                } else if (c.value("t", std::string()) == "input") {
                    input(out, c);
                } else {
                    typename W::Box cd;
                    TreeStyle cs = build(cd, c, depth + 1, click);
                    w_.add(out, cd, cs);
                }
            }
        }
        uint64_t id = n.value("click", (uint64_t)0);
        w_.style(out, s);
        if (id && click) {
            // "ptr": onClick / onContextMenu (pointer cursor, mouse-down listener); "hv": onMouseEnter /
            // onMouseLeave (mouse-move listener). Older descriptions have neither: a click.
            if (n.value("ptr", 1) != 0) {
                w_.press(out, id, click);
                w_.pointer(out);
            }
            if (n.value("hv", 0) != 0) w_.hover(out, id);
        }
        return s;
    }

    // A text input: one field per id, made the first time the id is drawn and kept (like the
    // settings fields). Without the App and Window of the render (set_context) the placeholder, or
    // the value, is drawn as text.
    void input(typename W::Box& out, const nlohmann::json& n) {
        static const nlohmann::json kEmpty = nlohmann::json::object();
        std::string id = n.value("id", std::string());
        std::string ph = n.value("ph", std::string());
        bool has_v = n.contains("v") && n["v"].is_string();
        std::string v = has_v ? n["v"].get<std::string>() : std::string();
        if (id.empty() || !app_ || !window_ || !w_.fields(app_, window_)) {
            if (!ph.empty() || !v.empty()) w_.text(out, v.empty() ? ph : v);
            return;
        }
        Input*& f = inputs_[id];
        if (!f) {
            f = new Input{};
            w_.field_new(f->field, app_, window_);
            if (!v.empty()) w_.field_set(app_, f->field, v);
            f->sync.synced = f->sync.pushed = v;
        } else {
            std::string cur;
            if (w_.field_text(app_, f->field, cur)) {
                switch (f->sync.step(cur, has_v, v)) {
                    case InputSync::kReport: if (input_cb_) input_cb_(id, cur); break;
                    case InputSync::kPush: w_.field_set(app_, f->field, v); break;
                    case InputSync::kNone: break;
                }
            }
        }
        const nlohmann::json& st = n.contains("st") && n["st"].is_object() ? n["st"] : kEmpty;
        w_.input(out, f->field, ph, parse_style(st));
    }

private:
    struct Input { typename W::Field field; InputSync sync; };
    W& w_;
    std::unordered_map<std::string, Input*> inputs_;   // id -> field (kept for the session)
    void* app_ = nullptr;
    void* window_ = nullptr;
    void (*input_cb_)(const std::string& id, const std::string& text) = nullptr;
};

}  // namespace element_tree
