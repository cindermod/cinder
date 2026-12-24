// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// ui/grey_rules.h: which pictures of a message are drawn grey. Sizes and places as measured on Linux 2.0.101989.
// Run from runtime/: sh test/grey_rules_test.sh
#include "ui/grey_rules.h"

#include <cstdio>

static int g_checks = 0, g_failed = 0;
static void check(bool ok, const char* what) {
    g_checks++;
    if (!ok) { g_failed++; printf("FAIL %s\n", what); }
}

constexpr float kRound = 9999;   // the corner radius Phoenix gives avatars

int main() {
    {
        GreyRow row(GreyImages::all, {});
        check(!row.wants({456, 26, 16, 16}, kRound), "the avatar in a reply's line");
        check(!row.wants({506, 28, 12, 12}, 0), "the server tag there");
        check(row.wants({560, 26, 16, 16}, 0), "an emoji in the text it replies to is grey");
        check(!row.wants({396, 50, 40, 40}, kRound), "the author's avatar");
        check(!row.wants({392, 46, 48, 48}, 0), "the decoration round it");
        check(!row.wants({499, 53, 14, 14}, 0), "the author's server tag");
        check(!row.wants({520, 50, 20, 20}, 0), "the author's role icon");
        check(row.wants({541, 72, 22, 22}, 0), "an emoji in the first line is grey");
        check(row.wants({456, 72, 48, 48}, 0), "a large emoji");
        check(row.wants({456, 90, 161, 350}, 8), "an attachment");
        check(row.wants({456, 450, 160, 160}, 0), "a sticker");
        check(row.wants({464, 620, 16, 16}, 0), "a reaction's emoji");
        check(!row.wants({464, 620, 0, 16}, 0), "nothing");
    }
    {   // a later message of a group has no avatar
        GreyRow row(GreyImages::all, {});
        check(row.wants({456, 52, 22, 22}, 0), "an emoji in a message without an avatar");
    }
    {
        GreyRow row(GreyImages::none, {});
        check(!row.wants({456, 90, 161, 350}, 8), "a message that is there keeps its colours");
    }

    const GreyAttachment wide{1920, 1080, false}, tall{1080, 2340, true}, square{500, 500, false};
    {
        GreyRow row(GreyImages::removed, {wide, tall, square});
        check(!row.wants({396, 50, 40, 40}, kRound) && !row.wants({541, 72, 22, 22}, 0), "removed: avatars and emoji stay");
        check(!row.wants({456, 100, 550, 309}, 8), "removed: not the first picture");
        check(row.wants({456, 420, 161, 350}, 8), "removed: the second is grey, though made smaller");
        check(row.wants({456, 420, 161, 350}, 8), "... also where it is drawn twice");
        check(!row.wants({456, 780, 350, 350}, 8), "removed: not the third");
        check(!row.wants({456, 1140, 161, 350}, 8), "removed: an embed's picture is no attachment");
    }
    {
        GreyRow row(GreyImages::removed, {wide, tall, square});
        check(row.wants({456, 420, 161, 350}, 8), "removed: found when the first one is not loaded yet");
    }
    {
        GreyAttachment a{800, 600, false}, b{800, 600, true};
        GreyRow row(GreyImages::removed, {a, b});
        check(!row.wants({456, 100, 400, 300}, 8) && row.wants({860, 100, 400, 300}, 8), "removed: two of one shape go by their order");
    }
    {
        GreyRow row(GreyImages::removed, {{500, 500, true}});
        check(!row.wants({456, 72, 48, 48}, 0), "removed: a large emoji is no square attachment");
        check(row.wants({456, 130, 350, 350}, 8), "... which still turns grey");
    }
    {
        GreyRow row(GreyImages::removed, {{32, 32, true}});
        check(row.wants({456, 72, 32, 32}, 4), "removed: a tiny attachment, drawn at its own size");
    }

    printf("grey rules: %d checks, %d failed\n", g_checks, g_failed);
    return g_failed != 0;
}
