// The texts of plugins' elements, ui/native_page.cpp built against a pretend Phoenix: element functions that take a
// text as Phoenix's do (it is theirs then), a line cache that keeps clones of the texts for two frames as gpui's
// does, and an Arc<str> that counts, clones and drops the way Rust's does. A plugin that never shows the same text twice
// keeps showing its texts, and none of them stays in memory. With "old" the build has no SmolStr::new: then short texts
// are inside, and long ones are kept (ui/text_pool.h) until there is no more room for a new one.
// Run: runtime/test/plugin_texts_test.sh (Linux only)
#include <windows.h>
#include <malloc.h>
#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdarg>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <map>
#include <string>
#include <thread>
#include <vector>
#include "core/log.h"
#include "core/platform.h"
#include "core/plugins.h"
#include "core/symbols.h"
#include "ui/native_page.h"
#include "ui/ui_scale.h"

using std::string;

static int g_n = 0, g_bad = 0;
static void check(const char* what, bool ok) {
    g_n++;
    g_bad += !ok;
    printf("%s %s\n", ok ? "PASS" : "FAIL", what);
}
static string g_log;
void vp_log(const char* f, ...) {
    char b[512];
    va_list a;
    va_start(a, f);
    vsnprintf(b, sizeof b, f, a);
    va_end(a);
    g_log += string(b) + "\n";
}

// ---- SharedString: tag < 24 the text inside, 24 a &'static str, 25 an Arc<str> {strong, weak, bytes}, 0xff None
struct Str { uint8_t tag, in[7]; char* p; size_t n; };
static_assert(sizeof(Str) == 24);
static std::atomic<long> g_live{0};   // Arcs in memory
static size_t arc_size(size_t n) { return (16 + n + 7) & ~(size_t)7; }
static void smol_str_new(Str* out, const char* s, size_t n) {
    memset(out, 0, sizeof *out);
    if (n < 24) { out->tag = (uint8_t)n; memcpy((char*)out + 1, s, n); return; }
    char* a = (char*)malloc(arc_size(n));   // (freed below or by core/smolstr.cpp: the size is the block's)
    ((int64_t*)a)[0] = ((int64_t*)a)[1] = 1;
    memcpy(a + 16, s, n);
    out->tag = 25; out->p = a; out->n = n;
    g_live++;
}
static Str clone(const Str& s) {
    if (s.tag == 25 && __atomic_fetch_add((int64_t*)s.p, 1, __ATOMIC_RELAXED) <= 0) abort();   // a text that was already gone
    return s;
}
static void drop(Str& s) {
    if (s.tag == 25 && __atomic_fetch_sub((int64_t*)s.p, 1, __ATOMIC_RELEASE) == 1) {
        __atomic_thread_fence(__ATOMIC_ACQUIRE);
        if (__atomic_fetch_sub((int64_t*)(s.p + 8), 1, __ATOMIC_ACQ_REL) == 1) { free(s.p); g_live--; }
    }
    s.tag = 0xff;
}
static string read(const Str& s) {
    if (s.tag < 24) return string((const char*)&s + 1, s.tag);
    return s.tag == 24 ? string(s.p, s.n) : s.tag == 25 ? string(s.p + 16, s.n) : "(none)";
}
static void rust_dealloc(void* p, size_t size, size_t) {   // core/smolstr.cpp's way to free one
    if (size != arc_size(size - 16)) abort();
    free(p);
    g_live--;
}

// ---- the elements: the offsets of 2.0.101989
constexpr size_t kInter = 0x4f8, kStyleBox = 0x448, kElementId = 0x3c8, kLabel = 0xe8, kRole = 0x4f1, kHolder = 0x1d8;
struct Element { Str text{0xff, {}, nullptr, 0}, label{0xff, {}, nullptr, 0}; int role = 0xff; std::vector<Element*> kids; };
struct Div { void* rc; uint8_t* inter; uint8_t pad[0x30]; std::vector<Element*>* kids; uint8_t rest[0x40]; };
static_assert(sizeof(Div) == 0x88 && offsetof(Div, kids) == 0x40);
struct Any { Element* e; uint64_t rest[3]; };

static void* div_new(Div* out, const void*) {
    memset(out, 0, sizeof *out);
    out->inter = (uint8_t*)calloc(1, kInter);
    *(void**)(out->inter + kStyleBox) = calloc(1, 0x400);
    out->inter[kElementId] = out->inter[kLabel] = out->inter[kRole] = 0xff;
    out->kids = new std::vector<Element*>;
    return out;
}
static void* same(void* out, const void* self) { return memcpy(out, self, sizeof(Div)); }
static float g_gap = 0;
static void* gap(void* out, const void* self, float px) { g_gap = px; return memcpy(out, self, sizeof(Div)); }
static float g_zoom = 1;   // Discord's, in its spacing function
static float spacing(uint8_t token) { return (float)token * g_zoom; }
static std::vector<uint8_t> g_style;   // of the last Div that was done: the outermost one
static Element* made(Div* d) {   // a Div's into_any: moved out of
    Element* e = new Element;
    memcpy(&e->label, d->inter + kLabel, 24);
    e->role = d->inter[kRole];
    e->kids = std::move(*d->kids);
    const uint8_t* style = *(uint8_t**)(d->inter + kStyleBox);
    g_style.assign(style, style + 0x400);
    free(*(void**)(d->inter + kStyleBox));
    free(d->inter);
    delete d->kids;
    return e;
}
static void* div_into_any(Any* out, Div* self) { *out = {made(self), {}}; return out; }
static void* with(void* out, Div* self, Element* kid) { self->kids->push_back(kid); return memcpy(out, self, sizeof(Div)); }
static void* child_div(void* out, Div* self, Div* kid) { return with(out, self, made(kid)); }
static void* child_any(void* out, Div* self, Any* kid) { return with(out, self, kid->e); }
static void* child_str(void* out, Div* self, Str* s) {
    Element* e = new Element;
    e->text = *s;   // moved: the caller's is not dropped any more
    return with(out, self, e);
}
static void drop(Element* e) {
    for (Element* k : e->kids) drop(k);
    drop(e->text);
    drop(e->label);
    delete e;
}

// ---- text fields: the texts of them all, by their entities' numbers; text() makes a new string, as FieldState::text does
static std::deque<string> g_field_texts;   // g_typed: the first one's
static string& g_typed = g_field_texts.emplace_back();
static uint32_t g_fields_made = 0;
static void* field_state_new(void* out, void*, void*) {
    memset(out, 0, 0x20);
    *(uint32_t*)out = g_fields_made;
    if (g_fields_made++) g_field_texts.emplace_back();
    return out;
}
static void* entity_map_get(void*, uint32_t id, uint32_t) { return &g_field_texts[id]; }
// App::update_entity with FieldState::set_value's closure: {&String, the entity, &done}
struct SetValue { struct { size_t cap; const char* p; size_t n; }* text; const uint32_t* entity; uint8_t* done; };
static void set_value_call() {}
static void update_entity(void*, const void*, const char*, size_t, SetValue* env, const void*) {
    g_field_texts[*env->entity].assign(env->text->p, env->text->n);
    *env->done = 1;
}
static void* field_state_text(Str* out, string* f, void*) { smol_str_new(out, f->data(), f->size()); return out; }
static void* text_input_new(uint8_t* out, const void*) { memset(out, 0, 0x310); out[kHolder] = 0xff; return out; }
static void* text_input_placeholder(uint8_t* out, uint8_t* self, Str* s) {
    drop(*(Str*)(self + kHolder));
    memcpy(self + kHolder, s, sizeof *s);
    return memcpy(out, self, 0x310);
}
static void* child_text_input(void* out, Div* self, uint8_t* input) { return child_str(out, self, (Str*)(input + kHolder)); }
static void missing() { abort(); }

// Phoenix in memory: all that is looked at there is the vtable of set_value's closure, at 0x10.
static uint64_t g_exe[] = {0, 0, 0, 0x18, 8, 0, (uint64_t)&set_value_call};
static bool g_old = false;   // a build without SmolStr::new
uint8_t* cinder_symbol_opt(const char* name) {
    static const std::map<string, void*> f = {
        {"ui_div", (void*)&div_new}, {"ui_flex", (void*)&same}, {"ui_flex_col", (void*)&same}, {"ui_items_center", (void*)&same},
        {"ui_gap", (void*)&gap}, {"ui_spacing", (void*)&spacing}, {"ui_child_div", (void*)&child_div}, {"ui_child_any", (void*)&child_any},
        {"ui_child_str", (void*)&child_str}, {"ui_div_into_any", (void*)&div_into_any},
        {"ui_switch_new", (void*)&missing}, {"ui_switch_label", (void*)&missing}, {"ui_switch_description", (void*)&missing},
        {"ui_switch_row", (void*)&missing}, {"ui_button_new", (void*)&missing}, {"ui_child_button", (void*)&missing},
        {"ui_field_state_new", (void*)&field_state_new}, {"ui_entity_map_get", (void*)&entity_map_get},
        {"ui_field_state_text", (void*)&field_state_text}, {"ui_text_input_new", (void*)&text_input_new},
        {"ui_text_input_placeholder", (void*)&text_input_placeholder}, {"ui_child_text_input", (void*)&child_text_input},
        {"ui_update_entity", (void*)&update_entity}, {"ui_field_set_value_call", (void*)&set_value_call},
        {"rust_dealloc", (void*)&rust_dealloc}};
    if (!strcmp(name, "smol_str_new")) return g_old ? nullptr : (uint8_t*)&smol_str_new;
    auto it = f.find(name);
    return it == f.end() ? nullptr : (uint8_t*)it->second;
}
int64_t cinder_field_opt(const char* name, int64_t absent) {
    static const std::map<string, int64_t> f = {
        {"ui_style_box", kStyleBox}, {"ui_element_id", kElementId}, {"a11y_label", kLabel}, {"a11y_role", kRole},
        {"ui_switch_size", 0x260}, {"ui_switch_inner", 0x1f0}, {"ui_switch_slot", 0x248}, {"ui_button_size", 0x360},
        {"ui_button_slot", 0x2e8}, {"ui_text_input_size", 0x310},
        {"ui_field_set_value_vtable", 0x10}};
    auto it = f.find(name);
    return it == f.end() ? absent : it->second;
}
int64_t cinder_field(const char* name, int64_t base) { return cinder_field_opt(name, base); }
uint32_t themes_token(void*, const char*, uint32_t fallback) { return fallback; }   // ui/themes.cpp
void ui_inject_add_hover(uint8_t*, uint64_t) {}
bool ui_inject_hovered(uint64_t) { return false; }
static int g_watched = 0;
void modal_redraw_watch_field(const void*) { g_watched++; }
void native_page_modal_closed(const std::string& key);
PluginList::PluginList() : rows(std::make_shared<const Records>()) {}
namespace plat {   // for the notification log, which is read at the start
void start_thread(size_t, std::function<void()>) {}
std::filesystem::path data_dir() { return {}; }
bool read_file(const std::filesystem::path&, std::string&) { return false; }
}

// ---- a frame: every text is laid out from a clone in the line cache, which holds this frame's and the last one's
static std::vector<Str> g_lines, g_last;
static void lay_out(Element* e) {
    if (e->text.tag != 0xff) g_lines.push_back(clone(e->text));
    for (Element* k : e->kids) lay_out(k);
}
static void end_frame() {
    for (Str& s : g_last) drop(s);
    g_last = std::move(g_lines);
    g_lines.clear();
}
static std::vector<string> g_said;   // the names a screen reader gets
static void say(Element* e) {
    if (e->label.tag != 0xff) g_said.push_back(read(e->label));
    for (Element* k : e->kids) say(k);
}
static bool build(const string& json, Any* out) {
    return native_tree_build(nlohmann::json::parse(json), out, [](uint8_t*, uint64_t) {});
}
static std::vector<string> draw(const string& json) {   // what the frame shows, once its elements are gone
    Any any{};
    std::vector<string> out;
    g_said.clear();
    if (!build(json, &any)) return out;
    lay_out(any.e);
    say(any.e);
    drop(any.e);
    for (const Str& s : g_lines) out.push_back(read(s));
    end_frame();
    return out;
}
static string text(const string& s) { return "{\"t\":\"text\",\"s\":\"" + s + "\"}"; }
static string box(const string& kids, const string& more = "") { return "{\"t\":\"div\",\"c\":[" + kids + "]" + more + "}"; }
static string clicked(int id, const string& name) { return ",\"click\":" + std::to_string(id) + ",\"al\":\"" + name + "\""; }

extern "C" const char* __lsan_default_suppressions() { return "leak:tree_input\n"; }   // what is known of a field stays for the session (its texts: g_live)

// Discord's zoom: the lengths of a plugin's element follow it, as Discord's own do
struct Length { uint32_t tag; float v; };
static bool is(size_t at, uint32_t tag, float v) {
    Length l;
    memcpy(&l, g_style.data() + at, sizeof l);
    return l.tag == tag && std::abs(l.v - v) < .001f;
}
static void zoom() {
    const string style = ",\"dir\":\"row\",\"st\":{\"size\":12,\"weight\":600,\"w\":40,\"h\":20,\"p\":[4,8,4,8],\"m\":[2,0,2,0],\"radius\":8,"
                         "\"gap\":6,\"minh\":10,\"maxh\":100,\"pos\":1,\"inset\":[16,null,null,0]}";
    for (float z : {0.5f, 0.75f, 1.0f, 1.25f, 2.0f}) {
        g_zoom = z;
        draw(box(text("x"), style));
        const bool all = is(0x38, 0, 12 * z) && is(0x1e8, 0, 40 * z) && is(0x1f0, 0, 20 * z) && is(0x198, 0, 4 * z) && is(0x1a0, 0, 8 * z) &&
                         is(0x218, 0, 2 * z) && is(0x130, 0, 8 * z) && is(0x200, 0, 10 * z) && is(0x210, 0, 100 * z) && is(0x1c8, 0, 16 * z);
        check(("every length at " + std::to_string((int)(z * 100)) + "%").c_str(), all && std::abs(g_gap - 6 * z) < .001f);
        check("... but not how bold it is", is(0x30, 1, 600));
        draw(box(text("x"), ",\"st\":{\"fullWidth\":1}"));
        check("... nor a full width", is(0x1e8, 2, 1));
    }
    g_zoom = 1;
    check("a number that is no zoom changes nothing", ui_scale_from(0) == 1 && ui_scale_from(400) == 1 && ui_scale_from(-50) == 1 && ui_scale_from(NAN) == 1);
    check("Discord's least and most zoom", ui_scale_from(50) == 0.5f && ui_scale_from(200) == 2);
    g_ui_spacing = nullptr;
    check("a build without the spacing function: as at 100%", ui_scale() == 1);
    g_ui_spacing = &spacing;
}

// white-space: nowrap (the text style's Option<WhiteSpace>): a narrow box cuts the text and is as high as one line
static void one_line() {
    const auto first = [](const string& style) { draw(box(text("x"), ",\"st\":" + style)); return g_style[0xcd]; };
    const uint8_t theirs = first("{\"size\":12}");
    check("a text stays on one line when its plugin says so", theirs != 1 && first("{\"size\":12,\"nowrap\":1}") == 1);
}

// A window's text fields get new ids each time it opens
static void fields_given_back() {
    static int app[64], window;
    native_tree_set_context(app, &window);
    static std::vector<string> heard;
    heard.clear();
    native_tree_set_input_listener([](const string& id, const string& now) { heard.push_back(id + "=" + now); });
    const auto field = [](const string& id, const string& v) { return "{\"t\":\"input\",\"id\":\"" + id + "\",\"ph\":\"p\"" + (v.empty() ? "" : ",\"v\":\"" + v + "\"") + "}"; };
    const auto show = [&](const string& key, const string& tree) { native_tree_set_window(&key); draw(tree); native_tree_set_window(nullptr); };
    const string keep = "keep";
    show(keep, box(field("keep@1:0", "stays")));
    const uint32_t before = g_fields_made, kept = before - 1;
    bool right = true;
    for (int i = 0; i < 100; i++) {
        const string n = std::to_string(i);
        show("w", box(field("w@" + n + ":0", "") + "," + field("w@" + n + ":1", "value " + n)));
        std::vector<string> now(g_field_texts.begin() + before, g_field_texts.end());
        std::sort(now.begin(), now.end());
        right = right && now == std::vector<string>{"", "value " + n};
        for (size_t f = before; f < g_field_texts.size(); f++) g_field_texts[f] += " typed";
        show("w", box(field("w@" + n + ":0", "") + "," + field("w@" + n + ":1", "value " + n)));
        right = right && heard.size() == 2;
        heard.clear();
        native_page_modal_closed("w");
    }
    check("100 openings of a window with two fields: two fields in all", g_fields_made == before + 2 && g_watched == (int)g_fields_made);
    check("... each with its own text, and what was typed in the last window isn't in it", right);
    check("another window that is open keeps its own", g_field_texts[kept] == "stays");
    show(keep, box(field("keep@1:0", "stays")));
    check("... also the next time it is drawn", g_fields_made == before + 2 && heard.empty());
    native_page_modal_closed(keep);
    native_tree_set_context(nullptr, nullptr);
}

int main(int argc, char** argv) {
    g_old = argc > 1 && !strcmp(argv[1], "old");
    printf("a build %s SmolStr::new\n", g_old ? "without" : "with");
    check("the pretend Phoenix has what the elements need", native_page_init((uint8_t*)g_exe));
    if (g_bad) { printf("%s", g_log.c_str()); return 1; }

    zoom();
    one_line();
    const string longer = "A text of the plugin that is longer than what fits inside, number ", accents = "\xc3\xa9t\xc3\xa9 \xf0\x9f\x8f\xae ";
    using V = std::vector<string>;
    check("a short, a long and an accented text", draw(box(text("short") + "," + text(longer) + "," + text(accents + longer))) == V{"short", longer, accents + longer});
    check("23 and 24 bytes", draw(box(text(string(23, 'a')) + "," + text(string(24, 'b')))) == V{string(23, 'a'), string(24, 'b')});
    check("a styled text", draw(box("{\"t\":\"text\",\"s\":\"" + longer + "\",\"st\":{\"size\":12}}")) == V{longer});
    check("the name of a button", draw(box(text("x"), clicked(1, longer))) == V{"x"} && g_said == V{longer});
    check("... an empty one isn't set", draw(box(text("x"), clicked(1, ""))) == V{"x"} && g_said.empty());
    end_frame();
    check("two frames later they are gone", g_live == 0);

    // A line that stays in Phoenix's cache (a part of the window that isn't drawn again) while others come and go
    Any kept{};
    build(box(text(longer + "kept")), &kept);
    lay_out(kept.e);
    drop(kept.e);
    Str line = g_lines.back();
    g_lines.clear();

    // A long text, a clock and a button's name that are never the same: 60000 different texts, over 40 MB
    const string much(2000, '.');
    bool all = true, shorts = true;
    long most = 0;
    const size_t before = mallinfo2().uordblks;   // (0 in a build with sanitizers)
    for (int i = 0; i < 20000; i++) {
        const string n = std::to_string(i), a = longer + n + much, b = accents + n, c = "Name of the button at " + n + " seconds";
        const V got = draw(box(text(a) + "," + box(text(b), clicked(i + 1, c))));
        const bool fine = got == V{a, b} && g_said == V{c};
        if (!g_old || i < 7000) all = all && fine;   // (16 MB of them)
        shorts = shorts && got.size() == 2 && got[1] == b;
        most = std::max(most, g_live.load());
    }
    const size_t after = mallinfo2().uordblks, grown = after > before ? after - before : 0;
    check("each short one is shown", shorts);
    const string last = longer + "the last one";
    const V got = draw(box(text(last) + "," + text("short"), clicked(7, last)));
    if (!g_old) {
        check("each long one too", all);
        check("no more than two frames of them are in memory", most <= 8 && grown < 100000);
        check("a new text of another plugin is shown", got == V{last, "short"} && g_said == V{last});
        check("the log says nothing", g_log.find("stay empty") == string::npos);
    } else {
        check("the long ones too, while there is room for them", all);
        check("they take no more than their limit", grown < 24u << 20);
        check("after that a new long one is empty, and a button without its name counts as one without", got == V{"", "short"} && g_said.empty());
        check("... and those from before still show", draw(box(text(longer) + "," + text(longer + "0" + much))) == V{longer, longer + "0" + much});
        const size_t at = g_log.find("stay empty");
        check("the log says so, once", at != string::npos && g_log.find("stay empty", at + 1) == string::npos);
    }
    check("the line that stayed still reads the same", read(line) == longer + "kept");
    drop(line);

    // An element that is built and thrown away undrawn
    Any never{};
    build(box(text(longer + "never drawn"), clicked(2, longer + "its name")), &never);
    drop(never.e);
    end_frame();
    end_frame();

    // A text field: its placeholder, and what is typed in it, read back at every frame
    static int app[64], window;
    native_tree_set_context(app, &window);
    g_typed = "typed, and longer than what fits inside";
    bool same_ph = true;
    for (int i = 0; i < 50; i++) {
        const string ph = "The placeholder of the field at " + std::to_string(i);
        const V got = draw(box("{\"t\":\"input\",\"id\":\"f\",\"ph\":\"" + ph + "\"}"));
        same_ph = same_ph && got.size() == 1 && (g_old || got[0] == ph);
    }
    check("a field's placeholder", same_ph);

    // A click right after typing: the window was not drawn since, and the text is reported before the click all the same
    static V heard;
    native_tree_set_input_listener([](const string& id, const string& now) { heard.push_back(id + "=" + now); });
    native_tree_set_context(nullptr, nullptr);   // between two frames
    native_tree_report_typing();
    check("nothing typed since the last frame: nothing is said", heard.empty());
    g_typed += " and more";
    native_tree_report_typing();
    native_tree_report_typing();
    check("typed since the last frame: said before the click, once", heard == V{"f=" + g_typed});
    native_tree_set_context(app, &window);
    draw(box("{\"t\":\"input\",\"id\":\"f\",\"ph\":\"p\"}"));
    check("... and not again by the next frame", heard.size() == 1);
    fields_given_back();
    end_frame();
    check("none of all these texts is left in memory", g_live == 0);
    printf("\n%d/%d passed\n", g_n - g_bad, g_n);
    fflush(stdout);
    return g_bad ? 1 : 0;
}
