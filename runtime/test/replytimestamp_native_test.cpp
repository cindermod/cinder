// ReplyTimestamp's native side (plugins/replyTimestamp/native.cpp) on Linux, without Phoenix: which
// previews get a time, and what happens to the name they had.
//   sh test/replytimestamp_native_test.sh   (from runtime/; Linux)
#include "test/plugin_native.h"

#include <cstdlib>

using u64 = uint64_t;
struct Preview { u64 author, author_id, has_ref, ref; u64 between[30]; u64 name, name_len; };
static_assert(offsetof(Preview, ref) == 0x18 && offsetof(Preview, name) == 0x110);
static Preview g_made;
static u64 g_a11 = 0;
#define ARGS12 u64 a1, u64 a2, u64 a3, u64 a4, u64 a5, u64 a6, u64 a7, u64 a8, u64 a9, u64 a10, u64 a11, u64 a12
static u64 quote(ARGS12) { g_a11 = a11; *(Preview*)a1 = g_made; return a1; }

static int g_freed = 0;
static size_t g_freed_size = 0;
static void dealloc(void* p, size_t size, size_t) { g_freed++, g_freed_size = size; free(p); }
void* native_alloc(size_t, size_t size) { return malloc(size); }
int cinder_clock_hours() { return 24; }
static bool g_js_busy = false;
static std::string g_other_name;   // what a plugin calls the author (messageReplyName), or nothing
static u64 g_asked[3];
bool cinder_js_message_reply_name(uint64_t answered, uint64_t author, uint64_t reply, const std::string&, std::string& out) {
    g_asked[0] = answered, g_asked[1] = author, g_asked[2] = reply;
    if (!g_js_busy) out = g_other_name;
    return !g_js_busy;
}

struct Arc { u64 strong, weak; char text[8]; };
static Arc* name(u64 strong) { Arc* a = (Arc*)malloc(sizeof(Arc)); *a = {strong, 1, {'A', 'l', 'i', 'c', 'e'}}; return a; }

int main() {
    g_plugin = "ReplyTimestamp";
    g_fields = {{"reply_ref_id", 0x18}, {"reply_author_name_len", 0x118}};
    const std::map<std::string, void*> all = {{"reply_quote", (void*)&quote}, {"rust_dealloc", (void*)&dealloc}};
    start(all);
    auto* h = hooked(&quote);
    CHECK(h);
    if (!h) return finish();
    Preview out;
    auto draw = [&](u64 has_ref, u64 ref, u64 strong) {
        g_made = {1, 100000000000000001, has_ref, ref, {}, (u64)name(strong), 5};
        h((u64)&out, 0, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12);
        Arc* a = (Arc*)out.name;
        std::string s(a->text, out.name_len);
        return s;
    };
    const u64 old = 100000000000000002;   // some day in 2015
    // The time goes after the name; the old name is released, and freed when nobody else had it.
    std::string s = draw(1, old, 1);
    CHECK(s.rfind("Alice [", 0) == 0 && s.back() == ']' && s.find("/2015") != std::string::npos);
    CHECK(g_freed == 1 && g_freed_size == 24 && g_a11 == 11);
    free((void*)out.name);
    s = draw(1, old, 2);
    CHECK(s.rfind("Alice [", 0) == 0 && g_freed == 1 && ((Arc*)g_made.name)->strong == 1);
    free((void*)out.name), free((void*)g_made.name);
    // No reference: the word where its id would be is whatever was there, so it says nothing.
    CHECK(draw(0, old, 1) == "Alice" && out.name == g_made.name);
    free((void*)out.name);
    CHECK(draw(1, 5, 1) == "Alice");      // not an id
    free((void*)out.name);
    // Another plugin's name for the author, also with this plugin off, and the last one while JS is busy.
    g_other_name = "Al";
    s = draw(1, old, 1);
    CHECK(s.rfind("Al [", 0) == 0 && g_asked[0] == old && g_asked[1] == 100000000000000001 && g_asked[2] == 0);
    free((void*)out.name);
    g_enabled = false;
    CHECK(draw(1, old, 1) == "Al");
    free((void*)out.name);
    g_js_busy = true;
    CHECK(draw(1, old, 1) == "Al");
    free((void*)out.name);
    g_js_busy = false, g_other_name.clear();
    CHECK(draw(1, old, 1) == "Alice");
    free((void*)out.name);
    g_enabled = true;
    // Without a field: off.
    g_fields.erase("reply_ref_id");
    start(all);
    CHECK(g_hooks.empty() && logged("fields not found"));
    return finish();
}
