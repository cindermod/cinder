// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

#pragma once
#include <cstdint>
#include <vector>
// Pictures without their colours, for one chat message: MessageLogger's look for a deleted picture, emoji or sticker
// (Vencord: filter: grayscale(1), with the colours back under the mouse). Linux only so far
// (platform/linux/grey_images.cpp). UI thread only.
enum class GreyImages : uint8_t {
    none,
    all,       // the message's emoji, stickers, attachments and embeds; not its avatars and badges
    removed,   // only the attachments marked as removed
};

// A picture or video attachment as the message has it. Phoenix draws them in the message's order.
struct GreyAttachment {
    float w = 0, h = 0;   // its own size
    bool removed = false;
};

// Finds what it needs on this build. False: pictures keep their colours.
bool grey_images_install();
bool grey_images_ready();

// Draws the pictures under `any` that way in this frame. any: an AnyElement of a div Cinder made (native_page_wrap).
// row: the message, for grey_images_mouse. attachments: for GreyImages::removed. False: `any` is as it was.
bool grey_images_wrap(void* any, uint64_t row, GreyImages which, std::vector<GreyAttachment> attachments);

// The mouse moved to x, y in the window; over: it is on the row. True when another picture of the row is under it now,
// so the row must be drawn again.
bool grey_images_mouse(uint64_t row, float x, float y, bool over);

// The App while a message with GreyImages::all is being drawn, null at any other time. For what else changes on such a
// message (plugins/messageLogger/render.cpp).
void* grey_images_painting_all();
