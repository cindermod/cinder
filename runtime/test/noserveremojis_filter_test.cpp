// NoServerEmojis' row logic (plugins/noServerEmojis/filter.h), as native.cpp runs it on the
// autocomplete's rows after the search: made-up 0x130-byte rows {kind, id, ...}, a drop that
// records what Phoenix would free. Run from runtime/:
//   test\noserveremojis_filter_test.cmd  or  sh test/noserveremojis_filter_test.sh
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>
#include "plugins/noServerEmojis/filter.h"

static int fails = 0, total = 0;
template <class T>
static void check(const char* name, const T& got, const T& want) {
    total++;
    if (!(got == want)) { fails++; printf("FAIL %s\n", name); }
    else printf("PASS %s\n", name);
}

constexpr size_t kStride = 0x130;
struct Row { uint64_t kind, id; };

// Runs the filter as native.cpp does: returns the ids left (in order) and the ids dropped.
struct Result { std::vector<uint64_t> left, dropped; size_t drops = 0; };
static Result run(const std::vector<Row>& in, nse::Shown shown, const nse::Guilds& g, uint64_t channel, size_t limit) {
    std::vector<uint8_t> rows(in.size() * kStride, 0xAB), tmp(in.size() * kStride);
    for (size_t i = 0; i < in.size(); i++) {
        memcpy(&rows[i * kStride], &in[i].kind, 8);
        memcpy(&rows[i * kStride + 8], &in[i].id, 8);
        rows[i * kStride + kStride - 1] = (uint8_t)i;   // the row's last byte moves with it
    }
    std::vector<char> hide(in.size());
    const auto* guild = nse::current(g, channel);
    for (size_t i = 0; i < in.size(); i++) hide[i] = nse::hidden(in[i].kind, in[i].id, shown, guild);
    Result r;
    size_t len = in.size();
    size_t n = nse::compact(rows.data(), len, kStride, hide, limit, tmp.data(), [&](uint8_t* first, size_t count) {
        r.drops++;
        for (size_t k = 0; k < count; k++) { uint64_t id; memcpy(&id, first + k * kStride + 8, 8); r.dropped.push_back(id); }
        len -= count;
    });
    for (size_t i = 0; i < n; i++) {
        uint64_t id; memcpy(&id, &rows[i * kStride + 8], 8);
        r.left.push_back(id);
        uint8_t last = rows[i * kStride + kStride - 1];
        uint64_t want; memcpy(&want, &rows[i * kStride + 8], 8);
        if (in[last].id != want) { fails++; printf("FAIL row %zu moved apart from its bytes\n", i); }
    }
    check("the Vec's len is what the filter returns", len, n);
    return r;
}

using V = std::vector<uint64_t>;

int main() {
    // unicode rows have id 0 in Phoenix; give them distinct ids here to follow them
    std::vector<Row> rows = {{0, 1}, {1, 501}, {0, 2}, {1, 601}, {0, 3}, {1, 502}, {0, 4}};
    // Servers 100 (channels 110, 111) and 200 (channel 210); 200 is selected.
    nse::Guilds g;
    nse::Guild g100{{501, 502}, {110, 111}}, g200{{601}, {210}};
    g.set(100, &g100);
    g.set(200, &g200);
    g.selected = 200;

    Result a = run(rows, nse::Shown::OnlyUnicode, g, 110, 0);
    check("onlyUnicode: the unicode rows stay, in order", a.left, V{1, 2, 3, 4});
    check("onlyUnicode: the custom ones are dropped by Phoenix's drop, once", a.dropped, V{501, 601, 502});
    check("onlyUnicode: one drop call", a.drops, size_t(1));

    Result b = run(rows, nse::Shown::CurrentServer, g, 111, 0);
    check("currentServer: the emoji of the search's channel's server stay (not the selected one)", b.left, V{1, 501, 2, 3, 502, 4});
    check("currentServer: other servers' are dropped", b.dropped, V{601});

    Result c = run(rows, nse::Shown::CurrentServer, g, 999, 0);
    check("currentServer, a channel not known: the selected server's", c.left, V{1, 2, 601, 3, 4});

    // A server sent again with other channels: the old ones no longer map to it.
    nse::Guilds moved = g;
    nse::Guild g100b{{501, 502}, {112}};
    moved.set(100, &g100b);
    check("re-sent server: its old channel falls back to the selected server",
          run(rows, nse::Shown::CurrentServer, moved, 111, 0).left, V{1, 2, 601, 3, 4});
    check("re-sent server: its new channel maps to it", run(rows, nse::Shown::CurrentServer, moved, 112, 0).left, V{1, 501, 2, 3, 502, 4});
    moved.set(100, nullptr);
    check("removed server: its channels map to nothing", moved.channel_guild.count(112), size_t(0));

    nse::Guilds dm = g;
    dm.selected = 0;
    Result d = run(rows, nse::Shown::CurrentServer, dm, 900, 0);
    check("currentServer in a DM: every server emoji hidden", d.left, V{1, 2, 3, 4});

    Result e = run(rows, nse::Shown::All, g, 110, 0);
    check("all: nothing changes", e.left, V{1, 501, 2, 601, 3, 502, 4});
    check("all: nothing dropped", e.drops, size_t(0));

    // The search ran without its limit: after filtering, the first `limit` kept rows are left,
    // so the menu still fills up when custom emoji come first.
    Result f = run(rows, nse::Shown::OnlyUnicode, g, 110, 3);
    check("limit 3 after filtering: three unicode rows", f.left, V{1, 2, 3});
    check("limit 3: the 4th kept row and the hidden ones dropped together", f.dropped, V{4, 501, 601, 502});
    check("limit 3: one drop call", f.drops, size_t(1));

    Result i = run(rows, nse::Shown::CurrentServer, g, 110, 10);
    check("a limit above the rows left: nothing cut", i.left, V{1, 501, 2, 3, 502, 4});

    std::vector<Row> customs_first = {{1, 601}, {1, 601}, {1, 601}, {0, 7}, {0, 8}};
    Result j = run(customs_first, nse::Shown::OnlyUnicode, g, 110, 2);
    check("custom matches ranked first do not empty the menu", j.left, V{7, 8});

    printf("\n%d/%d passed\n", total - fails, total);
    return fails ? 1 : 0;
}
