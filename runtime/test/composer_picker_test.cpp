// Enter in the command picker (ui/composer.cpp) without Phoenix: when a Cinder command typed in full
// goes before the highlighted row, and that everything chosen on purpose stays with Phoenix. Symbols,
// fields, MinHook, the message box and JS are stubbed below; phoenix_enter does what picker_enter does
// on 2.0.101989 (docs/composer-submit-research.md section 8).
//   sh test/composer_picker_test.sh   or   test\composer_picker_test.cmd   (from runtime/)
#include <windows.h>
#include <MinHook.h>
#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <map>
#include <string>
#include "core/hook_batch.h"
#include "core/symbols.h"

bool composer_install();

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; fprintf(stderr, "%s:%d: CHECK(%s) failed\n", __FILE__, __LINE__, #c); } } while (0)

constexpr int64_t kState = 0x980, kIndex = kState + 0xa8, kKind = kState + 0xb0;
constexpr uint64_t kRows = 3, kCx = 0x7777;
alignas(8) static uint8_t g_pane[0x1000];
static uint8_t g_exe[0x100];
static std::string g_box;         // the message box
static bool g_readable = true;    // whether the pane is the view Cinder knows
static int g_reads = 0;
static std::map<std::string, int> g_symbols;
static std::map<std::string, int64_t> g_fields;

void vp_log(const char*, ...) {}
uint8_t* cinder_exe_base() { return g_exe; }
uint8_t* cinder_symbol_opt(const char* name) { auto i = g_symbols.find(name); return i == g_symbols.end() ? nullptr : g_exe + i->second; }
int64_t cinder_field_opt(const char* name, int64_t absent) { auto i = g_fields.find(name); return i == g_fields.end() ? absent : i->second; }
int cinder_js_run_command(const std::string&, uint64_t) { return 0; }
bool cinder_js_too_long_command(const std::string&) { return false; }
int cinder_js_pre_send(const std::string&, uint64_t) { return 0; }
void cinder_set_composer_at_enter(bool) {}
bool cinder_js_refuse_send(const std::string&, uint64_t) { return false; }
bool cinder_js_has_command(const std::string& t) { return t == "/preview" || t.rfind("/preview ", 0) == 0; }
bool ui_inject_box_text(const void*, void*, std::string*) { return false; }
bool ui_inject_pane_text(const void* pane, uint64_t cx, std::string* out) {
    g_reads++;
    if (!g_readable || pane != g_pane || cx != kCx) return false;
    *out = g_box;
    return true;
}

uint64_t ui_inject_pane_channel(const void*) { return 0; }   // (chosen commands: composer_native_test)
void ui_inject_set_box_listener(void (*)(uint64_t, const std::string&)) {}

static uint64_t& index_() { return *(uint64_t*)(g_pane + kIndex); }
static uint32_t& state_() { return *(uint32_t*)(g_pane + kState); }
static uint32_t& kind_() { return *(uint32_t*)(g_pane + kKind); }

// Phoenix's two functions.
static int64_t g_chose = -1;
static bool g_sent = false;
constexpr uint64_t kEnterLeaves = 0x1122334455667788, kMoveLeaves = 0x99aabbccddeeff01;
static uint64_t __fastcall phoenix_enter(uint8_t* pane, void* window, uint64_t cx) {
    CHECK(pane == g_pane && window == (void*)g_exe && cx == kCx);
    if (state_() != 2 && index_() < kRows) { g_chose = (int64_t)index_(); return kEnterLeaves; }
    if (state_() != 2) g_sent = true;
    state_() = 2;
    return kEnterLeaves;
}
static uint64_t __fastcall phoenix_move(uint8_t* pane, int64_t delta, uint64_t cx) {
    CHECK(pane == g_pane && cx == kCx);
    if (state_() != 2) index_() = (index_() + kRows + (uint64_t)delta) % kRows;
    return kMoveLeaves;
}

static std::map<void*, std::pair<void*, bool>> g_hooks;
static const char* g_refuse = "";   // the hook MinHook doesn't make
MH_STATUS WINAPI MH_CreateHook(LPVOID target, LPVOID detour, LPVOID* orig) {
    if (target == cinder_symbol_opt(g_refuse)) return MH_ERROR_MEMORY_ALLOC;
    g_hooks[target] = {detour, false};
    if (target == cinder_symbol_opt("picker_enter")) *orig = (void*)&phoenix_enter;
    if (target == cinder_symbol_opt("picker_move")) *orig = (void*)&phoenix_move;
    return MH_OK;
}
MH_STATUS WINAPI MH_EnableHook(LPVOID target) { g_hooks.at(target).second = true; return MH_OK; }
const char* WINAPI MH_StatusToString(MH_STATUS) { return "status"; }
MH_STATUS cinder_enable_hook(void* target, const char*) { return MH_EnableHook(target); }
static void (*g_when_out)() = nullptr;
void cinder_hooks_when_out(void*, void (*fn)()) { g_when_out = fn; }
// The two hooks of the picker are one unit, broken when one of them couldn't be made.
static int g_unit = 0, g_units = 0, g_broken = 0;
void cinder_hooks_unit_begin() { g_unit++; g_units++; }
void cinder_hooks_unit_end() { g_unit--; }
void cinder_hooks_unit_fail() { g_broken += g_unit > 0; }

static bool hooked(const char* name) {
    auto i = g_hooks.find(cinder_symbol_opt(name));
    return i != g_hooks.end() && i->second.second;
}

// Phoenix opens the picker for the text: the first row is highlighted.
static void type(const char* text, uint32_t kind = '/') { g_box = text; state_() = 0; kind_() = kind; index_() = 0; }
static void arrow(int64_t delta) {
    CHECK(((uint64_t(__fastcall*)(uint8_t*, int64_t, uint64_t))g_hooks.at(cinder_symbol_opt("picker_move")).first)(g_pane, delta, kCx) == kMoveLeaves);
}
// 'c' + row: Phoenix chose it; 's': the picker is closed and the text sent on
static std::string press_enter() {
    g_chose = -1;
    g_sent = false;
    CHECK(((uint64_t(__fastcall*)(uint8_t*, void*, uint64_t))g_hooks.at(cinder_symbol_opt("picker_enter")).first)(g_pane, g_exe, kCx) == kEnterLeaves);
    return g_chose >= 0 ? "c" + std::to_string(g_chose) : g_sent ? "s" : "-";
}

int main() {
    const std::map<std::string, int> symbols = {{"submit_classify", 0x10}, {"autocomplete_enter", 0x20}, {"picker_enter", 0x30}, {"picker_move", 0x40},
        {"submit_classify_ret", 0x50}, {"autocomplete_enter_ret", 0x60}};   // (Linux)
    const std::map<std::string, int64_t> fields = {{"picker_state", kState}, {"picker_index", kIndex}, {"picker_kind", kKind}};
    // One of them missing: neither hook, the rest of the message box works.
    for (const char* missing : {"picker_enter", "picker_move", "picker_state", "picker_index", "picker_kind"}) {
        g_hooks.clear();
        g_symbols = symbols;
        g_fields = fields;
        g_symbols.erase(missing);
        g_fields.erase(missing);
        CHECK(composer_install());
        CHECK(g_hooks.size() == 2 && hooked("submit_classify") && hooked("autocomplete_enter"));
    }
    g_symbols = symbols;
    g_fields = fields;
    CHECK(composer_install());
    CHECK(hooked("picker_enter") && hooked("picker_move"));
    CHECK(g_units == 1 && g_unit == 0 && g_broken == 0);
    for (const char* refused : {"picker_enter", "picker_move"}) {
        g_hooks.clear();
        g_broken = 0;
        g_refuse = refused;
        CHECK(composer_install() && g_broken == 1 && !hooked("picker_enter") && !hooked("picker_move"));
    }
    g_refuse = "";
    g_hooks.clear();
    CHECK(composer_install() && hooked("picker_enter") && hooked("picker_move"));

    // A Cinder command typed in full goes before the row Phoenix highlighted by itself (#406).
    type("/preview a");
    CHECK(press_enter() == "s");
    type("  /preview");
    CHECK(press_enter() == "c0");        // (the stub names no command with spaces in front)
    type("/preview");
    CHECK(press_enter() == "s");

    // Anything else is Phoenix's: a name only begun, another command, one that begins with ours.
    for (const char* t : {"/prev", "/mix a", "/previewer", "/", "", "hello /preview"}) {
        type(t);
        CHECK(press_enter() == "c0");
    }

    // Chosen with the arrow keys: the row, also when the name is a Cinder command's.
    type("/preview a");
    arrow(1);
    CHECK(press_enter() == "c1");
    type("/preview a");
    arrow(1);
    arrow(-1);
    CHECK(press_enter() == "c0");
    // ... for that text only: typing on takes the choice back, and so does the Enter itself.
    type("/preview a");
    arrow(1);
    type("/preview ab");
    CHECK(press_enter() == "s");
    type("/preview a");
    arrow(1);
    CHECK(press_enter() == "c1");
    type("/preview a");
    CHECK(press_enter() == "s");
    // ... and only for the row it went to: closed and opened again, the first row is Phoenix's.
    type("/preview a");
    arrow(1);
    type("/preview a");
    CHECK(press_enter() == "s");

    // The pickers for a chosen command's options, /gif, /sticker, mentions and emoji.
    for (uint32_t kind : {1u, 2u, 3u, 7u, 0xeu, (uint32_t)'@', (uint32_t)':'}) {
        type("/preview a", kind);
        g_reads = 0;
        arrow(1);
        CHECK(press_enter() == "c1" && g_reads == 0);   // their text is not even read
    }
    // Closed: nothing is written.
    type("/preview a");
    state_() = 2;
    CHECK(press_enter() == "-" && index_() == 0);
    // A view Cinder does not know: nothing is read or written.
    type("/preview a");
    g_readable = false;
    CHECK(press_enter() == "c0");
    g_readable = true;
    CHECK(press_enter() == "s");
    // The submit hook didn't go in after all: the command would be posted, so the row is Phoenix's as before.
    g_when_out();
    type("/preview a");
    CHECK(press_enter() == "c0");

    printf("composer_picker_test: %d checks, %d failed\n", g_checks, g_fail);
    return g_fail ? 1 : 0;
}
