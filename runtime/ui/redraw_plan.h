#pragma once
// What the next frames redraw on Linux, apart from Phoenix so test/redraw_plan_test.cpp runs it.
// ui/modal.cpp's frame hook asks next() before every frame; the requests come from any thread.
//
// A whole-window redraw (gpui's force_render) renders and paints all of Phoenix again, which takes
// tens of milliseconds even on a fast machine. So a change that only Cinder's own page or modal
// shows asks for that view alone, and a whole-window redraw is for what may show anywhere.
#include <algorithm>
#include <atomic>
#include <cstdint>
#include <initializer_list>
#include <mutex>
#include <utility>
#include <vector>

struct RedrawFrame {
    bool window = false;      // force the frame: every view
    bool page = false;        // notify the view Cinder draws in (an open modal's Workspace, the settings view)
    bool front = false;       // notify only the front one of these: the modal's Workspace, else the settings view
    bool pane = false;        // notify the chat pane
    bool view = false;        // notify the views that SingleViews has (a moving picture behind a page)
    bool workspace = false;   // notify the Workspace: any draw will do (what waits runs inside a render)
    bool any() const { return window || page || front || pane || view || workspace; }
};

class RedrawPlan {
public:
    // The first of a request's frames runs what waits for a render, the next shows what that made.
    static constexpr int kWindowFrames = 2, kWorkspaceFrames = 2;

    void want_window() { window_ = kWindowFrames; }
    void want_page() { page_ = 1; }
    void want_front() { front_ = 1; }
    void want_pane() { pane_ = 1; }
    void want_view() { view_ = 1; }
    void want_workspace() { workspace_ = kWorkspaceFrames; }
    // Any thread: whether a request still waits for a frame.
    bool waiting() const {
        for (const auto* n : {&window_, &page_, &front_, &pane_, &view_, &workspace_})
            if (n->load(std::memory_order_relaxed) > 0) return true;
        return false;
    }

    // UI thread, once a frame. The narrow redraws go first: after a click that needs both, the
    // switch moves in this frame and the rest of the window follows in the next ones. Only one frame
    // ahead, so a view asked for in every frame (a dragged scrollbar) doesn't hold the window back.
    RedrawFrame next() {
        RedrawFrame f;
        if (narrow_last_ && take(window_)) f.window = true;
        else {
            f.page = take(page_);
            f.front = take(front_) && !f.page;   // the page's redraw includes it
            f.pane = take(pane_);
            f.view = take(view_);
            f.workspace = take(workspace_);
            if (!f.any() && take(window_)) f.window = true;
        }
        // Phoenix's cached views may outlive a forced frame, so Cinder's is notified with it.
        if (f.window) { take(page_); take(front_); f.page = true; }
        narrow_last_ = f.any() && !f.window;
        return f;
    }

private:
    // One frame of n. A request meanwhile sets n to its full count again; at worst one of its frames
    // is taken off, and this frame, which has not started, counts as it.
    static bool take(std::atomic<int>& n) {
        if (n.load(std::memory_order_relaxed) <= 0) return false;
        n.fetch_sub(1, std::memory_order_acq_rel);
        return true;
    }
    std::atomic<int> window_{0}, page_{0}, front_{0}, pane_{0}, view_{0}, workspace_{0};
    bool narrow_last_ = false;   // UI thread: the last frame redrew views only
};

// The views to paint again that Cinder only learns while they paint (modal_redraw_view). A handful: one for each window.
class SingleViews {
public:
    void want(uint64_t id) {
        std::lock_guard<std::mutex> lk(mu_);
        if (std::find(ids_.begin(), ids_.end(), id) == ids_.end() && ids_.size() < 16) ids_.push_back(id);
    }
    std::vector<uint64_t> take() {
        std::lock_guard<std::mutex> lk(mu_);
        return std::exchange(ids_, {});
    }

private:
    std::mutex mu_;
    std::vector<uint64_t> ids_;
};

// Which views (entity ids, 0: none) to notify for a page or front redraw. UI thread only.
//
// Phoenix draws an open modal in a view of its own inside the Workspace, and gpui reuses a view's
// last picture unless that very view was notified: notifying the Workspace alone draws frames in
// which the modal stays as it was. That view is the backing entity Cinder opened the modal with, and
// ui/modal.cpp reads it in every build, or notifying it would do nothing.
struct RedrawViews {
    std::vector<uint64_t> modals;   // the open modals' own views

    void opened(uint64_t id) {
        if (id) modals.push_back(id);
    }
    void closed(uint64_t id) { std::erase(modals, id); }

    // front_only: not the settings page under an open modal, which is not built again for a change
    // in the modal. modal_open: also while the modal's own view is not known.
    template <class Notify>
    void each(bool front_only, bool modal_open, uint64_t workspace, uint64_t settings, Notify notify) const {
        if (modal_open) {
            for (uint64_t id : modals) notify(id);
            if (workspace) notify(workspace);
        }
        if (settings && !(modal_open && front_only)) notify(settings);
    }
};
