#pragma once
// The colours plugins give a name that Discord paints as text, for the paint thread (role_colors.cpp, platform/mac/colors_mac.cpp).
// An answer counts for 3 s, and up to 10 s while there is no new one (the JS runtime is busy, or the plugin has no list yet): a
// name must not lose its colour for one frame. Only in the server it was given in: the same name can be somebody else's in the
// next one. Nothing of Phoenix and no JS in here: test/name_colors_test.cpp runs it.
#include <cstdint>
#include <mutex>
#include <string>
#include <unordered_map>

class NameColors {
public:
    // kind: what the name is ("mention"). guild(): the server that is open now, 0 for none. ask(&rgb): false for no answer yet.
    template <class Guild, class Ask>
    int32_t get(const std::string& kind, const std::string& name, uint64_t now, Guild guild, Ask ask) {
        const uint64_t in = guild();
        const std::string key = std::to_string(in) + '\n' + kind + '\n' + name;
        int32_t before = -1;
        {
            std::lock_guard<std::mutex> lk(mu_);
            if (auto it = cache_.find(key); it != cache_.end()) {
                const uint64_t age = now - it->second.at;
                if (age < 3000) return it->second.rgb;
                if (age < 10000) before = it->second.rgb;
            }
        }
        int32_t rgb = -1;
        const bool answered = ask(&rgb);
        if (guild() != in) return answered ? rgb : -1;   // another server was opened meanwhile
        if (!answered) return before;
        std::lock_guard<std::mutex> lk(mu_);
        if (cache_.size() > 2000) cache_.clear();
        cache_[key] = {rgb, now};
        return rgb;
    }

private:
    struct Entry { int32_t rgb; uint64_t at; };
    std::mutex mu_;
    std::unordered_map<std::string, Entry> cache_;
};
