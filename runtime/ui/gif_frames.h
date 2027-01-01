#pragma once
// A GIF, one frame at a time: the file stays packed, and only the picture as it is now is in memory. Written for files from
// strangers (a theme's pictures): open() walks the whole file and holds it against the limits before anything is unpacked, and
// whatever is in a frame, next() writes only inside the picture and ends. Knows nothing of Discord; test/gif_frames_test.cpp.
#include <cstddef>
#include <cstdint>
#include <memory>
#include <string>
#include <vector>

struct GifLimits {
    size_t bytes = 4u << 20;         // of the file
    int w = 1280, h = 720;
    int frames = 600;
    size_t unpacked = 256u << 20;    // all frames together, as large as the picture each: what one round through it unpacks
};

class GifFrames {
public:
    static bool is_gif(const std::string& file) { return file.starts_with("GIF87a") || file.starts_with("GIF89a"); }

    // "" or why it can't be used, for the theme's notes. The frames before a cut in the file count, if there are any.
    // Throws std::bad_alloc, as next() does.
    std::string open(std::shared_ptr<const std::string> file, const GifLimits& limits = {});
    int w() const { return w_; }
    int h() const { return h_; }
    int count() const { return (int)frames_.size(); }

    // Unpacks the next frame over the ones before it, after the last one the first again. False before open().
    bool next();
    // The picture since next(): BGRA, straight alpha, w x h.
    const std::vector<uint8_t>& bgra() const { return canvas_; }
    int at() const { return at_; }          // which frame that is, from 0
    int delay_ms() const;                   // how long it shows: 20 or more. As browsers do: 0 and 10 ms count as 100
    size_t memory() const;                  // what it keeps besides the file

private:
    struct Frame {
        size_t colours = 0, data = 0;       // where they are in the file
        uint16_t x = 0, y = 0, w = 0, h = 0, delay = 0, n_colours = 0;
        uint8_t dispose = 0;
        int16_t clear = -1;                 // the colour that stays see-through, -1: none
        bool interlaced = false;
    };
    void unpack(const Frame& f);
    void undo(const Frame& f);              // what a frame says should happen to it before the next one
    template <class Row> void each_row(const Frame& f, Row row) const;

    std::shared_ptr<const std::string> file_;
    std::vector<Frame> frames_;
    std::vector<uint8_t> canvas_, before_;  // before_: what a frame covers that is taken away again
    int w_ = 0, h_ = 0, at_ = -1;
};
