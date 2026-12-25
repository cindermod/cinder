#pragma once
// The texts of plugins' elements on a build where Phoenix's own constructor for them wasn't found (ui/native_page.cpp,
// tree_text). Phoenix gets them as &'static str: it may keep one for as long as it likes, so none is ever freed. That is
// why there is a limit: a plugin whose text is another one every second would use up the memory. What is known goes on
// being shown when the limit is reached, only texts that are new then stay out.
// UI thread only.
#include <cstddef>
#include <string>
#include <unordered_set>

class TextPool {
public:
    explicit TextPool(size_t most) : most_(most) {}

    // The text, to keep. nullptr: a new one that there is no room for.
    const char* get(const std::string& s) {
        if (auto it = texts_.find(s); it != texts_.end()) return it->c_str();   // (its nodes never move)
        const size_t cost = s.size() + kEach;
        if (cost > most_ - used_) return nullptr;
        used_ += cost;
        return texts_.insert(s).first->c_str();
    }

private:
    static constexpr size_t kEach = 64;   // about what an entry takes besides its text
    const size_t most_;
    size_t used_ = 0;
    std::unordered_set<std::string> texts_;
};
