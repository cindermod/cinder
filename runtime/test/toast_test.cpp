// Toasts (core/toast.cpp) without Phoenix: one that Discord fails on doesn't take the others with it, and nothing that
// ends a round early turns toasts off for good. Symbols, MinHook and Phoenix's functions are stubbed below.
//   sh test/toast_test.sh   (from runtime/; Linux)
#include "core/toast.cpp"
#include <cstdarg>
#include <cstdio>
#include <stdexcept>
#include <vector>

static int g_fail = 0;
#define CHECK(c) do { if (!(c)) { g_fail++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

static uint8_t f_current[16];
static std::vector<std::string> g_shown;
static std::string g_text;
static bool g_no_memory = false;

static void phoenix_show(const uint64_t*, void*, void*, uint8_t) {
    if (g_text == "exception") throw std::runtime_error("made up");
    if (g_text == "fault") *(volatile int*)8 = 0;
    g_shown.push_back(g_text);
}
static uint8_t* phoenix_current(void* app) { return (uint8_t*)app; }

void vp_log(const char*, ...) {}
void modal_redraw_any() {}
uint8_t* cinder_symbol_opt(const char* name) {
    return !strcmp(name, "toast_show") ? (uint8_t*)&phoenix_show : !strcmp(name, "theme_current") ? f_current : nullptr;
}
bool cinder_smolstr_can_make() { return true; }
bool cinder_smolstr_make(void*, const char* s, size_t n) {
    if (g_no_memory) throw std::bad_alloc();
    g_text.assign(s, n);
    return true;
}
MH_STATUS WINAPI MH_CreateHook(LPVOID, LPVOID, LPVOID* orig) { *orig = (void*)&phoenix_current; return MH_OK; }
MH_STATUS cinder_enable_hook(void*, const char*) { return MH_OK; }
const char* WINAPI MH_StatusToString(MH_STATUS) { return ""; }

int main() {
    cinder_fault_handler_install();
    CHECK(toast_install(nullptr) && toast_available());
    int app = 0;
    auto frame = [&] { CHECK(hook_current(&app) == (uint8_t*)&app); };

    for (const char* t : {"one", "exception", "two", "fault", "three"}) toast_show(t, 0);
    frame();
    CHECK((g_shown == std::vector<std::string>{"one", "two", "three"}));

    // Out of memory on the way there: a guarded block further up stops it.
    toast_show("lost", 0);
    g_no_memory = true;
    bool stopped = false;
    SEH_TRY { frame(); } SEH_EXCEPT(EXCEPTION_EXECUTE_HANDLER) { stopped = true; }
    CHECK(stopped);
    g_no_memory = false;
    toast_show("four", 0);
    frame();
    CHECK(g_shown.back() == "four");

    printf(g_fail ? "%d FAILED\n" : "all passed\n", g_fail);
    return g_fail ? 1 : 0;
}
