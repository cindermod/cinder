// FavoriteEmojiFirst's native side (plugins/favoriteEmojiFirst/native.cpp) on Linux, without Phoenix.
//   sh test/favoriteemojifirst_native_test.sh   (from runtime/; Linux)
#include "test/plugin_native.h"

using u64 = uint64_t;
struct Row { u64 kind, id, name_cap; const char* name; u64 name_len, sur_cap; const char* sur; u64 sur_len; u64 rest[30]; };
static_assert(sizeof(Row) == 0x130);
struct Rows { u64 cap; Row* ptr; u64 len; };
static Row g_rows[4];
static u64 g_a12 = 0;
#define ARGS12 u64 a1, u64 a2, u64 a3, u64 a4, u64 a5, u64 a6, u64 a7, u64 a8, u64 a9, u64 a10, u64 a11, u64 a12
static u64 query(ARGS12) { g_a12 = a12; *(Rows*)a1 = {4, g_rows, 4}; return a1; }
static std::string g_favorites;
bool cinder_js_favorite_emojis(std::string& out) { out = g_favorites; return true; }

static Row server(u64 id) { Row r{}; r.kind = 1, r.id = id, r.name = "blob", r.name_len = 4, r.rest[29] = id; return r; }
static Row unicode(const char* name) { Row r{}; r.name = name, r.name_len = strlen(name), r.sur = "", r.rest[29] = strlen(name); return r; }

int main() {
    g_plugin = "FavoriteEmojiFirst";
    start({{"emoji_query", (void*)&query}});
    auto* h = hooked(&query);
    CHECK(h);
    if (!h) return finish();
    Rows out;
    auto ask = [&] {
        g_rows[0] = server(501), g_rows[1] = unicode("cat"), g_rows[2] = server(502), g_rows[3] = unicode("smile");
        CHECK(h((u64)&out, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12) == (u64)&out && g_a12 == 12 && out.len == 4);
    };
    g_favorites = "502\nsmile";
    ask();   // the favourites first, each group in its order, each row whole
    CHECK(g_rows[0].id == 502 && g_rows[0].rest[29] == 502 && g_rows[1].rest[29] == 5 && g_rows[2].id == 501 && g_rows[3].rest[29] == 3);
    g_enabled = false;
    ask();
    CHECK(g_rows[0].id == 501 && g_rows[2].id == 502);
    return finish();
}
