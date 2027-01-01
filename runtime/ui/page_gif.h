#pragma once
// A GIF behind a page, moving (a PageSource, ui/page_picture.h). A thread of its own unpacks one frame at a time, while the page is
// painted and the picture may move: after a frame nobody painted it sleeps until the page is painted again. What it needs of
// Cinder comes in as functions, so test/page_gif_test.cpp runs it without Discord.
#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include "ui/page_picture.h"

// Whether "Play GIFs in themes" is on (Cinder's settings). Off until somebody turns it on.
inline constexpr const char* kPlayGifs = "playGifs";
inline constexpr bool kPlayGifsDefault = false;

struct GifHost {
    std::function<void*(const uint8_t* bgra, int w, int h)> make;     // the GIF's thread, as free and the three below
    std::function<void(void* image)> free;                            // (also where the last owner lets go of it)
    std::function<bool()> may_move;                                   // false: it stands still
    std::function<bool(uint64_t view)> redraw;                        // has the view painted once more. False: it can't be now
    std::function<void(std::function<void()>)> start;                 // runs it on a new thread
    std::function<uint64_t(const void* window)> view;                 // UI thread: the view that is painted now, 0: not known
    bool moves = true;                                                // false: this Discord can't show it moving, so the first frame
};

// done: as for page_source_still, once. A file that can't be played (too large, broken) is null, and why has the reason for the
// theme's notes. Pages with the same file share one. Any thread.
std::shared_ptr<PageSource> page_source_gif(const std::shared_ptr<const std::string>& file, GifHost host,
                                            std::function<void(const std::string& why)> done, std::string& why);
// The one with Cinder's own functions (ui/page_gif_host.cpp).
std::shared_ptr<PageSource> page_source_gif(const std::shared_ptr<const std::string>& file,
                                            std::function<void(const std::string& why)> done, std::string& why);
