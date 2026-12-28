// The chat panes and forums Phoenix has drawn, with the channel each shows and the plugins' page over it: for
// platform/linux/chat_page.cpp, apart from Phoenix so that test/chat_page_test.cpp runs it. A thread open beside its
// channel is a pane of its own. UI thread only.
#pragma once
#include <array>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <string>
#include "json.hpp"

class ChatPanes {
public:
    static constexpr size_t kMost = 8;
    struct Pane {
        uint64_t view = 0, channel = 0;                // the view's entity id; channel 0: none
        bool asked = false;                            // plugins were asked about this channel since the pane shows it
        std::shared_ptr<const nlohmann::json> shown;   // the page it was drawn with, null: Discord's own chat
        uint64_t composer = 0;                         // the entity id of the message box that page covers, 0: none
    };
    bool any_shown = false;   // a pane may have a page (chat_page.cpp keeps it)

    // The pane `view` is being drawn with `channel`: its entry, now the first. ended(pane): a page that was there is gone,
    // because the pane shows another channel, or is the one that no place is left for.
    template <class Ended>
    Pane& note(uint64_t view, uint64_t channel, Ended ended) {
        size_t i = 0;
        while (i + 1 < kMost && panes_[i].view != view) i++;
        if (Pane& p = panes_[i]; p.view != view || p.channel != channel) {
            ended(p);
            p = Pane{view, channel, false, nullptr, 0};
        }
        if (i) {
            Pane p = std::move(panes_[i]);
            for (; i; i--) panes_[i] = std::move(panes_[i - 1]);
            panes_[0] = std::move(p);
        }
        return panes_[0];
    }

    // The panes' channels, "id,id", the one drawn last first.
    std::string channels() const {
        std::string out;
        for (size_t i = 0; i < kMost; i++) {
            const uint64_t c = panes_[i].channel;
            bool said = !c;
            for (size_t k = 0; k < i && !said; k++) said = panes_[k].channel == c;
            if (said) continue;
            if (!out.empty()) out += ',';
            out += std::to_string(c);
        }
        return out;
    }

    // Whether this message box belongs to a pane that shows a page.
    bool covers(uint64_t composer) const {
        for (const Pane& p : panes_)
            if (p.shown && p.composer && p.composer == composer) return true;
        return false;
    }

    std::array<Pane, kMost>& all() { return panes_; }

private:
    std::array<Pane, kMost> panes_;
};
