// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

#pragma once
#include <algorithm>
#include <cmath>
#include <cstddef>
#include <vector>
#include "ui/grey_images.h"
// Which of the pictures Phoenix draws for one message lose their colours (platform/linux/grey_images.cpp). All of them
// go through the same calls and carry no name, so this goes by what is seen of them: size, corners, place and order.
// Measured on 2.0.101989. Tested by test/grey_rules_test.cpp.
struct GreyRect {
    float x = 0, y = 0, w = 0, h = 0;
    bool has(float px, float py) const { return px >= x && py >= y && px < x + w && py < y + h; }
    float cx() const { return x + w / 2; }
    float cy() const { return y + h / 2; }
};

class GreyRow {
public:
    GreyRow(GreyImages which, std::vector<GreyAttachment> files) : which_(which), files_(std::move(files)) {}

    // Whether the next picture, drawn at r with corners of that radius, is one to draw grey.
    bool wants(const GreyRect& r, float radius) {
        if (which_ == GreyImages::none || !(r.w > 0) || !(r.h > 0)) return false;
        if (radius * 2 >= std::min(r.w, r.h)) {   // round: an avatar, 40 px beside the message and 16 in a reply's line
            if (r.w >= 32) avatar_ = r;
            return false;
        }
        return which_ == GreyImages::all ? !decorates(r) : removed(r);
    }

private:
    // What belongs to the author and not to the message, as Vencord has it.
    bool decorates(const GreyRect& r) const {
        if (std::max(r.w, r.h) < 16) return true;   // a server tag's badge: 12 or 14 px. Emoji are 16 and more
        if (!(avatar_.w > 0)) return false;
        if (std::fabs(r.cx() - avatar_.cx()) < 2 && std::fabs(r.cy() - avatar_.cy()) < 2) return true;   // round the avatar
        return r.h <= 32 && r.cy() >= avatar_.y && r.cy() < avatar_.cy();   // beside the name: a role's icon
    }

    // Attachments come first and in the message's order, and keep their shape when they are made smaller or cropped (r is
    // the whole picture, not the part shown). So the next one with that shape is it; one that is not loaded is skipped.
    bool removed(const GreyRect& r) {
        if (std::fabs(r.x - last_.x) < 1 && std::fabs(r.y - last_.y) < 1 && last_.w > 0) return last_removed_;   // drawn twice
        for (size_t i = next_; i < files_.size(); i++) {
            const GreyAttachment& f = files_[i];
            if (!(f.w > 0) || !(f.h > 0) || r.w < std::min(f.w, 64.f) - 1) continue;   // smaller: an emoji
            // Drawn sizes are whole pixels: allow one on each side.
            if (std::fabs(r.w * f.h - r.h * f.w) > f.w + f.h) continue;
            next_ = i + 1;
            last_ = r;
            last_removed_ = f.removed;
            return f.removed;
        }
        return false;
    }

    GreyImages which_;
    std::vector<GreyAttachment> files_;
    GreyRect avatar_, last_;
    bool last_removed_ = false;
    size_t next_ = 0;
};
