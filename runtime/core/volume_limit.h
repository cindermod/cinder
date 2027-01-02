#pragma once
// Discord syncs a person's or a stream's volume in the settings proto 1 (field 16, audio_context_settings) and keeps it at
// 200 itself when it is set with a slider, but not when it came from its own settings (READY, its cache): one that
// VolumeBooster put back would go out as it is. This is the last step before a settings request leaves (core/http.cpp).
// It needs no JavaScript: a call can be cut off by its time budget, and the plugin can be off. Always there, as Discord's
// cache may still have such a volume at a start where nothing was put back. A volume up to 200 is never touched.
// The same rules as plugins/volumeBooster/sync.ts: each float is changed in place, every other byte stays. What can't be
// read strictly goes out as it came (Answer::unread).
#include <cmath>
#include <cstdint>
#include <cstring>
#include <string>
#include <string_view>
#include <vector>
#include "json.hpp"

namespace volume_limit {

constexpr float kMax = 200;

inline bool is_settings(std::string_view method, std::string_view path) {
    constexpr std::string_view end = "/settings-proto/1";
    path = path.substr(0, path.find_first_of("?#"));
    return method == "PATCH" && path.size() >= end.size() && path.substr(path.size() - end.size()) == end;
}

// Only canonical, padded base64, as Discord sends it.
inline bool decode(std::string_view s, std::string* out) {
    static constexpr std::string_view abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    if (s.size() % 4) return false;
    size_t pad = 0;
    while (pad < 2 && pad < s.size() && s[s.size() - 1 - pad] == '=') pad++;
    uint32_t acc = 0;
    int bits = 0;
    for (char c : s.substr(0, s.size() - pad)) {
        const size_t v = abc.find(c);
        if (v == std::string_view::npos) return false;
        acc = (acc << 6 | (uint32_t)v) & 0xffffff;
        if ((bits += 6) >= 8) out->push_back((char)(acc >> (bits -= 8)));
    }
    return !(acc & ((1u << bits) - 1));
}

inline std::string encode(const std::string& b) {
    static constexpr char abc[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    std::string s;
    for (size_t i = 0; i < b.size(); i += 3) {
        auto at = [&](size_t k) { return k < b.size() ? (uint32_t)(uint8_t)b[k] : 0u; };
        const uint32_t x = at(i) << 16 | at(i + 1) << 8 | at(i + 2);
        s += abc[x >> 18];
        s += abc[x >> 12 & 63];
        s += i + 1 < b.size() ? abc[x >> 6 & 63] : '=';
        s += i + 2 < b.size() ? abc[x & 63] : '=';
    }
    return s;
}

struct Field { uint64_t number; int type; size_t at, end; };   // at, end: its value

inline bool fields(const std::string& b, size_t at, size_t end, std::vector<Field>* out) {
    auto varint = [&](uint64_t* v) {
        *v = 0;
        for (int n = 0; n < 10; n++) {
            if (at >= end) return false;
            const uint8_t x = (uint8_t)b[at++];
            if (n == 9 && x > 1) return false;
            *v |= (uint64_t)(x & 0x7f) << (7 * n);
            if (!(x & 0x80)) return true;
        }
        return false;
    };
    while (at < end) {
        uint64_t key, n;
        if (!varint(&key)) return false;
        Field f{key >> 3, (int)(key & 7), at, 0};
        if (f.number < 1 || f.number > (1u << 29) - 1) return false;
        if (f.type == 0) { if (!varint(&n)) return false; n = 0; }
        else if (f.type == 1) n = 8;
        else if (f.type == 5) n = 4;
        else if (f.type == 2) { if (!varint(&n)) return false; f.at = at; }
        else return false;
        if (n > end - at) return false;
        f.end = at += (size_t)n;
        out->push_back(f);
    }
    return true;
}

// Every volume over 200 in it set to 200; how many, or -1 when it can't be read (nothing of it may be used then).
inline int limit(std::string* b) {
    int changed = 0;
    std::vector<Field> top;
    if (!fields(*b, 0, b->size(), &top)) return -1;
    for (const Field& audio : top) {
        if (audio.number != 16) continue;
        std::vector<Field> entries;
        if (audio.type != 2 || !fields(*b, audio.at, audio.end, &entries)) return -1;
        for (const Field& entry : entries) {
            if (entry.number != 1 && entry.number != 2) continue;   // voices, streams
            std::vector<Field> kv;
            if (entry.type != 2 || !fields(*b, entry.at, entry.end, &kv)) return -1;
            for (const Field& value : kv) {
                if (value.number != 2) continue;
                std::vector<Field> setting;
                if (value.type != 2 || !fields(*b, value.at, value.end, &setting)) return -1;
                for (const Field& volume : setting) {
                    if (volume.number != 2) continue;
                    float v;
                    if (volume.type != 5) return -1;
                    memcpy(&v, b->data() + volume.at, 4);
                    if (!std::isfinite(v)) return -1;
                    if (v <= kMax) continue;
                    memcpy(b->data() + volume.at, &kMax, 4);
                    changed++;
                }
            }
        }
    }
    return changed;
}

struct Answer { std::string body; int changed = 0; bool unread = false; };   // body: only when something changed

inline Answer outgoing(const std::string& body) {
    nlohmann::ordered_json j = nlohmann::ordered_json::parse(body, nullptr, false);
    if (!j.is_object()) return {{}, 0, true};
    auto it = j.find("settings");
    if (it == j.end()) return {};
    std::string proto;
    if (!it->is_string() || !decode(it->get_ref<const std::string&>(), &proto)) return {{}, 0, true};
    const int n = limit(&proto);
    if (n <= 0) return {{}, 0, n < 0};
    *it = encode(proto);
    return {j.dump(-1, ' ', false, nlohmann::ordered_json::error_handler_t::replace), n, false};
}

// The last step for a request: asCame is Discord's own body, plugins what JavaScript made of it ("" when it changed
// nothing, and when its call was cut off or nobody asked it).
inline Answer last(std::string_view method, std::string_view path, const std::string& asCame, const std::string& plugins) {
    return is_settings(method, path) ? outgoing(plugins.empty() ? asCame : plugins) : Answer{};
}

}  // namespace volume_limit
