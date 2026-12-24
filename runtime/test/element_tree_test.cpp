// The element tree interpreter (ui/element_tree.h) without Phoenix: a fake widget adapter records
// what the interpreter asks for, one line per call. Built and run by test/element_tree_test.sh.
#include <chrono>
#include <cstdio>
#include <string>
#include <vector>
#include "ui/element_tree.h"

using nlohmann::json;
using element_tree::TreeStyle;
using element_tree::InputSync;

static int g_checks = 0, g_failed = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_failed++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)
static void check_eq(const std::string& got, const std::string& want, int line) {
    g_checks++;
    if (got != want) { g_failed++; printf("FAIL line %d\n  got:  %s\n  want: %s\n", line, got.c_str(), want.c_str()); }
}
#define CHECK_EQ(got, want) check_eq((got), (want), __LINE__)

// A style as one short string: only the keys that are set, in a fixed order.
static std::string describe(const TreeStyle& s) {
    std::string o;
    char b[96];
    auto add = [&](const char* fmt, auto... v) { snprintf(b, sizeof b, fmt, v...); o += (o.empty() ? "" : " "); o += b; };
    auto edges = [&](const char* k, const TreeStyle::Edges& e) {
        if (!(e.set[0] || e.set[1] || e.set[2] || e.set[3])) return;
        std::string x;
        for (int i = 0; i < 4; i++) { if (i) x += ","; if (e.set[i]) { snprintf(b, sizeof b, "%g", e.v[i]); x += b; } else x += "_"; }
        add("%s=%s", k, x.c_str());
    };
    if (s.has_color) add("color=%08x", s.color);
    if (s.has_size) add("size=%g", s.size);
    if (s.has_weight) add("weight=%g", s.weight);
    edges("p", s.p);
    edges("m", s.m);
    if (s.full_width) add("fullWidth");
    if (s.has_w) add("w=%g", s.w);
    if (s.has_h) add("h=%g", s.h);
    if (s.has_bg) add("bg=%08x", s.bg);
    if (s.has_radius) add("radius=%g", s.radius);
    if (s.center) add("center");
    if (s.justify >= 0) add("justify=%d", s.justify);
    if (s.align >= 0) add("align=%d", s.align);
    if (s.pointer) add("pointer");
    if (s.has_maxh) add("maxh=%g", s.maxh);
    if (s.pos >= 0) add("pos=%d", s.pos);
    edges("inset", s.inset);
    if (s.clip) add("clip");
    if (s.scroll) add("scroll=%s", s.sid);
    if (s.has_layer) add("layer=%g", s.layer);
    if (s.has_gap) add("gap=%g", s.gap);
    return o;
}

struct Fake {
    struct Box { int id = -1; };
    struct Field { int id = 0; std::string text; };
    std::vector<std::string> log;
    int boxes = 0, fields_made = 0;
    Field* last = nullptr;   // the newest field, so a test can "type" into it
    bool have_fields = true;
    void say(const std::string& s) { log.push_back(s); }
    static std::string n(const Box& b) { return "b" + std::to_string(b.id); }

    void column(Box& b) { b.id = boxes++; say(n(b) + "=col"); }
    void row(Box& b) { b.id = boxes++; say(n(b) + "=row"); }
    void gap(Box& b, float px) { char s[32]; snprintf(s, sizeof s, " gap %g", px); say(n(b) + s); }
    void text(Box& b, const std::string& s) { say(n(b) + " text '" + s + "'"); }
    void add(Box& p, Box& c, const TreeStyle& st) { say(n(p) + " add " + n(c) + (st.has_layer ? " layer=" + std::to_string((int)st.layer) : "")); }
    void style(Box& b, const TreeStyle& st) { if (st.any) say(n(b) + " style [" + describe(st) + "]"); }
    void press(Box& b, uint64_t id, element_tree::Click) { say(n(b) + " press " + std::to_string(id)); }
    void pointer(Box& b) { say(n(b) + " pointer"); }
    void hover(Box& b, uint64_t id) { say(n(b) + " hover " + std::to_string(id)); }
    bool fields(void*, void*) { return have_fields; }
    void field_new(Field& f, void*, void*) { f.id = ++fields_made; last = &f; say("field" + std::to_string(f.id) + " new"); }
    bool field_text(void*, Field& f, std::string& out) { out = f.text; return true; }
    void field_set(void*, Field& f, const std::string& v) { f.text = v; say("field" + std::to_string(f.id) + " set '" + v + "'"); }
    void input(Box& p, Field& f, const std::string& ph, const TreeStyle& st) {
        say(n(p) + " input field" + std::to_string(f.id) + " ph='" + ph + "'" + (st.any ? " " + describe(st) : ""));
    }
};

static void click(uint8_t*, uint64_t) {}

static std::string run(Fake& w, element_tree::Tree<Fake>& t, const json& j, element_tree::Click c = &click) {
    w.log.clear();
    w.boxes = 0;   // each build numbers its boxes from b0
    Fake::Box root;
    t.build(root, j, 0, c);
    std::string o;
    for (auto& l : w.log) o += (o.empty() ? "" : "; ") + l;
    return o;
}

static void test_layout() {
    Fake w;
    element_tree::Tree<Fake> t(w);
    // a plain column with unstyled text: the text goes straight in
    CHECK_EQ(run(w, t, json::parse(R"({"t":"div","c":[{"t":"text","s":"hi"}]})")), "b0=col; b0 text 'hi'");
    // a row: gap before the children, the style after them, then the listeners (ptr defaults on)
    CHECK_EQ(run(w, t, json::parse(R"({"t":"div","dir":"row","st":{"gap":8,"bg":4278190335},"click":7,"hv":1,
        "c":[{"t":"text","s":"a"},{"t":"div","c":[]}]})")),
        "b0=row; b0 gap 8; b0 text 'a'; b1=col; b0 add b1; b0 style [bg=ff0000ff gap=8]; b0 press 7; b0 pointer; b0 hover 7");
    // ptr 0: hover only; no click callback: no listeners at all
    CHECK_EQ(run(w, t, json::parse(R"({"click":3,"ptr":0,"hv":1})")), "b0=col; b0 hover 3");
    CHECK_EQ(run(w, t, json::parse(R"({"click":3,"hv":1})"), nullptr), "b0=col");
    // styled text gets its own column; "upper" is applied to the text only
    CHECK_EQ(run(w, t, json::parse(R"({"c":[{"t":"text","s":"Ab","st":{"upper":1,"size":12}}]})")),
        "b0=col; b1=col; b1 text 'AB'; b1 style [size=12]; b0 add b1");
    // a style with only unknown keys still makes a span (as before: the "st" object is not empty)
    CHECK_EQ(run(w, t, json::parse(R"({"c":[{"t":"text","s":"x","st":{"nope":1}}]})")),
        "b0=col; b1=col; b1 text 'x'; b1 style []; b0 add b1");
}

static void test_layout_more() {
    Fake w;
    element_tree::Tree<Fake> t(w);
    // empty texts and non-object children are skipped
    CHECK_EQ(run(w, t, json::parse(R"({"c":[{"t":"text","s":""},5,"x",{"t":"text","s":"y"}]})")), "b0=col; b0 text 'y'");
    // "layer" (zIndex) reaches the parent's add for div children
    CHECK_EQ(run(w, t, json::parse(R"({"c":[{"st":{"layer":3}}]})")), "b0=col; b1=col; b1 style [layer=3]; b0 add b1 layer=3");
    // "upper" on a div is not a text transform there (only text children read it)
    CHECK_EQ(run(w, t, json::parse(R"({"st":{"upper":1},"c":[{"t":"text","s":"lo"}]})")), "b0=col; b0 text 'lo'; b0 style []");
}

// "ptr" / "hv" from cinder/ui.js's handlers(): onClick / onContextMenu ask for a mouse-down
// listener and a pointer cursor, onMouseEnter / onMouseLeave for a hover listener. Descriptions
// from before them have only "click", which means a click.
static void test_listeners() {
    Fake w;
    element_tree::Tree<Fake> t(w);
    // an older description: "click" alone is a press with the pointer cursor, no hover
    CHECK_EQ(run(w, t, json::parse(R"({"click":5})")), "b0=col; b0 press 5; b0 pointer");
    // what ui.js sends for onClick: ptr 1, no hv
    CHECK_EQ(run(w, t, json::parse(R"({"click":5,"ptr":1})")), "b0=col; b0 press 5; b0 pointer");
    // hover only (ptr 0, hv 1): no press and no pointer cursor
    CHECK_EQ(run(w, t, json::parse(R"({"click":5,"ptr":0,"hv":1})")), "b0=col; b0 hover 5");
    // ptr 0 without hv: nothing
    CHECK_EQ(run(w, t, json::parse(R"({"click":5,"ptr":0})")), "b0=col");
    // no id (0): nothing, whatever ptr and hv say
    CHECK_EQ(run(w, t, json::parse(R"({"click":0,"ptr":1,"hv":1})")), "b0=col");
    // listeners come after the style, so the cursor byte is written last; a child's go on the child
    CHECK_EQ(run(w, t, json::parse(R"({"st":{"p":[1,1,1,1]},"c":[{"click":9,"hv":1}],"click":8})")),
        "b0=col; b1=col; b1 press 9; b1 pointer; b1 hover 9; b0 add b1; b0 style [p=1,1,1,1]; b0 press 8; b0 pointer");
}

// What cinder/ui.js's text wrapping (merged plain runs; a block of only plain text as a column)
// relies on here: a column holding one unstyled text puts the text straight in the column, where
// it takes the column's width and wraps; a row keeps it as a run; a styled run gets its own column.
static void test_text_blocks() {
    Fake w;
    element_tree::Tree<Fake> t(w);
    CHECK_EQ(run(w, t, json::parse(R"({"t":"div","dir":"col","c":[{"t":"text","s":"a long explanation"}]})")),
        "b0=col; b0 text 'a long explanation'");
    CHECK_EQ(run(w, t, json::parse(R"({"t":"div","dir":"row","c":[{"t":"text","s":"one line"}]})")),
        "b0=row; b0 text 'one line'");
    // an unknown "dir" is a column, as is none
    CHECK_EQ(run(w, t, json::parse(R"({"dir":"grid","c":[{"t":"text","s":"x"}]})")), "b0=col; b0 text 'x'");
    // runs in order, plain and styled mixed
    CHECK_EQ(run(w, t, json::parse(R"({"dir":"row","c":[{"t":"text","s":"a"},{"t":"text","s":"b","st":{"weight":700}},{"t":"text","s":"c"}]})")),
        "b0=row; b0 text 'a'; b1=col; b1 text 'b'; b1 style [weight=700]; b0 add b1; b0 text 'c'");
}

static void test_depth_cap() {
    Fake w;
    element_tree::Tree<Fake> t(w);
    json leaf = json::parse(R"({"t":"text","s":"deep"})");
    json n = {{"c", json::array({leaf})}};
    for (int i = 0; i < 30; i++) n = {{"c", json::array({n})}};
    run(w, t, n);
    // children are read down to depth 24 (the 25th box has none): 25 boxes, no text
    int cols = 0, texts = 0;
    for (auto& l : w.log) { cols += l.find("=col") != std::string::npos; texts += l.find("text") != std::string::npos; }
    CHECK(cols == 25);
    CHECK(texts == 0);
}

static void test_style() {
    auto d = [](const char* s) { return describe(element_tree::parse_style(json::parse(s))); };
    CHECK_EQ(d(R"({})"), "");
    CHECK(!element_tree::parse_style(json::parse("{}")).any);
    CHECK(element_tree::parse_style(json::parse(R"({"zz":1})")).any);
    CHECK_EQ(d(R"({"color":4294967295,"size":14,"weight":600})"), "color=ffffffff size=14 weight=600");
    CHECK_EQ(d(R"({"p":[1,2,3,4],"m":[1,null,3,"x"],"inset":[null,0,null,4]})"), "p=1,2,3,4 m=1,_,3,_ inset=_,0,_,4");
    CHECK_EQ(d(R"({"p":[1,2,3]})"), "");                                   // not 4 sides: ignored
    CHECK_EQ(d(R"({"fullWidth":1,"w":10,"h":20})"), "fullWidth w=10 h=20");
    CHECK_EQ(d(R"({"justify":8,"align":6})"), "justify=8 align=6");
    CHECK_EQ(d(R"({"justify":9,"align":-1})"), "");                        // out of taffy's range
    CHECK_EQ(d(R"({"justify":4.7})"), "justify=4");
    CHECK_EQ(d(R"({"center":1,"pointer":1,"clip":1,"maxh":300,"radius":4})"), "radius=4 center pointer maxh=300 clip");
    CHECK_EQ(d(R"({"pos":1})"), "pos=1");
    CHECK_EQ(d(R"({"pos":2})"), "");
    CHECK_EQ(d(R"({"scroll":1,"sid":"s12"})"), "scroll=s12");
    CHECK_EQ(d(R"({"scroll":1})"), "");                                   // no id: no scrolling
    CHECK_EQ(d(R"({"scroll":0,"sid":"s12"})"), "");
    CHECK_EQ(d(R"({"scroll":1,"sid":"abcdefghijklmnopqrstuvw"})"), "scroll=abcdefghijklmnopqrstuvw");   // 23 bytes
    CHECK_EQ(d(R"({"scroll":1,"sid":"abcdefghijklmnopqrstuvwx"})"), "");  // 24: too long for an inline SmolStr
    CHECK_EQ(d(R"({"layer":2,"gap":6,"color":"red"})"), "layer=2 gap=6");
}

static void test_input_sync() {
    InputSync s;
    s.synced = s.pushed = "";
    // typing: reported, and remembered as sent
    CHECK(s.step("h", false, "") == InputSync::kReport);
    CHECK(s.step("hi", false, "") == InputSync::kReport);
    // JS echoes an older text while typing has gone further: not pushed back
    CHECK(s.step("hi", true, "h") == InputSync::kNone);
    // JS catches up: nothing to do, and the sent list is cleared
    CHECK(s.step("hi", true, "hi") == InputSync::kNone);
    CHECK(s.sent.empty());
    // a new value from JS (controlled input): pushed into the field
    CHECK(s.step("hi", true, "reset") == InputSync::kPush);
    CHECK(s.synced == "reset" && s.pushed == "reset");
    // the same value again: nothing
    CHECK(s.step("reset", true, "reset") == InputSync::kNone);
    // at most 8 sent texts are remembered
    for (int i = 0; i < 12; i++) s.step("t" + std::to_string(i), false, "");
    CHECK(s.sent.size() == 8 && s.sent.front() == "t4");
}

// The "sent" list (the last texts reported to JS) in more detail.
static void test_input_sent() {
    {   // a stale "v" that is not the newest report: JS is behind, the field and the list stay
        InputSync s;
        s.step("h", false, ""); s.step("hi", false, ""); s.step("hip", false, "");
        CHECK(s.step("hip", true, "h") == InputSync::kNone);
        CHECK(s.sent.size() == 3 && s.synced == "hip");
        CHECK(s.step("hip", true, "hi") == InputSync::kNone);
        CHECK(s.sent.size() == 3);
        // then it catches up with the newest: the list is cleared
        CHECK(s.step("hip", true, "hip") == InputSync::kNone);
        CHECK(s.sent.empty());
    }
    {   // a push clears the list: an older report sent again afterwards is a new value
        InputSync s;
        s.step("a", false, ""); s.step("ab", false, "");
        CHECK(s.step("ab", true, "x") == InputSync::kPush);
        CHECK(s.sent.empty() && s.synced == "x" && s.pushed == "x");
        CHECK(s.step("x", true, "a") == InputSync::kPush);
        CHECK(s.synced == "a");
    }
    {   // a value older than the last 8 reports is no longer known as an echo: pushed
        InputSync s;
        for (int i = 0; i <= 8; i++) s.step("t" + std::to_string(i), false, "");   // t0..t8 reported
        CHECK(s.sent.size() == 8 && s.sent.front() == "t1");
        CHECK(s.step("t8", true, "t1") == InputSync::kNone);   // still in the list
        CHECK(s.step("t8", true, "t0") == InputSync::kPush);   // dropped from it
    }
    {   // typing and a stale "v" in the same build: the typing is reported, the field kept
        InputSync s;
        s.step("h", false, "");
        CHECK(s.step("hi", true, "h") == InputSync::kReport);
        CHECK(s.synced == "hi" && s.pushed == "h");
        CHECK(s.sent.size() == 1 && s.sent.back() == "hi");   // "h" caught up: only "hi" is pending
        // JS still says "h" next build: no push over "hi"
        CHECK(s.step("hi", true, "h") == InputSync::kNone);
    }
    {   // without a "v" (an uncontrolled input) nothing is ever pushed, and pushed stays
        InputSync s;
        s.synced = s.pushed = "start";
        CHECK(s.step("start", false, "") == InputSync::kNone);
        CHECK(s.step("started", false, "") == InputSync::kReport);
        CHECK(s.pushed == "start");
    }
    {   // "v" equal to the field (JS set what is there already): no push
        InputSync s;
        s.step("q", false, "");
        s.sent.clear();
        CHECK(s.step("q", true, "q") == InputSync::kNone);
        CHECK(s.pushed == "q");
    }
}

static std::vector<std::pair<std::string, std::string>> g_heard;
static void heard(const std::string& id, const std::string& text) { g_heard.push_back({id, text}); }

static void test_inputs() {
    Fake w;
    element_tree::Tree<Fake> t(w);
    json in = json::parse(R"({"c":[{"t":"input","id":"q","ph":"Search","v":"","st":{"w":100}}]})");
    // no App/Window: the placeholder is drawn as text
    CHECK_EQ(run(w, t, in), "b0=col; b0 text 'Search'");
    t.set_context((void*)1, (void*)2);
    w.have_fields = false;   // the build has no text fields
    CHECK_EQ(run(w, t, in), "b0=col; b0 text 'Search'");
    w.have_fields = true;
    t.set_input_listener(&heard);
    // first draw makes the field; later draws reuse it
    CHECK_EQ(run(w, t, in), "b0=col; field1 new; b0 input field1 ph='Search' w=100");
    CHECK_EQ(run(w, t, in), "b0=col; b0 input field1 ph='Search' w=100");
    CHECK(w.fields_made == 1);
    Fake::Box b;
    w.boxes = 0;
    w.column(b);   // b0
    // a controlled value from JS that differs from the field: pushed into it
    w.log.clear();
    t.input(b, json::parse(R"({"t":"input","id":"q","v":"abc"})"));
    CHECK_EQ(w.log.size() == 2 ? w.log[0] : "", "field1 set 'abc'");
    CHECK(g_heard.empty());
    // an input first drawn with a value: the field starts with it, nothing is reported
    w.log.clear();
    t.input(b, json::parse(R"({"t":"input","id":"r","v":"pre"})"));
    CHECK_EQ(w.log.size() == 3 ? w.log[1] : "", "field2 set 'pre'");
    // the user types: reported once, with the id
    w.last->text = "prex";
    t.input(b, json::parse(R"({"t":"input","id":"r","v":"pre"})"));
    CHECK(g_heard.size() == 1 && g_heard[0].first == "r" && g_heard[0].second == "prex");
    // JS re-renders with the typed text: nothing pushed, nothing reported
    w.log.clear();
    t.input(b, json::parse(R"({"t":"input","id":"r","v":"prex"})"));
    CHECK(g_heard.size() == 1 && w.log.size() == 1);
    // typing ran ahead of a slow JS ("prexy" typed, JS still says "prex"): the field is not reset
    w.last->text = "prexy";
    t.input(b, json::parse(R"({"t":"input","id":"r","v":"prex"})"));
    w.log.clear();
    t.input(b, json::parse(R"({"t":"input","id":"r","v":"prex"})"));
    CHECK(g_heard.size() == 2 && w.log.size() == 1 && w.last->text == "prexy");
    // no id: drawn as text even with fields
    w.log.clear();
    t.input(b, json::parse(R"({"t":"input","v":"val"})"));
    CHECK_EQ(w.log.empty() ? "" : w.log.back(), "b0 text 'val'");
}

// The interpreter's own cost per node, over an adapter that does nothing: what it adds to the gpui
// calls (which do the real work). A row with a styled and a plain text, like a settings row.
struct Null {
    struct Box {};
    struct Field {};
    int calls = 0;
    void column(Box&) { calls++; }
    void row(Box&) { calls++; }
    void gap(Box&, float) {}
    void text(Box&, const std::string&) { calls++; }
    void add(Box&, Box&, const TreeStyle&) {}
    void style(Box&, const TreeStyle& st) { calls += st.any; }
    void press(Box&, uint64_t, element_tree::Click) {}
    void pointer(Box&) {}
    void hover(Box&, uint64_t) {}
    bool fields(void*, void*) { return false; }
    void field_new(Field&, void*, void*) {}
    bool field_text(void*, Field&, std::string&) { return false; }
    void field_set(void*, Field&, const std::string&) {}
    void input(Box&, Field&, const std::string&, const TreeStyle&) {}
};

static void bench() {
    Null w;
    element_tree::Tree<Null> t(w);
    json row = json::parse(R"({"t":"div","dir":"row","st":{"gap":4,"p":[2,4,2,4],"bg":4278190335,"radius":4},
        "click":1,"c":[{"t":"text","s":"label","st":{"size":12,"color":4294967295}},{"t":"text","s":"plain"}]})");
    json tree = {{"t", "div"}, {"c", json::array()}};
    for (int i = 0; i < 50; i++) tree["c"].push_back(row);
    const int nodes = 1 + 50 * 3, reps = 2000;
    auto t0 = std::chrono::steady_clock::now();
    for (int r = 0; r < reps; r++) { Null::Box b; t.build(b, tree, 0, &click); }
    double us = std::chrono::duration<double, std::micro>(std::chrono::steady_clock::now() - t0).count();
    printf("interpreter alone: %.3f us per node, %.0f us per %d-node tree (%d adapter calls)\n",
           us / reps / nodes, us / reps, nodes, w.calls / reps);
}

int main() {
    test_layout();
    test_layout_more();
    test_listeners();
    test_text_blocks();
    test_depth_cap();
    test_style();
    test_input_sync();
    test_input_sent();
    test_inputs();
    bench();
    printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
