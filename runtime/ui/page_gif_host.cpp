// What the moving pictures behind pages (ui/page_gif.h) need of Cinder and of Discord.
#include "core/inline_icons.h"
#include "core/log.h"
#include "core/platform.h"
#include "core/settings.h"
#include "core/symbols.h"
#include "ui/page_gif.h"
#include "ui/painting_view.h"
#include <atomic>
#include <chrono>

bool modal_redraw_view(uint64_t view);   // ui/modal.cpp

namespace {

// Asked for at each frame, by every GIF's thread. The system's own setting is looked up at most every ten seconds.
bool may_move() {
    if (!cinder_setting_bool("Cinder", kPlayGifs, kPlayGifsDefault) || !plat::app_focused()) return false;
    static std::atomic<int64_t> asked{-1};
    static std::atomic<bool> still{false};
    const int64_t now = std::chrono::duration_cast<std::chrono::seconds>(std::chrono::steady_clock::now().time_since_epoch()).count();
    int64_t last = asked.load();
    if ((last < 0 || now - last >= 10) && asked.compare_exchange_strong(last, now)) still = plat::reduced_motion();
    return !still;
}

}  // namespace

std::shared_ptr<PageSource> page_source_gif(const std::shared_ptr<const std::string>& file,
                                            std::function<void(const std::string&)> done, std::string& why) {
    GifHost host;
    host.make = &inline_image_make;
    host.free = &inline_image_free;
    host.may_move = &may_move;
    host.redraw = &modal_redraw_view;
    host.start = [](std::function<void()> fn) {
        plat::start_thread(1 << 20, [fn = std::move(fn)] { inline_images_wait(); fn(); });      // (as in ui/page_picture.cpp)
    };
    host.view = &painting_view;
    // Every frame is a picture of its own: where Phoenix can't be told that one is gone, each would stay in the graphics memory.
    // (ui_app_notify without a look at its first bytes: on Linux ui/modal.cpp has hooked it by then. It checked them before, and
    // modal_redraw_view says no when it could not use it.)
    host.moves = cinder_field_opt("render_image_shift", -1) >= 0 && cinder_field_opt("window_view_stack", 0) > 0 && cinder_symbol_unchecked("ui_app_notify");
    static std::atomic<bool> said{false};
    if (!host.moves && !said.exchange(true)) vp_log("themes: GIFs stand still, this Discord can't be asked to paint one page again");
    return page_source_gif(file, std::move(host), std::move(done), why);
}
