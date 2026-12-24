#pragma once
// Vencord's notices in Phoenix's own notice bar. See core/notice.cpp.
#include <cstdint>
#include <functional>
#include <string>

bool notice_install(uint8_t* exe);
bool notice_available();
// An each_account notice came as a notification, because the bar can't be used: no need to say it again.
bool notice_was_notified();
// How long and where a notice stays. All of them stay until the user closes them or Cinder takes them back: when Discord
// empties the bar (it does when a server is opened) or shows a notice of its own there, Cinder's comes back once it is
// free. (Not on macOS yet: there it is gone then.)
enum class NoticeStay {
    this_account,   // only in the bar of the account it came from (account: its user id, 0 when that isn't known)
    any_account,    // in whichever bar is up; closed in one, it is closed
    each_account,   // in each account's bar until it is closed there
};
// Shows a notice, over an older one of Cinder's, never over one of Discord's. button "" = only Phoenix's Dismiss (close)
// button. colour: Phoenix's notice colours (0 default, 1 neutral, 2 brand, 3 warning, 4 danger,
// 5 info, 6 streamer mode, 7 custom, 8 spotify, 9 playstation, 10-12 premium tiers). Any thread.
void notice_show(uint64_t id, const std::string& text, const std::string& button, int colour,
                 NoticeStay stay = NoticeStay::this_account, uint64_t account = 0);
// Ends Cinder's notice with this id (0: all of them), in every account. Any thread.
void notice_clear(uint64_t id);
// Called on the UI thread: what is "button" (the notice's button), "close" (Dismiss), "gone" (it ended
// without the user: Discord wouldn't keep it in the bar), "hidden" (it stays, but another account's bar is up)
// or "off" (the bar turned out to be one Cinder can't use: say it another way, notice_available() is false from here on).
using NoticeListener = std::function<void(uint64_t id, const char* what)>;
void notice_set_listener(NoticeListener l);
