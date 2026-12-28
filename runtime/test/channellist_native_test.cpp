// The channel list's two name hooks (ui/channel_list.cpp) without Phoenix, with its calling convention as
// on Linux: which rows are asked about, what Phoenix's functions get instead of a name, that every argument
// goes through, that each name keeps the right number of references, and that the item is as it was after
// the call; and that nobody is asked while no plugin names channels. Phoenix's functions, its allocator, MinHook and JS are stubbed below.
//   sh test/channellist_native_test.sh   (from runtime/; Linux)
#include <MinHook.h>
#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <map>
#include <string>
#include <unistd.h>
#include "core/names_used.h"
#include "test/hook_at_once.h"   // (no batch in a test: hooks go in at once)

bool channel_list_install();

static int g_fail = 0, g_checks = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; fprintf(stderr, "%s:%d: CHECK(%s) failed\n", __FILE__, __LINE__, #c); } } while (0)

using u64 = uint64_t;
static constexpr u64 kChannel = 100000000000000001ull;

// ---- Phoenix's allocator: what is alive, with its size
static std::map<void*, size_t> g_alive;
void* native_alloc(size_t align, size_t size) {
    CHECK(align == 8);
    void* p = malloc(size);
    g_alive[p] = size;
    return p;
}
static void dealloc_stub(void* p, size_t size, size_t align) {
    CHECK(align == 8 && g_alive.count(p) && g_alive[p] == size);
    g_alive.erase(p);
    free(p);
}

struct Arc { u64 strong, weak; char text[1]; };
static Arc* arc_of(const std::string& s, u64 strong) {
    Arc* a = (Arc*)native_alloc(8, (16 + s.size() + 7) & ~(size_t)7);
    a->strong = strong;
    a->weak = 1;
    memcpy((char*)a + 16, s.data(), s.size());
    return a;
}
static void arc_drop(Arc* a, size_t len) { if (--a->strong == 0) dealloc_stub(a, (16 + len + 7) & ~(size_t)7, 8); }

// ---- symbols, MinHook, JS
static std::map<std::string, int64_t> g_fields;
static std::string g_absent;
static uint8_t g_label_fn[16], g_item_fn[16], g_exe[16];
void vp_log(const char*, ...) {}
uint8_t* cinder_exe_base() { return g_exe; }
int64_t cinder_field(const char* name, int64_t) { return g_fields.count(name) ? g_fields[name] : INT64_MIN; }
uint8_t* cinder_symbol_opt(const char* name) {
    std::string n = name;
    if (n == g_absent) return nullptr;
    if (n == "rust_dealloc") return (uint8_t*)&dealloc_stub;
    return n == "channel_list_label" ? g_label_fn : n == "channel_list_item" ? g_item_fn : nullptr;
}

static int g_rows = -1, g_asked = 0;
static bool g_js_free = true, g_used = true, g_kept = false;
static uint32_t g_gen = 1;
bool cinder_names_used(uint32_t what) { CHECK(what == kNamesChannel); return g_used; }
uint32_t cinder_deco_gen() { return g_gen; }
static std::string g_answer, g_seen_name;
static u64 g_seen_channel = 0;
void cinder_channel_list_rows_set(int rows) { g_rows = rows; }
bool cinder_js_channel_list_name(uint64_t channel, const std::string& name, bool kept, std::string& out) {
    g_asked++;
    g_kept = kept;
    g_seen_channel = channel;
    g_seen_name = name;
    if (!g_js_free) return false;
    out = g_answer;
    return true;
}

// label(out, &ElementId, ArcInner<str>*, len) -> out: keeps the reference it is given
static u64 g_got[8];
static std::string g_label;
static u64 __fastcall label_orig(u64 a1, u64 a2, u64 a3, u64 a4, u64 a5, u64 a6, u64 a7, u64 a8) {
    u64 a[8] = {a1, a2, a3, a4, a5, a6, a7, a8};
    memcpy(g_got, a, sizeof a);
    g_label.assign(((Arc*)a3)->text, a4);
    arc_drop((Arc*)a3, a4);
    return a1;
}

// item(&item, 5 words, 1 on the stack): clones the name, as Phoenix's row does
static constexpr size_t kName = 0x78, kId = 0xd8;
static std::string g_item_name;
static Arc* g_clone = nullptr;
static u64 __fastcall item_orig(u64 a1, u64 a2, u64 a3, u64 a4, u64 a5, u64 a6, u64 a7, u64 a8) {
    u64 a[8] = {a1, a2, a3, a4, a5, a6, a7, a8};
    memcpy(g_got, a, sizeof a);
    const uint8_t* p = (const uint8_t*)a1 + kName;
    g_clone = nullptr;
    if (p[0] <= 23) g_item_name.assign((const char*)p + 1, p[0]);
    else {
        const u64 ptr = *(const u64*)(p + 8), len = *(const u64*)(p + 16);
        if (p[0] == 25) { g_clone = (Arc*)ptr; g_clone->strong++; }
        g_item_name.assign((const char*)ptr + (p[0] == 25 ? 16 : 0), len);
    }
    return 0x1234;
}

static std::map<void*, void*> g_hooks;
static bool g_create_fails = false;
MH_STATUS WINAPI MH_CreateHook(LPVOID target, LPVOID detour, LPVOID* orig) {
    if (g_create_fails) return MH_ERROR_MEMORY_ALLOC;
    g_hooks[target] = detour;
    *orig = target == g_label_fn ? (void*)&label_orig : (void*)&item_orig;
    return MH_OK;
}
MH_STATUS WINAPI MH_EnableHook(LPVOID) { return MH_OK; }
MH_STATUS WINAPI MH_RemoveHook(LPVOID target) { g_hooks.erase(target); return MH_OK; }
const char* WINAPI MH_StatusToString(MH_STATUS st) { return st == MH_OK ? "MH_OK" : "failed"; }

using fn4 = u64 (*)(u64, u64, u64, u64);
using fn7 = u64 (*)(u64, u64, u64, u64, u64, u64, u64);

// One label call the way Phoenix makes it: with 4 arguments. The name has `strong` references, one of them
// the call's own.
static void label(const char* key, uint8_t tag, u64 channel, const std::string& name, Arc* a) {
    alignas(8) uint8_t id[0x28] = {5};
    memcpy(id + 8, &channel, 8);
    id[0x10] = tag;
    const u64 text = (u64)key, len = strlen(key);
    memcpy(id + 0x18, &text, 8);
    memcpy(id + 0x20, &len, 8);
    uint8_t before[0x28], out[0x40];
    memcpy(before, id, sizeof id);
    CHECK(((fn4)g_hooks.at(g_label_fn))((u64)out, (u64)id, (u64)a, name.size()) == (u64)out);
    CHECK(g_got[0] == (u64)out && g_got[1] == (u64)id && memcmp(id, before, sizeof id) == 0);
}

struct Item {
    alignas(8) uint8_t bytes[0x200];
    Arc* arc = nullptr;
    size_t len;
    Item(const std::string& name, uint8_t tag, u64 channel) : len(name.size()) {
        memset(bytes, 0x5a, sizeof bytes);
        memcpy(bytes + kId, &channel, 8);
        uint8_t* p = bytes + kName;
        if (tag <= 23) { p[0] = (uint8_t)name.size(); memcpy(p + 1, name.data(), name.size()); return; }
        p[0] = tag;
        u64 ptr = (u64)name.data(), n = name.size();
        if (tag == 25) ptr = (u64)(arc = arc_of(name, 1));
        memcpy(p + 8, &ptr, 8);
        memcpy(p + 16, &n, 8);
    }
};
static void item(Item& it) {
    uint8_t before[0x200];
    memcpy(before, it.bytes, sizeof before);
    CHECK(((fn7)g_hooks.at(g_item_fn))((u64)it.bytes, 2, 3, 4, 5, 6, 7) == 0x1234);
    CHECK(g_got[0] == (u64)it.bytes);
    for (u64 i = 1; i < 7; i++) CHECK(g_got[i] == i + 1);   // (the seventh came on the stack)
    CHECK(memcmp(it.bytes, before, sizeof before) == 0);
}

int main() {
    const std::map<std::string, int64_t> fields = {{"channel_item_name", (int64_t)kName}, {"channel_item_id", (int64_t)kId}};
    // What isn't found turns off only its own rows, and JS is told which rows there are.
    g_absent = "rust_dealloc";
    CHECK(!channel_list_install() && g_hooks.empty());
    g_absent = "";
    g_fields = {{"channel_item_name", (int64_t)kName}};
    CHECK(channel_list_install() && g_rows == 1 && g_hooks.count(g_label_fn) && !g_hooks.count(g_item_fn));
    g_hooks.clear();
    g_fields = fields;
    g_absent = "channel_list_label";
    CHECK(channel_list_install() && g_rows == 2 && !g_hooks.count(g_label_fn));
    g_hooks.clear();
    g_absent = "channel_list_item";
    CHECK(channel_list_install() && g_rows == 1);
    g_hooks.clear();
    g_absent = "";
    g_create_fails = true;
    CHECK(!channel_list_install() && g_rows == 0 && g_hooks.empty());
    g_create_fails = false;
    CHECK(channel_list_install() && g_rows == 3 && g_hooks.size() == 2);

    // A channel's label. No plugin wants another name: Phoenix's own Arc goes on.
    Arc* a = arc_of("general", 2);
    label("ch-name", 24, kChannel, "general", a);
    CHECK(g_asked == 1 && g_seen_channel == kChannel && g_seen_name == "general");
    CHECK(g_got[2] == (u64)a && g_got[3] == 7 && g_label == "general" && a->strong == 1);
    arc_drop(a, 7);
    // Another name: an Arc of its own with one reference, and the call's reference to Phoenix's is gone.
    for (const std::string& ours : {std::string("general *"), std::string(100, 'x')}) {
        g_answer = ours;
        const std::string name = "news" + std::to_string(ours.size());   // (another name: answers are kept for a moment)
        a = arc_of(name, 2);
        label("ch-name", 24, kChannel, name, a);
        CHECK(g_got[2] != (u64)a && g_got[3] == ours.size() && g_label == ours && a->strong == 1);
        arc_drop(a, name.size());
        a = arc_of(name, 1);   // the last reference: freed, with the size it was made with
        label("ch-name", 24, kChannel, name, a);
        CHECK(g_label == ours && g_alive.empty());
    }
    // A category, another kind of key, no channel: nobody is asked.
    g_asked = 0;
    a = arc_of("Voice", 5);
    label("cat-name", 24, kChannel, "Voice", a);
    label("ch-nama", 24, kChannel, "Voice", a);
    label("ch-name", 25, kChannel, "Voice", a);
    label("ch-name", 24, 0, "Voice", a);
    CHECK(g_asked == 0 && g_label == "Voice" && a->strong == 1);
    arc_drop(a, 5);
    // JS is busy: Phoenix's name.
    g_js_free = false;
    a = arc_of("busy", 1);
    label("ch-name", 24, kChannel, "busy", a);
    CHECK(g_asked == 1 && g_label == "busy" && g_alive.empty());
    g_js_free = true;

    // An answer is kept for a moment, but not when plugins may have another one now.
    g_asked = 0;
    for (const char* ours : {"first", "second", "third"}) {
        g_answer = ours;
        if (g_answer == "third") g_gen++;
        a = arc_of("kept", 1);
        label("ch-name", 24, kChannel, "kept", a);
        CHECK(g_label == (g_answer == "third" ? "third" : "first"));
    }
    CHECK(g_asked == 2);
    // Without an answer it is as it was. It has to be built again when that one is old or there is none; an answer that
    // is only no longer fresh is no reason, as Phoenix builds this row again all the time.
    g_js_free = false;
    const auto busy = [&](const char* name) { a = arc_of(name, 1); label("ch-name", 24, kChannel, name, a); return g_label; };
    usleep(300 * 1000);
    CHECK(busy("kept") == "third" && g_asked == 3 && !g_kept);
    g_gen++;
    CHECK(busy("kept") == "third" && g_asked == 4 && g_kept);
    g_kept = false;
    CHECK(busy("never asked") == "never asked" && g_asked == 5 && g_kept);
    g_js_free = true;

    // A sidebar item, with each form of its name, short and long names in its place.
    const std::string longer = "a channel name with more than 23 bytes";
    for (const std::string& ours : {std::string("ours"), std::string("ours, with more than 23 bytes in it")}) {
        g_answer = ours;
        for (uint8_t tag : {(uint8_t)0, (uint8_t)24, (uint8_t)25}) {
            const std::string name = (tag ? longer : "rules") + std::to_string(tag) + std::to_string(ours.size());
            Item it(name, tag, kChannel + 1);
            item(it);
            CHECK(g_seen_channel == kChannel + 1 && g_seen_name == name && g_item_name == ours && g_kept);
            CHECK((ours.size() > 23) == (g_clone != nullptr));
            if (g_clone) { CHECK(g_clone->strong == 1); arc_drop(g_clone, ours.size()); }   // only the row's is left
            if (it.arc) { CHECK(it.arc->strong == 1); arc_drop(it.arc, name.size()); }
            CHECK(g_alive.empty());
        }
    }
    // No other name, an id that is none, a name in no known form: the item as it is.
    g_answer.clear();
    Item plain("plain", 0, kChannel);
    item(plain);
    CHECK(g_item_name == "plain");
    g_asked = 0;
    g_answer = "ours";
    Item no_id("no id", 0, 7);
    item(no_id);
    CHECK(g_asked == 0 && g_item_name == "no id");

    // No plugin that is on names channels: nobody is asked.
    g_used = false;
    a = arc_of("unused", 1);
    label("ch-name", 24, kChannel, "unused", a);
    Item unused("unused", 0, kChannel);
    item(unused);
    CHECK(g_asked == 0 && g_label == "unused" && g_item_name == "unused");
    g_used = true;

    // A name that isn't an Arc's (no reference count): off for good, and JS hears that no row takes names.
    alignas(8) static uint8_t odd[0x20] = {};
    g_got[2] = 0;
    alignas(8) uint8_t id[0x28] = {5};
    const char* key = "ch-name";
    const u64 seven = 7, channel = kChannel;
    memcpy(id + 8, &channel, 8);
    id[0x10] = 24;
    memcpy(id + 0x18, &key, 8);
    memcpy(id + 0x20, &seven, 8);
    ((Arc*)odd)->strong = 1ull << 41;
    ((fn4)g_hooks.at(g_label_fn))(1, (u64)id, (u64)odd, 4);
    CHECK(g_rows == 0 && g_got[2] == (u64)odd && g_asked == 0);
    a = arc_of("late", 1);
    label("ch-name", 24, kChannel, "late", a);
    CHECK(g_asked == 0 && g_label == "late" && g_alive.empty());

    printf("channellist_native_test: %d checks, %d failed\n", g_checks, g_fail);
    return g_fail ? 1 : 0;
}
