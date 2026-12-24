// Texts handed to Phoenix as &'static str: it may hold one for as long as it likes, so what is in here is never freed or
// moved. Pure logic, so test/text_pool_test.cpp can run it.
#pragma once
#include <cstddef>
#include <mutex>
#include <string>
#include <unordered_set>

class TextPool {
public:
    // Cinder's own texts: always kept.
    const std::string& keep(const std::string& s) {
        std::lock_guard<std::mutex> lk(mu_);
        return *texts_.insert(s).first;   // (the nodes of an unordered_set stay where they are)
    }
    // A text that somebody else makes up, of which there may be any number: only kSome new ones are kept. Null: s isn't
    // in here and is one too many.
    static constexpr size_t kSome = 20000;
    const std::string* keep_some(const std::string& s) {
        std::lock_guard<std::mutex> lk(mu_);
        auto it = texts_.find(s);
        if (it != texts_.end()) return &*it;
        if (some_ >= kSome) return nullptr;
        some_++;
        return &*texts_.insert(s).first;
    }

private:
    std::mutex mu_;
    std::unordered_set<std::string> texts_;
    size_t some_ = 0;
};
