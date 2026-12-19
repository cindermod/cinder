#pragma once
// NoServerEmojis' row logic (plugins/noServerEmojis/native.cpp), free of Phoenix and Windows so
// test/noserveremojis_filter_test.cpp runs it on rows made up there.
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace nse {

enum class Shown { OnlyUnicode, CurrentServer, All };

// The custom emoji ids of every server, and which server the plugin falls back to.
struct Guilds {
    std::unordered_map<uint64_t, std::unordered_set<uint64_t>> emojis;   // guild id -> its emoji ids
    uint64_t selected = 0;                                                 // the selected server (0: none)
};

// The server whose emoji "currentServer" keeps: the guild the search names, when it is one of the
// user's servers, else the selected one (nullptr: none, as in a DM).
inline const std::unordered_set<uint64_t>* current(const Guilds& g, uint64_t search_guild) {
    auto it = g.emojis.find(search_guild);
    if (it == g.emojis.end()) it = g.emojis.find(g.selected);
    return it == g.emojis.end() ? nullptr : &it->second;
}

// Vencord's rule: a custom emoji (kind 1) is skipped unless the setting lets it through.
inline bool hidden(uint64_t kind, uint64_t id, Shown shown, const std::unordered_set<uint64_t>* guild) {
    if (kind != 1 || shown == Shown::All) return false;
    return shown == Shown::OnlyUnicode || !guild || !guild->count(id);
}

// `len` rows of `stride` bytes at `rows`: the kept ones move to the front in their order (a Rust
// move is a byte copy), the hidden ones after them. The rows past the first `limit` kept ones
// (limit 0: no limit) and the hidden ones are handed to drop(first, count) once, after which the
// caller's Vec holds the returned count. `tmp` is scratch of len * stride bytes.
template <class Drop>
size_t compact(uint8_t* rows, size_t len, size_t stride, const std::vector<char>& hide, size_t limit,
               uint8_t* tmp, Drop drop) {
    size_t n = 0, kept = 0;
    for (size_t i = 0; i < len; i++)
        if (!hide[i]) memcpy(tmp + n++ * stride, rows + i * stride, stride), kept++;
    for (size_t i = 0; i < len; i++)
        if (hide[i]) memcpy(tmp + n++ * stride, rows + i * stride, stride);
    memcpy(rows, tmp, len * stride);
    size_t keep = limit && kept > limit ? limit : kept;
    if (keep < len) drop(rows + keep * stride, len - keep);
    return keep;
}

}  // namespace nse
