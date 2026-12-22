// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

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

// The servers with custom emoji: their emoji ids and channels, and the selected server.
struct Guild {
    std::unordered_set<uint64_t> emojis;
    std::vector<uint64_t> channels;   // its channels (threads too), for `channel_guild`
};
struct Guilds {
    std::unordered_map<uint64_t, Guild> guilds;              // guild id -> its emoji and channels
    std::unordered_map<uint64_t, uint64_t> channel_guild;    // channel id -> guild id
    uint64_t selected = 0;                                   // the selected server (0: none)

    // Puts in (or replaces) one server; `g == nullptr` removes it.
    void set(uint64_t id, const Guild* g) {
        auto it = guilds.find(id);
        if (it != guilds.end()) {
            for (uint64_t c : it->second.channels) {
                auto cg = channel_guild.find(c);
                if (cg != channel_guild.end() && cg->second == id) channel_guild.erase(cg);
            }
            guilds.erase(it);
        }
        if (!g) return;
        for (uint64_t c : g->channels) channel_guild[c] = id;
        guilds.emplace(id, *g);
    }
};

// The emoji "currentServer" keeps: those of the server of the channel the search runs in (the
// search's 3rd argument), as Vencord's; a channel this does not know (a DM, a server without
// custom emoji, one not sent yet) falls back to the selected server (nullptr: none, as in a DM).
inline const std::unordered_set<uint64_t>* current(const Guilds& g, uint64_t channel) {
    auto cg = g.channel_guild.find(channel);
    auto it = g.guilds.find(cg != g.channel_guild.end() ? cg->second : g.selected);
    return it == g.guilds.end() ? nullptr : &it->second.emojis;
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
