// NoServerEmojis' native side (plugins/noServerEmojis/native.cpp) on Linux, without Phoenix.
// (noserveremojis_filter_test.cpp has the filter itself.)
//   sh test/noserveremojis_native_test.sh   (from runtime/; Linux)
#include "test/plugin_native.h"

using u64 = uint64_t;
struct Row { u64 kind, id, name_cap; const char* name; u64 name_len; u64 rest[33]; };
static_assert(sizeof(Row) == 0x130);
struct Rows { u64 cap; Row* ptr; u64 len; };
static Row g_rows[6];
static u64 g_limit = 99, g_a12 = 0;
static size_t g_dropped = 0;
#define ARGS12 u64 a1, u64 a2, u64 a3, u64 a4, u64 a5, u64 a6, u64 a7, u64 a8, u64 a9, u64 a10, u64 a11, u64 a12
// Phoenix's search: six matches, cut to its tenth argument (0: not at all).
static u64 search(ARGS12) { g_limit = a10, g_a12 = a12; *(Rows*)a1 = {6, g_rows, a10 && a10 < 6 ? a10 : 6}; return a1; }
static void drop(uint8_t* first, size_t n) { CHECK((Row*)first + n == g_rows + 6); g_dropped += n; }

int main() {
    g_plugin = "NoServerEmojis";
    start({{"emoji_search", (void*)&search}, {"emoji_rows_drop", (void*)&drop}});
    auto* h = hooked(&search);
    CHECK(h);
    if (!h) return finish();
    Rows out;
    auto ask = [&](u64 channel, u64 limit) {
        for (u64 i = 0; i < 6; i++) g_rows[i] = Row{}, g_rows[i].kind = i % 2, g_rows[i].id = 500 + i, g_rows[i].name = "blob", g_rows[i].name_len = 4;
        g_dropped = 0;
        CHECK(h((u64)&out, 2, channel, 4, 5, 6, 7, 8, 9, limit, 11, 12) == (u64)&out && g_a12 == 12);
    };
    ask(110, 2);   // the search isn't cut, so two emoji are left after the servers' are taken out
    CHECK(g_limit == 0 && out.len == 2 && g_dropped == 4 && g_rows[0].id == 500 && g_rows[1].id == 502);
    // Only the server the channel is in: the search's third argument.
    cinder_native_helper("NoServerEmojis", "setGuilds")->fn(nlohmann::json::parse(R"([{"guilds":{"100":{"emojis":["501"],"channels":["110"]}},"replace":true}])"));
    g_settings = {{"shownEmojis", "currentServer"}}, g_gen++;
    ask(110, 10);
    CHECK(out.len == 4 && g_dropped == 2 && g_rows[1].id == 501);
    ask(210, 10);
    CHECK(out.len == 3 && g_dropped == 3);
    g_settings = {{"shownEmojis", "all"}}, g_gen++;
    ask(110, 2);
    CHECK(g_limit == 2 && out.len == 2 && g_dropped == 0);
    g_enabled = false;
    ask(110, 2);
    CHECK(g_limit == 2 && out.len == 2);
    // Without Phoenix's own way to free a row: off.
    start({{"emoji_search", (void*)&search}});
    CHECK(g_hooks.empty() && logged("row drop not found"));
    return finish();
}
