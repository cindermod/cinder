#pragma once
#include <mutex>

// On Windows, Relaunch Discord can end the process without the exit handlers that
// remove startup notes. Leave the notes alone. Offer another try once the normal
// crash detection windows have ended. Reserve the gap until relaunch succeeds or
// returns so a plugin cannot put a fresh note there between the check and exit.
class PluginStartNotes {
    std::mutex mu_;
    bool script_ = false, native_ = false;
public:
    void script(bool pending) {
        std::lock_guard<std::mutex> lk(mu_);
        script_ = pending;
    }
    void native(bool pending) {
        std::lock_guard<std::mutex> lk(mu_);
        native_ = pending;
    }
    [[nodiscard]] std::unique_lock<std::mutex> try_relaunch() {
        std::unique_lock<std::mutex> lk(mu_, std::try_to_lock);
        if (!lk || script_ || native_) return {};
        return lk;
    }
};

// A delayed marker cleanup can outlive the owner of the settings page.
inline PluginStartNotes& plugin_start_notes() {
    static auto* notes = new PluginStartNotes;
    return *notes;
}
