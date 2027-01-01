// The moving pictures behind pages (ui/page_gif.h).
#include "ui/page_gif.h"
#include "core/no_throw.h"
#include "ui/gif_frames.h"
#include <algorithm>
#include <array>
#include <chrono>
#include <condition_variable>
#include <mutex>
#include <utility>
#include <vector>

namespace {

using Clock = std::chrono::steady_clock;
using std::chrono::milliseconds;

// A page is painted whole for each frame, so there are at most twelve in a second: of a faster GIF some are left out.
constexpr milliseconds kGap{80};
// Unpacking takes at most a quarter of one processor core: a GIF that needs more runs slower.
constexpr int kRest = 3;
constexpr milliseconds kUnseen{1000};    // nobody painted it for so long after it was asked for: the page isn't on the screen
constexpr milliseconds kLook{500};       // how often it looks whether it may move again
constexpr size_t kMostViews = 4;         // (one for each window that shows the page)

struct Play {
    GifHost host;
    std::shared_ptr<const std::string> file;
    GifFrames gif;                       // its thread only, once that runs
    int w = 0, h = 0;

    std::mutex mu;
    std::condition_variable cv;
    void *shown = nullptr, *next = nullptr;
    std::vector<void*> over;             // nobody paints them any more
    struct View { uint64_t id; Clock::time_point seen; };
    std::vector<View> views;
    uint32_t paints = 0, frame = 0;
    bool stop = false;

    ~Play() {
        for (void* image : over) host.free(image);
        if (next) host.free(next);
        if (shown) host.free(shown);
    }
    void clear_over(std::unique_lock<std::mutex>& lk) {
        std::vector<void*> gone;
        gone.swap(over);
        lk.unlock();
        for (void* image : gone) host.free(image);
        lk.lock();
    }
    // Waits until `until` or it is over. True: it is over.
    bool rest(std::unique_lock<std::mutex>& lk, Clock::time_point until) {
        while (!stop && Clock::now() < until) {
            if (!over.empty()) { clear_over(lk); continue; }
            cv.wait_until(lk, until);
        }
        return stop;
    }
    // Waits until somebody paints it after `since`, or for kUnseen. False: nobody did.
    bool painted(std::unique_lock<std::mutex>& lk, uint32_t since, Clock::time_point until) {
        while (!stop && paints == since && Clock::now() < until) {
            if (!over.empty()) { clear_over(lk); continue; }
            cv.wait_until(lk, until);
        }
        return paints != since;
    }
    // Gives `made` to the next paint and asks for one in each view that shows the picture. False: nobody can paint it.
    bool offer(void* made) {
        std::array<uint64_t, kMostViews> ask{};
        void* old;
        {
            std::lock_guard<std::mutex> lk(mu);
            old = std::exchange(next, made);
            for (size_t i = 0; i < views.size(); i++) ask[i] = views[i].id;
        }
        if (old) host.free(old);
        bool any = false;
        for (uint64_t id : ask) if (id) any = host.redraw(id) || any;
        return any;
    }
    void move() {
        Clock::time_point due = Clock::now() + milliseconds(gif.delay_ms());       // when the frame after this one shows
        for (;;) {
            if (!host.may_move()) {
                std::unique_lock<std::mutex> lk(mu);
                if (rest(lk, Clock::now() + kLook)) return;
                due = Clock::now();
                continue;
            }
            const auto began = Clock::now();
            if (began > due + milliseconds(500)) due = began;
            const auto earliest = (std::max)(due, began);
            for (;;) {
                if (!gif.next()) return;
                const auto after = due + milliseconds(gif.delay_ms());
                if (after >= earliest + kGap || Clock::now() - began > milliseconds(100)) { due = after; break; }
                due = after;       // it would be over before the next paint
            }
            void* made = host.make(gif.bgra().data(), w, h);
            if (!made) return;     // no memory for it: what shows stays
            const auto ready = Clock::now();
            const auto show = (std::max)(earliest, ready + kRest * (ready - began));
            uint32_t since;
            {
                std::unique_lock<std::mutex> lk(mu);
                if (rest(lk, show)) { lk.unlock(); host.free(made); return; }
                since = paints;
            }
            due += show - earliest;    // (a slow one doesn't have to catch up)
            if (!host.may_move()) { offer_later(made); due = Clock::now() + kGap; continue; }
            const bool asked = offer(made);
            std::unique_lock<std::mutex> lk(mu);
            if (asked && painted(lk, since, Clock::now() + kUnseen)) {
                const auto old = Clock::now() - 2 * kUnseen;
                std::erase_if(views, [&](const View& v) { return v.seen < old; });
                continue;
            }
            // Not on the screen. The next paint has the frame that waits, and it goes on from there.
            if (!stop) views.clear();
            while (!stop && views.empty()) { if (!over.empty()) clear_over(lk); else cv.wait(lk); }
            if (stop) return;
            due = Clock::now() + kGap;
        }
    }
    // The picture is there for the next paint, which nobody is asked for.
    void offer_later(void* made) {
        void* old;
        { std::lock_guard<std::mutex> lk(mu); old = std::exchange(next, made); }
        if (old) host.free(old);
    }
    std::string first() {
        if (!gif.next()) return "a broken picture";
        void* made = host.make(gif.bgra().data(), w, h);
        if (!made) return "it could not be made ready";
        std::lock_guard<std::mutex> lk(mu);
        shown = made;
        return "";
    }
};

struct Gif : PageSource {
    explicit Gif(std::shared_ptr<Play> p) : play(std::move(p)) {}
    ~Gif() override {
        { std::lock_guard<std::mutex> lk(play->mu); play->stop = true; }
        play->cv.notify_all();
    }
    const std::shared_ptr<Play> play;
    bool now(void* window, PageFrame& out) override {
        Play& p = *play;
        const uint64_t view = p.host.moves ? p.host.view(window) : 0;
        {
            std::lock_guard<std::mutex> lk(p.mu);
            if (!p.shown) return false;
            if (p.next) {          // (every paint is on this thread, so none has the old one any more)
                p.over.push_back(p.shown);
                p.shown = std::exchange(p.next, nullptr);
            }
            out = {p.shown, 0, p.w, p.h};
            p.paints++;
            if (view) {
                const auto at = Clock::now();
                auto it = std::find_if(p.views.begin(), p.views.end(), [&](const Play::View& v) { return v.id == view; });
                if (it != p.views.end()) it->seen = at;
                else {
                    if (p.views.size() == kMostViews) p.views.erase(std::min_element(p.views.begin(), p.views.end(), [](auto& a, auto& b) { return a.seen < b.seen; }));
                    p.views.push_back({view, at});
                }
            }
        }
        p.cv.notify_one();
        return true;
    }
};

std::mutex g_mu;
std::vector<std::weak_ptr<Gif>>& g_there = *new std::vector<std::weak_ptr<Gif>>;   // g_mu

}  // namespace

std::shared_ptr<PageSource> page_source_gif(const std::shared_ptr<const std::string>& file, GifHost host,
                                            std::function<void(const std::string&)> done, std::string& why) {
    auto play = std::make_shared<Play>();
    std::shared_ptr<Gif> gif;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        std::erase_if(g_there, [](const auto& w) { return w.expired(); });
        for (const auto& w : g_there)
            if (auto there = w.lock(); there && (there->play->file == file || *there->play->file == *file)) return there;
        play->host = std::move(host);
        play->file = file;
        why = play->gif.open(file);
        if (!why.empty()) return nullptr;
        play->w = play->gif.w(), play->h = play->gif.h();
        g_there.push_back(gif = std::make_shared<Gif>(play));
    }
    // The thread holds the Play, not the Gif: that one goes with the last page, and ends it.
    play->host.start([play, back = std::weak_ptr<Gif>(gif), done = std::move(done)] {
        std::string bad;
        if (!cinder_no_throw("themes: a page's gif", [&] { bad = play->first(); })) bad = "no memory for it";
        if (!bad.empty()) {        // (the next time it is tried again)
            std::lock_guard<std::mutex> lk(g_mu);
            std::erase_if(g_there, [&](const auto& w) { return w.expired() || (!w.owner_before(back) && !back.owner_before(w)); });
        }
        done(bad);
        if (bad.empty() && play->host.moves && play->gif.count() > 1) cinder_no_throw("themes: a page's gif", [&] { play->move(); });
        play->gif = GifFrames();   // what is left to do is to paint the picture that is there
    });
    return gif;
}
