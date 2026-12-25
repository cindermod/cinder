// The submit hook of the message box (ui/composer.cpp) without Phoenix: a text over 4000 characters that
// starts one of Cinder's commands stays in the box, wherever the command starts; any other goes to
// Phoenix as it came. Plugins are asked about a message of any length. Only the message box's own Enter
// is answered: a GIF picked in the picker, and another text box's Enter, get Phoenix's answer. Symbols,
// MinHook and JS are stubbed below.
//   sh test/composer_native_test.sh   (from runtime/; Linux)
#include <MinHook.h>
#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <map>
#include <string>
#include <vector>
#include "core/enter_guard.h"

bool composer_install();

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

static uint8_t g_submit[16], g_change[16];
static uint8_t *g_submit_ret_at = nullptr, *g_change_ret_at = nullptr;   // where box_submit and box_change go on
static int g_asked = 0;
static std::vector<std::string> g_refuse_asked, g_pre_asked, g_ran;   // what each question got
static bool g_refuse = false;
static int g_pre = 0;

void vp_log(const char*, ...) {}
uint8_t* cinder_exe_base() { return g_submit; }
uint8_t* cinder_symbol_opt(const char* name) {
    return !strcmp(name, "submit_classify") ? g_submit : !strcmp(name, "autocomplete_enter") ? g_change
        : !strcmp(name, "submit_classify_ret") ? g_submit_ret_at : !strcmp(name, "autocomplete_enter_ret") ? g_change_ret_at : nullptr;
}
// As core/js.cpp answers while JavaScript is up, with these commands registered.
static const std::vector<std::string> kNames{"tenor", "create friend invite"};
bool cinder_js_too_long_command(const std::string& text) { return enter_names_command(kNames, text); }
bool cinder_js_has_command(const std::string& text) { return enter_names_command(kNames, text); }
int cinder_js_run_command(const std::string& text, uint64_t) { g_ran.push_back(text); return enter_names_command(kNames, text); }
bool cinder_js_refuse_send(const std::string& text, uint64_t) { g_refuse_asked.push_back(text); return g_refuse; }
int cinder_js_pre_send(const std::string& text, uint64_t) { g_pre_asked.push_back(text); return g_pre; }
void cinder_set_composer_at_enter(bool) {}
static std::string g_box;   // the box Enter was pressed in
static bool g_box_read = true;
bool ui_inject_box_text(const void*, void*, std::string* out) { if (g_box_read) *out = g_box; return g_box_read; }
bool ui_inject_pane_text(const void*, uint64_t, std::string*) { return false; }
int64_t cinder_field_opt(const char*, int64_t absent) { return absent; }

// Phoenix's own: what it was given is what would be sent.
static std::string g_sent;
static int g_sends = 0;
static uint64_t g_extra[2];
static void* __fastcall submit_orig(void* out, void*, uint64_t, const char* text, size_t len, uint64_t a6, uint64_t a7) {
    g_sends++;
    g_extra[0] = a6;
    g_extra[1] = a7;
    g_sent.assign(text, len);
    *(uint64_t*)out = 0;
    return out;
}

// Phoenix's autocomplete_enter: whether the box has a change of its own to make, and how often it was asked.
static bool g_has_change = true;
static int g_change_asked = 0;
static bool __fastcall change_orig(void*, void*, void*) { g_change_asked++; return g_has_change; }

static std::map<void*, void*> g_hooks;
MH_STATUS WINAPI MH_CreateHook(LPVOID target, LPVOID detour, LPVOID* orig) {
    g_hooks[target] = detour;
    *orig = target == g_submit ? (void*)&submit_orig : (void*)&change_orig;
    return MH_OK;
}
MH_STATUS WINAPI MH_EnableHook(LPVOID) { return MH_OK; }
const char* WINAPI MH_StatusToString(MH_STATUS) { return "MH_OK"; }
MH_STATUS cinder_enable_hook(void*, const char*) { return MH_OK; }
static void (*g_when_out)() = nullptr;
void cinder_hooks_when_out(void*, void (*fn)()) { g_when_out = fn; }
void cinder_hooks_unit_begin() {}
void cinder_hooks_unit_end() {}
void cinder_hooks_unit_fail() {}

using submit_t = void*(__fastcall*)(void*, void*, uint64_t, const char*, size_t, uint64_t, uint64_t);   // (two more than Phoenix has now)
using change_t = bool(__fastcall*)(void*, void*, void*);
// Phoenix's calls. The message box's own are box_submit and box_change; where each goes on after its call
// is found by calling a function that notes it.
#define CALLER __attribute__((noinline, noclone))
static uint8_t* g_from = nullptr;
static void* __fastcall note_submit(void* out, void*, uint64_t, const char*, size_t, uint64_t, uint64_t) { g_from = (uint8_t*)_ReturnAddress(); return out; }
static bool __fastcall note_change(void*, void*, void*) { g_from = (uint8_t*)_ReturnAddress(); return false; }
CALLER static void box_submit(submit_t f, void* out, const std::string& t) {
    f(out, nullptr, 100000000000000001ull, t.data(), t.size(), 6, 7);
    g_asked += 1;
}
CALLER static void gif_submit(submit_t f, void* out, const std::string& t) {   // a GIF picked in the picker
    f(out, nullptr, 100000000000000001ull, t.data(), t.size(), 6, 7);
    g_asked += 2;
}
CALLER static bool box_change(change_t f) { bool r = f(nullptr, nullptr, nullptr); g_asked += 3; return r; }
CALLER static bool edit_change(change_t f) { bool r = f(nullptr, nullptr, nullptr); g_asked += 4; return r; }   // a message being edited

// Presses Enter with this text. True: it stays in the box; else Phoenix got it, unchanged.
static bool stays(const std::string& text) {
    uint64_t out[0x48 / 8];
    memset(out, 0xff, sizeof out);
    int before = g_sends;
    box_submit((submit_t)g_hooks.at(g_submit), out, text);
    bool sent = g_sends > before;
    CHECK(!sent || (g_extra[0] == 6 && g_extra[1] == 7));
    CHECK(sent ? g_sent == text : out[0] == 3);
    return !sent;
}

// Enter with this text in the message box, which has a change of its own to make. True: Phoenix makes it.
static bool phoenix_gets(const std::string& text) {
    int before = g_change_asked;
    g_box = text;
    bool taken = box_change((change_t)g_hooks.at(g_change));
    CHECK(taken == (g_change_asked > before));
    return taken;
}

int main() {
    // Without the places its own Enter goes on to, nothing is hooked: every caller would look alike.
    CHECK(!composer_install() && g_hooks.empty());
    uint64_t noted[0x48 / 8];
    box_submit(note_submit, noted, "");
    g_submit_ret_at = g_from;
    CHECK(composer_install() && g_hooks.count(g_submit) && !g_hooks.count(g_change));
    box_change(note_change);
    g_change_ret_at = g_from;
    CHECK(composer_install() && g_hooks.count(g_change));
    const std::string tail(5000, 'x');
    CHECK(stays("/tenor " + tail));
    CHECK(!stays("/gif " + tail));
    CHECK(!stays(tail));

    // The command at every place around byte 400, and far behind it.
    int sent = 0, kept = 0;
    std::vector<size_t> before;
    for (size_t n = 370; n <= 410; n++) before.push_back(n);
    for (size_t n : {1000, 3995, 4000, 60000}) before.push_back(n);
    for (size_t n : before) {
        const std::string space(n, ' ');
        for (const char* c : {"/tenor ", "/tenor\n", "/tenor\xE3\x80\x80", "/create friend invite "}) sent += !stays(space + c + tail);
        // Not Cinder's: a longer name, though a cut right behind "tenor" would look like the command
        for (const char* c : {"/tenors ", "/tenor-gif ", "/create friend ", "tenor "}) kept += stays(space + c + tail);
    }
    printf("a command behind white space: %d of %zu sent as a message, %d of %zu others kept\n", sent, before.size() * 4, kept, before.size() * 4);
    CHECK(sent == 0);
    CHECK(kept == 0);
    // White space of three bytes each, and nothing after the name
    std::string wide;
    for (int i = 0; i < 4000; i++) wide += "\xE3\x80\x80";
    CHECK(stays(wide + "/tenor"));
    CHECK(!stays(wide + "/tenors"));
    CHECK(!stays(wide));

    CHECK(g_ran.empty());   // (none of these is short enough to be run)

    // A message of any length: both checks get all of it, and either keeps it in the box
    std::string kana, long_kana;
    for (int i = 0; i < 1400; i++) kana += "\xE3\x81\x82";   // 4200 bytes: Discord takes it from everybody
    for (int i = 0; i < 4000; i++) long_kana += "\xE3\x81\x82";
    for (const std::string& t : {std::string("hi"), std::string(4000, 'x'), std::string(4001, 'x'), kana, long_kana, std::string(300000, 'x')}) {
        g_refuse_asked.clear();
        g_pre_asked.clear();
        CHECK(!stays(t));
        CHECK(g_refuse_asked == std::vector<std::string>{t} && g_pre_asked == std::vector<std::string>{t});
        g_refuse = true;
        CHECK(stays(t));
        g_refuse = false;
        for (int answer : {1, 2}) {   // cancelled, or still being checked
            g_pre = answer;
            CHECK(stays(t));
        }
        g_pre = 0;
    }
    g_refuse = true;   // also one that starts with "/"
    CHECK(stays("/gif " + tail));
    g_refuse = false;
    // A command of 4000 characters, more bytes than that, runs
    const std::string search = "/tenor " + long_kana.substr(0, 3 * 3993);
    uint64_t out[0x48 / 8];
    int before_run = g_sends;
    box_submit((submit_t)g_hooks.at(g_submit), out, search);
    CHECK(out[0] == 4 && g_sends == before_run && g_ran == std::vector<std::string>{search});
    CHECK(stays(search + "\xE3\x81\x82") && g_ran.size() == 1);
    // "/..." that isn't Cinder's, short or long: the plugins are asked once, with all of it, and Phoenix
    // gets it as it was typed (it may be a command of Discord or a bot)
    g_ran.clear();
    for (const std::string& t : {std::string("/gif cat"), std::string("  /gif cat"), std::string("/"), "/gif " + tail, "/gif " + long_kana}) {
        g_pre_asked.clear();
        CHECK(!stays(t));
        CHECK(g_pre_asked == std::vector<std::string>{t});
        for (int answer : {1, 2}) {
            g_pre = answer;
            CHECK(stays(t));
        }
        g_pre = 0;
    }
    // Cinder's own never leave as a message: not asked, and a plugin that cancels doesn't stop them
    g_pre_asked.clear();
    g_ran.clear();
    g_pre = 1;
    before_run = g_sends;
    box_submit((submit_t)g_hooks.at(g_submit), out, "/tenor cat");
    CHECK(out[0] == 4 && g_sends == before_run && g_ran == std::vector<std::string>{"/tenor cat"});
    CHECK(stays("/tenor " + tail) && g_pre_asked.empty());
    g_pre = 0;

    // A GIF picked in the picker: Phoenix sends it whatever the answer, so its answer is
    // Phoenix's, no plugin is asked at this point (the message's request is checked), no command is run
    g_refuse_asked.clear();
    g_pre_asked.clear();
    g_ran.clear();
    g_refuse = true;
    g_pre = 1;
    for (const char* t : {"https://example.com/cat.gif", "/tenor cat"}) {
        before_run = g_sends;
        gif_submit((submit_t)g_hooks.at(g_submit), out, t);
        CHECK(g_sends == before_run + 1 && g_sent == t && out[0] == 0 && g_extra[0] == 6 && g_extra[1] == 7);
    }
    CHECK(g_refuse_asked.empty() && g_pre_asked.empty() && g_ran.empty());
    CHECK(stays("hi"));   // (typed: refused)
    g_refuse = false;
    g_pre = 0;

    // Phoenix's own change of the box at Enter goes first, but not for a Cinder command: that is run as typed
    for (const char* t : {"/tenor", "/tenor cat", "  /tenor cat", "/create friend invite", "/tenor @ali"}) CHECK(!phoenix_gets(t));
    for (const char* t : {"/gif", "/gif cat", "/ten", "hi @ali", ""}) CHECK(phoenix_gets(t));
    // with none to make, Enter goes on to the send
    g_has_change = false;
    g_box = "/gif";
    CHECK(!box_change((change_t)g_hooks.at(g_change)));
    g_has_change = true;
    // The box can't be read: nothing is guessed
    g_box_read = false;
    CHECK(phoenix_gets("/tenor cat"));
    g_box_read = true;
    // Another text box's Enter is Phoenix's, whatever its text: "false" would save the edit
    g_box = "/tenor cat";
    CHECK(edit_change((change_t)g_hooks.at(g_change)));
    CHECK(!box_change((change_t)g_hooks.at(g_change)));
    // The submit hook didn't go in after all: then nothing here may lead a command past Phoenix, it would be posted
    g_when_out();
    CHECK(phoenix_gets("/tenor cat"));
    printf("composer_native: %d checks, %d failed\n", g_checks, g_fail);
    return g_fail ? 1 : 0;
}
