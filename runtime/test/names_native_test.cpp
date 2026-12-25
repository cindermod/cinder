// Text and icons at the names above messages on Linux (ui/message_header.cpp) against
// a pretend Discord: functions with the arguments, structs and ownership that Discord's have (they
// take the texts over and free them), behind the real hooks. What they get to draw, that every other
// argument stays as it was, that nothing is freed twice or kept, and that JavaScript isn't asked while
// no plugin wants anything. Symbols, MinHook and JavaScript are stubbed.
//   sh test/names_native_test.sh   (from runtime/; Linux)
#include <windows.h>
#include <MinHook.h>
#include <atomic>
#include <chrono>
#include <cstdarg>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <map>
#include <string>
#include "core/names_used.h"
#include "test/hook_at_once.h"

bool message_header_install();

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; fprintf(stderr, "%s:%d: CHECK(%s) failed\n", __FILE__, __LINE__, #c); } } while (0)

using u64 = uint64_t;

// ---- Discord's allocator, counted
static int g_live = 0;
static void* take(size_t n) { g_live++; return malloc(n); }
static void give(void* p, size_t, size_t) { g_live--; free(p); }
void* native_alloc(size_t, size_t n) { return take(n); }

// ---- Discord's strings
struct Arc { u64 strong, weak; char text[]; };
struct Name { Arc* arc; u64 len; };                     // Arc<str>
struct String { u64 cap; char* ptr; u64 len; };
struct Smol { uint8_t b[24]; };                         // SmolStr

static Name name_new(const std::string& s) {
    Arc* a = (Arc*)take(16 + s.size());
    a->strong = a->weak = 1;
    memcpy(a->text, s.data(), s.size());
    return {a, s.size()};
}
static void name_drop(Name n) { if (!--n.arc->strong && !--n.arc->weak) give(n.arc, 0, 0); }
static std::string name_text(Name n) { return std::string(n.arc->text, n.len); }
static void smol_new(Smol* out, const char* p, size_t n) {
    memset(out, 0, sizeof *out);
    if (n <= 23) { out->b[0] = (uint8_t)n; memcpy(out->b + 1, p, n); return; }
    Name a = name_new(std::string(p, n));
    out->b[0] = 25;
    memcpy(out->b + 8, &a, 16);
}
static Smol smol(const std::string& s) { Smol o; smol_new(&o, s.data(), s.size()); return o; }
static std::string smol_text(const Smol& s) {
    if (s.b[0] <= 23) return std::string((const char*)s.b + 1, s.b[0]);
    Name a;
    memcpy(&a, s.b + 8, 16);
    return name_text(a);
}
static void smol_free(const Smol& s) { if (s.b[0] == 25) { Name a; memcpy(&a, s.b + 8, 16); name_drop(a); } }

// ---- Discord's functions: each takes over what it is given
struct Color { uint8_t set, pad[3]; float h, s, l, a; };
static struct { std::string time, date, name; Color color; bool rest; int calls; } g_seen;

static u64 time_builder(u64 a1, u64 a2, u64 a3, u64 a4, u64 a5, u64 a6, u64 a7, u64 a8, u64 a9, String* time,
                        u64 a11, u64 a12, u64 a13, u64 a14, u64 a15, u64 a16, Smol* date, u64 a18, u64 a19) {
    const u64 rest[] = {a2, a3, a4, a5, a6, a7, a8, a9, a11, a12, a13, a14, a15, a16, a18, a19};
    const u64 want[] = {2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 13, 14, 15, 16, 18, 19};
    g_seen.rest = memcmp(rest, want, sizeof rest) == 0;
    g_seen.time.assign(time->ptr, time->len);
    if (time->cap) give(time->ptr, 0, 0);
    g_seen.date = smol_text(*date);
    smol_free(*date);
    g_seen.calls++;
    return a1 ^ 1;
}
static u64 name_producer(u64 a1, Arc* arc, u64 len, const Color* color, u64 a5, u64 a6, u64 a7, u64 a8, u64 a9, u64 a10) {
    g_seen.rest = a5 == 5 && a6 == 6 && a7 == 7 && a8 == 8 && a9 == 9 && a10 == 10;
    g_seen.name = name_text({arc, len});
    g_seen.color = *color;
    name_drop({arc, len});
    g_seen.calls++;
    return a1 ^ 1;
}
// ---- Cinder's symbols and MinHook
static std::map<std::string, int64_t> g_fields;
static std::string g_log;
void vp_log(const char* f, ...) { char b[512]; va_list a; va_start(a, f); vsnprintf(b, sizeof b, f, a); va_end(a); g_log += b; g_log += '\n'; }
const char* cinder_build() { return "phoenix-2.0.101989"; }
static uint8_t g_exe[16];
uint8_t* cinder_exe_base() { return g_exe; }
uint8_t* cinder_symbol_opt(const char* n) {
    static const std::map<std::string, void*> at = {
        {"header_time_build", (void*)&time_builder}, {"header_author_name", (void*)&name_producer},
        {"rust_dealloc", (void*)&give}, {"smol_str_new", (void*)&smol_new}};
    auto it = at.find(n);
    return it == at.end() ? nullptr : (uint8_t*)it->second;
}
int64_t cinder_field_opt(const char* n, int64_t absent) { auto it = g_fields.find(n); return it == g_fields.end() ? absent : it->second; }
int64_t cinder_field(const char* n, int64_t) { return cinder_field_opt(n, INT64_MIN); }
void cinder_health(const char* kind, const char* name, bool ok, const std::string&) { g_log += std::string("health ") + kind + " " + name + (ok ? " ok\n" : " off\n"); }
static std::map<void*, void*> g_hooks;
MH_STATUS WINAPI MH_CreateHook(LPVOID target, LPVOID detour, LPVOID* orig) { g_hooks[target] = detour; *orig = target; return MH_OK; }
MH_STATUS WINAPI MH_EnableHook(LPVOID) { return MH_OK; }
const char* WINAPI MH_StatusToString(MH_STATUS) { return "MH_OK"; }

// ---- the other parts of Cinder
static int g_js_calls = 0;
static bool g_js_free = true;
static uint32_t g_used = 0, g_gen = 1;
static std::string g_text, g_rename, g_asked;   // plugins' answers, and what they were asked for
static int32_t g_rgb = -1;
static bool js(const std::string& asked, const std::string& answer, std::string& out) {
    g_js_calls++;
    g_asked = asked;
    if (g_js_free) out = answer;
    return g_js_free;
}
bool cinder_names_used(uint32_t what) { return g_used & what; }
uint32_t cinder_deco_gen() { return g_gen; }
bool cinder_js_message_decoration(uint64_t id, std::string& out) { return js(std::to_string(id), g_text, out); }
bool cinder_js_message_author_name(uint64_t id, const std::string& name, std::string& out) { return js(std::to_string(id) + " " + name, g_rename, out); }
bool cinder_js_author_color(uint64_t, const std::string&, bool, int32_t* rgb) { g_js_calls++; *rgb = g_rgb; return g_js_free; }
void* modal_app() { return nullptr; }
uint32_t themes_token(void*, const char*, uint32_t) { return 0x323339ff; }

// ---- drawing, through the hooks
static u64 g_id = 1000000000000000000ull;
template <class F> static F* hooked(F* f) { return (F*)g_hooks.at((void*)f); }
static bool draw_time(const std::string& time, const std::string& date, bool hook = true) {
    String t{time.size() + 3, (char*)take(time.size() + 3), time.size()};
    memcpy(t.ptr, time.data(), time.size());
    Smol d = smol(date);
    return (hook ? hooked(&time_builder) : &time_builder)(g_id, 2, 3, 4, 5, 6, 7, 8, 9, &t, 11, 12, 13, 14, 15, 16, &d, 18, 19) == (g_id ^ 1) && g_seen.rest;
}
static bool draw_name(const std::string& name, const Color& color, bool shared = false) {
    Name n = name_new(name);
    if (shared) n.arc->strong++;   // the message keeps its own
    bool ok = hooked(&name_producer)(g_id, n.arc, n.len, &color, 5, 6, 7, 8, 9, 10) == (g_id ^ 1) && g_seen.rest;
    if (shared) { ok = ok && n.arc->strong == 1 && name_text(n) == name; name_drop(n); }
    return ok;
}
template <class F> static double ns_each(F f) {   // the quickest of a few rounds
    constexpr int kN = 50000;
    double best = 1e9;
    for (int round = 0; round < 8; round++) {
        auto t = std::chrono::steady_clock::now();
        for (int i = 0; i < kN; i++) f();
        const double ns = std::chrono::duration<double, std::nano>(std::chrono::steady_clock::now() - t).count() / kN;
        if (ns < best) best = ns;
    }
    return best;
}

int main() {
    const Color none{0, {}, 0, 0, 0, 0}, role{1, {}, 0.5f, 0.4f, 0.6f, 1.0f};
    const std::string date = "Friday, January 2, 2026 at 2:41 PM";
    static const char* const kIcon = "\xe2\x80\x8b<icon 1>";   // as an icon's marker: any text

    CHECK(message_header_install());
    CHECK(g_log.find("plugin author colours off") != std::string::npos && g_log.find("health field header_name_color off") != std::string::npos);   // no field: the scan could not read the colour's use

    // Nothing wants anything: everything as it was, and JavaScript isn't asked.
    g_text = "never";
    g_rename = "never";
    CHECK(draw_time("2:41 PM", date) && g_seen.time == "2:41 PM" && g_seen.date == date);
    CHECK(draw_name("Alice", role) && g_seen.name == "Alice" && !memcmp(&g_seen.color, &role, sizeof role));
    CHECK(g_js_calls == 0 && g_live == 0 && g_seen.calls == 2);
    {
        const double with = ns_each([&] { draw_time("2:41 PM", date); }), without = ns_each([&] { draw_time("2:41 PM", date, false); });
        printf("a message's time while no plugin wants anything: %.0f ns, %.0f without the hook\n", with, without);
    }

    // Each only for what is wanted there.
    g_used = 8;
    CHECK(draw_time("2:41 PM", date) && draw_name("Alice", role) && g_js_calls == 0);

    // After a message's time, with a tooltip's text under the full date.
    g_used = kNamesTime;
    g_text = std::string(kIcon) + "\x1eSent in 5 s";
    CHECK(draw_time("2:41 PM", date) && g_seen.time == std::string("2:41 PM  \xc2\xb7  ") + kIcon && g_seen.date == date + "\nSent in 5 s");
    CHECK(g_asked == std::to_string(g_id) && g_js_calls == 1);
    CHECK(draw_time("2:41 PM", date) && g_js_calls == 1);                    // kept for a few seconds
    g_gen++;
    g_js_free = false;
    CHECK(draw_time("2:41 PM", date) && g_seen.time.size() > 7 && g_js_calls == 2);   // JavaScript is busy: the last answer
    g_js_free = true;
    g_id++;
    g_text.assign(5000000, 'x');   // a plugin's mistake: not all of it goes to Discord, which would lay it out in every frame
    CHECK(draw_time("2:41 PM", date) && g_seen.time.size() == 7 + 6 + 1000);
    g_id++;
    g_text.clear();
    CHECK(draw_time("2:41 PM", date) && g_seen.time == "2:41 PM" && g_seen.date == date);
    CHECK(g_live == 0);

    // The author's name: a new one, while the message keeps its own.
    g_used = kNamesAuthor;
    g_rename = "Bob (alice)";
    CHECK(draw_name("Alice", role) && g_seen.name == "Bob (alice)" && !memcmp(&g_seen.color, &role, sizeof role));
    CHECK(g_asked == std::to_string(g_id) + " Alice");
    CHECK(draw_name("Alice", role, true) && g_seen.name == "Bob (alice)");
    g_rename = "Alice";
    g_gen++;
    CHECK(draw_name("Alice", role) && g_seen.name == "Alice" && g_live == 0);
    // Its colour, where the scan read how it is used.
    g_used = kNamesAuthor | kNamesColor;
    g_rgb = 0xff6666;
    CHECK(draw_name("Alice", none) && !g_seen.color.set);
    g_fields["header_name_color"] = 4;
    CHECK(message_header_install() && draw_name("Alice", none) && g_seen.color.set == 1 && g_seen.color.l > 0.5f && g_seen.color.a == 1.0f);
    g_used = kNamesAuthor;
    CHECK(draw_name("Alice", none) && !g_seen.color.set && g_live == 0);

    printf("names_native_test: %d checks, %d failed\n", g_checks, g_fail);
    return g_fail != 0;
}
