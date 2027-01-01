#pragma once
// A picture behind a page, as the page's hook paints it (ui/theme_pages.cpp). Where it comes from, a still picture or the
// frames of a GIF, stays behind PageSource. Knows nothing of pages or themes.
#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <vector>

struct PageFrame {
    void* image = nullptr;     // from inline_image_make (core/inline_icons.h). Only for the paint that asked
    uint32_t frame = 0;
    int w = 0, h = 0;
};
class PageSource {
public:
    virtual ~PageSource() = default;
    // The picture as it is now. UI thread, each time the page is painted: never waits and never unpacks anything. False: there
    // is none yet, or it is broken, and the page shows its colour. window: gpui's Window that is painting.
    virtual bool now(void* window, PageFrame& out) = 0;
};

// RGBA as BGRA, and at most 1920 x 1080 with its shape kept: each pixel is the mean of those that it stands for.
std::vector<uint8_t> page_picture_fitted(const std::string& rgba, int w, int h, int& out_w, int& out_h);

// A still picture from a PNG or JPEG file (of a GIF the first frame), unpacked on a thread of its own and made smaller if it is
// larger than the screens that most have. One after the other, so that several don't need their memory at the same time. w and h: its
// size as the file says it. done: from that thread, "" or why it can't be used. One that was unpacked before is there
// at once, without a call of done. Its memory goes back when the last PageSource of it does. Any thread.
std::shared_ptr<PageSource> page_source_still(const std::shared_ptr<const std::string>& file, int w, int h, std::function<void(const std::string& why)> done);

// Whether all of a picture can be unpacked and has the size that the file says: "" or why not. It takes as long as unpacking it. Any thread.
std::string page_picture_whole(const std::string& file, int w, int h);
