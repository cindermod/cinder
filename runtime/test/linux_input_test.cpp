// platform/linux/input_keys.h and input.cpp without Phoenix: gpui's key events as virtual keys, which
// of them a plugin takes, that a taken event is freed once and answered as handled and any other one
// goes on unchanged, that a layout this build doesn't have turns keybinds off, and right clicks that
// reach Phoenix as left ones. Symbols, MinHook and the held keys are stubbed below.
//   sh test/linux_input_test.sh   (from runtime/; Linux)
#include <MinHook.h>
#include <cstdarg>
#include <cstdio>
#include <cstring>
#include <map>
#include <set>
#include <string>
#include <vector>
#include "platform/linux/input.h"
#include "platform/linux/input_keys.h"
#include "test/hook_at_once.h"   // (no batch in a test: hooks go in at once)

void cinder_key_want(int vk, int mods, bool on);
void cinder_set_key_listener(void (*fn)(int vk, int mods, bool repeat));
bool cinder_key_pressed_within(int vk, unsigned ms);

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

enum { CTRL = 1, SHIFT = 2, ALT = 4, META = 8 };
constexpr uint32_t kKeyDown = 7, kKeyUp = 8, kPress = 10, kRelease = 11, kMove = 12;

// ---- the build: its symbols and fields
static uint8_t g_handler[16];
static std::set<std::string> g_no;   // names this build doesn't have
static int g_drops = 0;
static const uint8_t* g_dropped = nullptr;
static void drop_event(uint8_t* ev) { g_drops++; g_dropped = ev; }
uint8_t* cinder_symbol_opt(const char* name) {
    const std::string n = name;
    if (g_no.count(n)) return nullptr;
    return n == "gpui_input" ? g_handler : n == "gpui_input_drop" ? (uint8_t*)&drop_event : nullptr;
}
int64_t cinder_field_opt(const char* name, int64_t absent) {
    static const std::map<std::string, int64_t> f = {{"input_key_down", 7}, {"input_key", 8}, {"input_key_mods", 0x38}, {"input_key_held", 0x40},
        {"input_mouse_down", 10}, {"input_mouse_pos", 8}, {"input_mouse_button", 0x18}};
    const auto it = f.find(name);
    return it == f.end() || g_no.count(name) ? absent : it->second;
}
static std::set<int> g_held;
static int g_held_asked = 0;
static int g_row = 0;   // what the layout says of a sign: the digit, + 100 with Shift
static uint32_t g_row_asked = 0;
int cinder_number_row_key(uint32_t cp, bool* shift) { g_row_asked = cp; *shift = g_row > 100; return g_row % 100; }
short cinder_key_state(int vk) { g_held_asked++; return g_held.count(vk) ? (short)0x8000 : 0; }

static std::vector<std::string> g_bad;   // what health.json would say doesn't work
void cinder_health(const char* kind, const char* name, bool ok, const std::string&) { if (!ok) g_bad.push_back(std::string(kind) + " " + name); }
static std::vector<std::string> g_log;
void vp_log(const char* fmt, ...) {
    char b[400];
    va_list a;
    va_start(a, fmt);
    vsnprintf(b, sizeof b, fmt, a);
    va_end(a);
    g_log.push_back(b);
}

// ---- the hook and Phoenix's own handler
struct Handled { uint64_t propagate, prevented; };
using Input = Handled (*)(void*, uint8_t*);
static Input g_hook = nullptr;
static int g_runs = 0;
static void* g_closure = nullptr;
static uint8_t g_seen[kInputEventSize];
static const uint8_t* g_seen_at = nullptr;
static Handled phoenix(void* closure, uint8_t* ev) {
    g_runs++;
    g_closure = closure;
    g_seen_at = ev;
    memcpy(g_seen, ev, sizeof g_seen);
    return {0x1101, 0x2201};   // only al and dl are the answer
}
static MH_STATUS g_enable = MH_OK;
MH_STATUS WINAPI MH_CreateHook(LPVOID, LPVOID detour, LPVOID* orig) { g_hook = (Input)detour; *orig = (void*)&phoenix; return MH_OK; }
MH_STATUS WINAPI MH_EnableHook(LPVOID) { return g_enable; }
const char* WINAPI MH_StatusToString(MH_STATUS st) { return st == MH_OK ? "MH_OK" : "failed"; }

// ---- events
struct Event { alignas(8) uint8_t b[kInputEventSize]; };
static Event key_event(uint32_t tag, const char* key, int mods, bool held = false, const char* text = nullptr) {
    Event e;
    memset(e.b, 0xEE, sizeof e.b);
    memcpy(e.b, &tag, 4);
    const uint64_t n = strlen(key), t = text ? strlen(text) : 0;
    const uint64_t s[6] = {n, (uint64_t)key, n, text ? t : ~0ull, text ? (uint64_t)text : 0xEEEE, t};
    memcpy(e.b + 8, s, sizeof s);
    const uint8_t m[5] = {(uint8_t)(mods & 1), (uint8_t)(mods >> 2 & 1), (uint8_t)(mods >> 1 & 1), (uint8_t)(mods >> 3 & 1), 0};
    memcpy(e.b + 0x38, m, 5);
    e.b[0x40] = held;
    e.b[0x41] = 0;
    return e;
}
static Event mouse_event(uint32_t tag, uint8_t button, float x, float y) {
    Event e;
    memset(e.b, 0xEE, sizeof e.b);
    memcpy(e.b, &tag, 4);
    memcpy(e.b + 8, &x, 4);
    memcpy(e.b + 12, &y, 4);
    e.b[0x18] = button;
    return e;
}

static std::vector<std::string> g_heard;
static void listener(int vk, int mods, bool repeat) { g_heard.push_back(std::to_string(vk) + ":" + std::to_string(mods) + (repeat ? "r" : "")); }
static std::string heard() { return g_heard.empty() ? "" : g_heard.back(); }

// Whether Phoenix got the event, with the same bytes at the same place and its answer passed back;
// a taken one must be freed once, there, and answered as handled.
static bool reaches(Event e) {
    const Event was = e;
    const int runs = g_runs, drops = g_drops;
    const Handled h = g_hook((void*)0x77, e.b);
    if (g_runs == runs) {
        CHECK(g_drops == drops + 1 && g_dropped == e.b);
        CHECK(h.propagate == 0 && h.prevented == 0);
        return false;
    }
    CHECK(g_runs == runs + 1 && g_drops == drops && g_closure == (void*)0x77);
    CHECK(g_seen_at == e.b && memcmp(g_seen, was.b, sizeof g_seen) == 0);
    CHECK(h.propagate == 0x1101 && h.prevented == 0x2201);
    return true;
}
static bool key(const char* k, int mods, bool held = false) { return reaches(key_event(kKeyDown, k, mods, held)); }
// The button Phoenix gets for this mouse event; what else it says must be as it was.
static int button(uint32_t tag, uint8_t b, float x, float y) {
    Event e = mouse_event(tag, b, x, y);
    const Event was = e;
    const int runs = g_runs;
    g_hook((void*)0x77, e.b);
    CHECK(g_runs == runs + 1 && memcmp(e.b, was.b, sizeof e.b) == 0);
    const uint8_t got = g_seen[0x18];
    g_seen[0x18] = b;
    CHECK(memcmp(g_seen, was.b, sizeof g_seen) == 0);
    return got;
}

static int vk(const char* k) { return vk_of_key(k, strlen(k)); }
static void names() {
    CHECK(vk("a") == 'A' && vk("z") == 'Z' && vk("Q") == 'Q' && vk("0") == '0' && vk("9") == '9');
    CHECK(vk("space") == 0x20 && vk(" ") == 0x20 && vk("enter") == 0x0D && vk("escape") == 0x1B && vk("tab") == 0x09);
    CHECK(vk("backspace") == 0x08 && vk("delete") == 0x2E && vk("insert") == 0x2D && vk("home") == 0x24 && vk("end") == 0x23);
    CHECK(vk("up") == 0x26 && vk("down") == 0x28 && vk("left") == 0x25 && vk("right") == 0x27 && vk("pageup") == 0x21 && vk("pagedown") == 0x22);
    CHECK(vk("f1") == 0x70 && vk("f9") == 0x78 && vk("f12") == 0x7B && vk("f24") == 0x87);
    CHECK(vk("f25") == 0 && vk("f0") == 0 && vk("f1x") == 0 && vk("f123") == 0 && vk("f") == 'F');
    CHECK(vk("") == 0 && vk("!") == 0 && vk("/") == 0 && vk("upp") == 0 && vk("u") == 'U' && vk("\xC3\xA9") == 0);
    CHECK(is_sign("1", 1) && is_sign("!", 1) && is_sign("\xC3\xA9", 2) && !is_sign("k", 1) && !is_sign(" ", 1) && !is_sign("up", 2) && !is_sign("", 0));
}

static void layout() {
    const KeyLayout at{kKeyDown, 8, 0x38, 0x40};
    KeyEvent k;
    Event e = key_event(kKeyDown, "up", CTRL | ALT, true);
    CHECK(read_key_event(e.b, at, &k) && k.len == 2 && !memcmp(k.key, "up", 2) && k.mods == (CTRL | ALT) && k.held);
    e = key_event(kKeyDown, "k", SHIFT | META, false, "K");
    CHECK(read_key_event(e.b, at, &k) && k.mods == (SHIFT | META) && !k.held);
    // An empty name without a buffer, as Rust keeps it, is a key of its own.
    const uint64_t empty[3] = {0, 1, 0};
    memcpy(e.b + 8, empty, sizeof empty);
    CHECK(read_key_event(e.b, at, &k) && k.len == 0);
    // Anything that isn't a key press as this build has it.
    const auto refuses = [&](size_t off, uint64_t v, size_t n) {
        Event x = key_event(kKeyDown, "k", 0);
        memcpy(x.b + off, &v, n);
        return !read_key_event(x.b, at, &k);
    };
    CHECK(refuses(0x08, 0x7f0000000000, 8));   // the capacity is a pointer
    CHECK(refuses(0x10, 0, 8));                // no text
    CHECK(refuses(0x18, 99, 8));               // longer than its buffer
    CHECK(refuses(0x20, 12345, 8));            // the typed text's capacity
    CHECK(refuses(0x38, 2, 1) && refuses(0x3C, 0xEE, 1) && refuses(0x40, 7, 1));
}

static void keybinds() {
    // Nothing is wanted: every event goes on, and no held key is asked for.
    CHECK(key("up", CTRL) && key("k", 0) && key("1", SHIFT) && reaches(key_event(kKeyUp, "k", 0)) && reaches(mouse_event(kMove, 0, 5, 5)));
    CHECK(g_held_asked == 0 && g_heard.empty());

    cinder_key_want(0x26, CTRL, true);
    CHECK(!key("up", CTRL) && heard() == "38:1");
    CHECK(!key("up", CTRL, true) && heard() == "38:1r");
    // X11 sends a held key as releases and presses, most without the held byte: a repeat for as long
    // as the key isn't up.
    g_held = {0x26};
    CHECK(reaches(key_event(kKeyUp, "up", CTRL)) && !key("up", CTRL) && heard() == "38:1r");
    CHECK(reaches(key_event(kKeyUp, "k", CTRL)) && !key("up", CTRL) && heard() == "38:1r");
    g_held = {};
    CHECK(reaches(key_event(kKeyUp, "up", CTRL)));
    Sleep(30);
    CHECK(!key("up", CTRL) && heard() == "38:1");
    CHECK(reaches(key_event(kKeyUp, "up", CTRL)));
    Sleep(30);
    g_heard.resize(2);
    g_held_asked = 0;
    CHECK(key("up", 0) && key("up", CTRL | SHIFT) && key("down", CTRL) && key("u", CTRL));
    CHECK(reaches(key_event(kKeyUp, "up", CTRL)));   // its release goes on, as on Windows
    CHECK(g_heard.size() == 2);
    // The Super key read as held doesn't matter while no combo names it, and does then.
    CHECK(!key("up", CTRL | META) && heard() == "38:1");
    cinder_key_want('K', META, true);
    CHECK(key("up", CTRL | META) && !key("k", META) && heard() == "75:8" && key("k", 0));
    cinder_key_want('K', META, false);
    CHECK(!key("up", CTRL | META) && key("k", META));
    // Two plugins want it, one stops, the other too; one more stop is nothing.
    cinder_key_want(0x26, CTRL, true);
    cinder_key_want(0x26, CTRL, false);
    CHECK(!key("up", CTRL));
    cinder_key_want(0x26, CTRL, false);
    CHECK(key("up", CTRL));
    cinder_key_want(0x26, CTRL, false);
    cinder_key_want(0x26, CTRL, true);
    CHECK(!key("up", CTRL));
    cinder_key_want(0x26, CTRL, false);
    // Out of range.
    cinder_key_want(-1, 0, true); cinder_key_want(256, 0, true); cinder_key_want(1, 16, true); cinder_key_want(1, -1, true);

    // The number row: Shift and other layouts type a sign, so the held keys say which it was, where the layout
    // doesn't (g_row 0). They are asked only for a sign, while a combo with these modifiers is wanted.
    CHECK(g_held_asked == 0);
    cinder_key_want('1', CTRL | SHIFT, true);
    g_held = {'1', 0x10};
    CHECK(!key("!", CTRL) && heard() == "49:3");
    CHECK(!key("1", CTRL) && heard() == "49:3r");         // a layout with digits on Shift
    const int asked = g_held_asked;
    CHECK(key("!", 0) && key("k", CTRL) && g_held_asked == asked);
    g_held = {'1'};
    CHECK(key("1", CTRL));                                // no Shift, not the combo
    g_held = {'2', 0x10};
    CHECK(key("\"", CTRL));
    cinder_key_want('1', CTRL | SHIFT, false);
    cinder_key_want('1', CTRL, true);
    g_held = {'1'};
    CHECK(!key("&", CTRL) && heard() == "49:1r");         // the 1 of a French layout
    g_held = {};
    CHECK(!key("1", CTRL) && heard() == "49:1r");         // the number pad's 1
    // A quick tap or a slow frame: the key is up again when its event comes here, but the layout says which types it.
    g_row = '1';
    CHECK(!key("&", CTRL) && g_row_asked == '&' && !key("\xC3\xA9", CTRL) && g_row_asked == 0xE9);
    g_row = '1' + 100;
    CHECK(key("!", CTRL));                                // it takes Shift, not the combo
    g_row = '2';
    CHECK(key("\"", CTRL));
    g_row_asked = 0;
    CHECK(!key("1", CTRL) && heard() == "49:1r" && !g_row_asked);   // a digit is one as it is
    cinder_key_want('1', CTRL, false);
    cinder_key_want('2', SHIFT, true);
    g_row = '2' + 100;
    CHECK(!key("@", 0) && heard() == "50:2");
    cinder_key_want('3', SHIFT, true);
    g_held = {'3'};
    CHECK(!key("@", 0) && heard() == "50:2r");            // the next key is down already, and Shift up
    g_held = {};
    cinder_key_want('3', SHIFT, false);
    g_row_asked = 0;
    CHECK(key("k", 0) && key("@", ALT) && !g_row_asked);  // no letter, and no other modifiers
    g_row = 0;
    CHECK(key("@", 0) && g_row_asked == '@');
    cinder_key_want('2', SHIFT, false);

    // Without anyone listening, a wanted key goes on.
    cinder_key_want('Z', CTRL, true);
    cinder_set_key_listener(nullptr);
    CHECK(key("z", CTRL));
    cinder_set_key_listener(&listener);
    CHECK(!key("z", CTRL));
    cinder_key_want('Z', CTRL, false);
}

static void number_row() {
    // Two layouts as X11's table has them, two symbols each: US, then French (the keysyms of Latin-1 are its characters).
    constexpr uint32_t n = 4;
    uint32_t t[12 * n] = {};
    const char* us = "!@#$%^&*()";
    const uint32_t fr[10] = {'&', 0xE9, '"', '\'', '(', '-', 0xE8, '_', 0xE7, 0xE0};
    for (uint32_t i = 0; i < 10; i++) {
        const uint32_t digit = i == 9 ? '0' : '1' + i;
        uint32_t* s = t + (2 + i) * n;
        s[0] = digit; s[1] = us[i]; s[2] = fr[i]; s[3] = digit;
    }
    const auto same = [](uint32_t keysym) { return keysym; };
    const auto of = [&](uint32_t group, uint32_t cp) { bool shift = false; const int d = number_row_key(t, n, group, cp, same, &shift); return d ? d + (shift ? 100 : 0) : 0; };
    CHECK(of(0, '@') == '2' + 100 && of(0, '2') == '2' && of(0, ')') == '0' + 100 && of(0, '0') == '0' && of(0, 0xE9) == 0 && of(0, 0) == 0);
    CHECK(of(1, 0xE9) == '2' && of(1, '2') == '2' + 100 && of(1, '&') == '1' && of(1, 0xE0) == '0' && of(1, '@') == 0 && of(2, '2') == 0);
    for (uint32_t i = 0; i < 12; i++) t[i * n + 2] = t[i * n + 3] = 0;   // these keys have one layout only
    CHECK(of(1, '@') == '2' + 100);
    CHECK(sign_codepoint("@", 1) == '@' && sign_codepoint("\xC3\xA9", 2) == 0xE9 && sign_codepoint("\xE2\x82\xAC", 3) == 0x20AC);
    CHECK(sign_codepoint("\xF0\x9F\x98\x80", 4) == 0x1F600 && sign_codepoint("\xC3z", 2) == 0 && sign_codepoint("\xFF", 1) == 0);
}

static void repeats() {
    TakenKey t;
    const auto up = [](int) { return false; };
    const auto down = [](int) { return true; };
    CHECK(!t.press(0x26, false, 5000) && t.press(0x26, false, 5600) && !t.press(0x28, false, 5601) && !t.press(0x26, false, 5602));
    t.release(5638, down);
    CHECK(t.press(0x26, false, 5700));
    t.release(5738, up);
    CHECK(!t.press(0x26, false, 5758) && t.press(0x26, true, 9000));
    // A letter can't be asked for: its press comes right after the release.
    t.press('K', false, 9000);
    t.release(9500, up);
    CHECK(t.press('K', false, 9519));
    t.release(9600, up); t.release(9610, up);
    CHECK(!t.press('K', false, 9620));
    t.press(0x26, true, 9000);
    // Its release never came: not a repeat after a while.
    CHECK(t.press(0x26, false, 10499) && !t.press(0x26, false, 11999));
}

static void history() {
    const auto none = [](uint32_t, bool*) { return 0; };
    static InputKeys k;
    int v, m;
    const auto up = [](int) { return false; };
    CHECK(!k.within(0x70, 1000, 5000));
    CHECK(!k.press({"f1", 2, 0, false}, 5000, up, none, &v, &m));
    CHECK(k.within(0x70, 1000, 5000) && k.within(0x70, 1000, 6000) && !k.within(0x70, 1000, 6001) && !k.within(0x71, 1000, 5000));
    CHECK(!k.within(-1, 1000, 5000) && !k.within(256, 1000, 5000));
    // Nothing is kept of a letter, a digit or Space until a plugin asks about that key.
    k.press({"k", 1, 0, false}, 5000, up, none, &v, &m); k.press({"7", 1, 0, false}, 5000, up, none, &v, &m); k.press({"space", 5, 0, false}, 5000, up, none, &v, &m);
    CHECK(!k.within('K', 1000, 5000) && !k.within('7', 1000, 5000) && !k.within(0x20, 1000, 5000));
    k.press({"k", 1, 0, false}, 5500, up, none, &v, &m); k.press({"j", 1, 0, false}, 5500, up, none, &v, &m);
    CHECK(k.within('K', 1000, 5500) && !k.within('J', 1000, 5500));
    // The hook notes a key it lets by and one it takes.
    CHECK(!cinder_key_pressed_within(0x71, 5000));
    CHECK(key("f2", 0) && cinder_key_pressed_within(0x71, 5000));
    cinder_key_want(0x72, 0, true);
    CHECK(!key("f3", 0) && cinder_key_pressed_within(0x72, 5000));
    cinder_key_want(0x72, 0, false);
    // A key held now counts too, whenever it went down (a modifier has no key press of its own).
    CHECK(!cinder_key_pressed_within(0x10, 5000));
    g_held = {0x10};
    CHECK(cinder_key_pressed_within(0x10, 5000));
    g_held = {};
}

static bool g_in = true;
static float g_at[2];
static bool inside(float x, float y) { g_at[0] = x; g_at[1] = y; return g_in; }
static void clicks() {
    CHECK(button(kPress, 3, 10, 20) == 3 && button(kRelease, 3, 10, 20) == 3);   // nobody asks
    CHECK(linux_right_click_as_left(&inside));
    CHECK(button(kPress, 3, 10.5f, 20) == 2 && g_at[0] == 10.5f && g_at[1] == 20);
    CHECK(button(kRelease, 3, 90, 90) == 2);   // with its press, wherever it is let go
    CHECK(button(kRelease, 3, 90, 90) == 3);
    g_in = false;
    CHECK(button(kPress, 3, 1, 2) == 3 && button(kRelease, 3, 1, 2) == 3);
    g_in = true;
    g_at[0] = -1;
    CHECK(button(kPress, 2, 1, 2) == 2 && button(kRelease, 2, 1, 2) == 2 && button(kPress, 4, 1, 2) == 4 && button(kRelease, 4, 1, 2) == 4);
    CHECK(button(kMove, 3, 1, 2) == 3 && g_at[0] == -1);
}

static bool logged(const char* what) {
    for (const auto& l : g_log) if (l.find(what) != std::string::npos) return true;
    return false;
}
// Installs again as a build without these names, with one line that says what is off.
static bool installs(std::set<std::string> no, const char* line) {
    g_no = std::move(no);
    g_log.clear();
    g_hook = nullptr;
    linux_input_install();
    return g_log.size() == 1 && logged(line);
}

static void builds() {
    cinder_key_want(0x26, CTRL, true);
    CHECK(installs({"gpui_input"}, "not found on this build") && !g_hook);
    // No way to free an event: none is taken. Clicks still work, and the other way round.
    CHECK(installs({"gpui_input_drop"}, "plugin keybinds off (key events unknown on this build), rewritten clicks on"));
    CHECK(g_hook && !linux_keybinds_on() && key("up", CTRL) && button(kPress, 3, 1, 2) == 2 && button(kRelease, 3, 1, 2) == 2);
    CHECK(installs({"input_key_mods"}, "plugin keybinds off") && !linux_keybinds_on() && key("up", CTRL));
    CHECK(installs({"input_mouse_button"}, "plugin keybinds on, rewritten clicks off"));
    CHECK(linux_keybinds_on() && !key("up", CTRL) && !linux_right_click_as_left(&inside) && button(kPress, 3, 1, 2) == 3);
    CHECK(installs({"input_key", "input_mouse_down"}, "not found on this build") && !g_hook);
    g_enable = MH_ERROR_MEMORY_PROTECT;
    CHECK(installs({}, "hook gpui_input: failed") && !linux_keybinds_on() && !linux_right_click_as_left(&inside));
    g_enable = MH_OK;

    // Key events of another layout: keybinds off with one line that has nothing of the key in it.
    CHECK(g_bad.empty() && installs({}, "plugin keybinds on") && linux_keybinds_on() && !key("up", CTRL));
    g_log.clear();
    Event e = key_event(kKeyDown, "up", CTRL);
    e.b[0x38] = 9;
    CHECK(reaches(e) && reaches(e) && !linux_keybinds_on() && key("up", CTRL));
    CHECK(g_bad == std::vector<std::string>{"hook gpui_input"});
    CHECK(g_log.size() == 1 && logged("keys: a key event is not laid out as expected") && !logged("up"));
    CHECK(button(kPress, 3, 1, 2) == 2);   // clicks don't depend on it
}

int main() {
    names();
    layout();
    CHECK(!linux_keybinds_on() && !linux_right_click_as_left(&inside));
    CHECK(installs({}, "input: hook gpui_input: MH_OK, plugin keybinds on, rewritten clicks on") && linux_keybinds_on());
    cinder_set_key_listener(&listener);
    keybinds();
    number_row();
    repeats();
    history();
    CHECK(g_log.size() == 1);   // no key is ever logged
    clicks();
    builds();
    printf("%d checks, %d failed\n", g_checks, g_fail);
    return g_fail ? 1 : 0;
}
