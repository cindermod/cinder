// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

#pragma once
// Which messages Discord drew last, for js/@api/MessageAccessories.js: after scrolling up those on screen are older than the
// newest ones of the channel. Discord builds the rows that are on screen and a few around them, each in every frame, so
// seen() runs for some twenty rows per frame on the UI thread. last() is for the JS thread.
#include <algorithm>
#include <cstdint>
#include <mutex>
#include <utility>
#include <vector>

class DrawnMessages {
public:
    static constexpr size_t kKept = 128;   // more than are on screen, with two chats side by side

    // A message's row is being drawn. True if JS has to hear of it: the last kKept rows drawn weren't this one (so it came
    // on screen, now or again), and JS wasn't told since it asked last.
    bool seen(uint64_t id) {
        std::lock_guard<std::mutex> lk(mu_);
        const uint64_t now = ++clock_;
        for (Row& r : rows_) {
            if (r.id != id) continue;
            const bool still = now - r.at <= kKept;
            r.at = now;
            return !still && !std::exchange(told_, true);
        }
        if (rows_.size() < kKept) rows_.push_back({id, now});
        else *std::min_element(rows_.begin(), rows_.end(), older) = {id, now};
        return !std::exchange(told_, true);
    }

    // Their ids, the one drawn last first.
    std::vector<uint64_t> last() {
        std::vector<Row> rows;
        {
            std::lock_guard<std::mutex> lk(mu_);
            told_ = false;
            rows = rows_;
        }
        std::sort(rows.begin(), rows.end(), [](const Row& a, const Row& b) { return older(b, a); });
        std::vector<uint64_t> ids;
        for (const Row& r : rows) ids.push_back(r.id);
        return ids;
    }

private:
    struct Row { uint64_t id, at; };
    static bool older(const Row& a, const Row& b) { return a.at < b.at; }
    std::mutex mu_;
    std::vector<Row> rows_;
    uint64_t clock_ = 0;
    bool told_ = false;
};

inline DrawnMessages g_drawn_messages;
// core/js.cpp: a message is drawn that wasn't before. Only once JS has asked for them (MessageAccessories does).
void cinder_message_drawn(uint64_t id);
