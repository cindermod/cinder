// The texts Cinder keeps for Phoenix (ui/text_pool.h): a plugin's ever-changing text neither fills the memory nor pushes
// out the texts that are kept already.
//   sh test/text_pool_test.sh   (from runtime/)
#include "ui/text_pool.h"
#include <cstdio>

static int g_fail = 0;
static void check(bool ok, const char* what) {
    printf("%s %s\n", ok ? "PASS" : "FAIL", what);
    if (!ok) g_fail++;
}

int main() {
    TextPool pool;
    const std::string& own = pool.keep("Settings");
    const std::string* first = pool.keep_some("text 0");
    const char* where = first->c_str();
    size_t kept = 1;
    for (size_t i = 1; i < TextPool::kSome + 100; i++) kept += pool.keep_some("text " + std::to_string(i)) != nullptr;
    check(kept == TextPool::kSome, "only so many of a plugin's texts are kept");
    check(pool.keep_some("text 0") == first && first->c_str() == where && *first == "text 0", "one that is kept is found where it was, also when the pool is full");
    check(pool.keep_some("Settings") == &own, "and so is one of Cinder's own");
    check(pool.keep("Appearance") == "Appearance", "Cinder's own texts are kept after that too");
    printf(g_fail ? "%d FAILED\n" : "all passed\n", g_fail);
    return g_fail ? 1 : 0;
}
