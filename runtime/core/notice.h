#pragma once
// Vencord's notices in Phoenix's own notice bar. See core/notice.cpp.
#include <cstdint>
#include <functional>
#include <string>

bool notice_install(uint8_t* exe);
bool notice_available();
// Shows a notice in the current account (replacing Cinder's there). button "" = only Phoenix's Dismiss (close)
// button. colour: Phoenix's notice colours (0 default, 1 neutral, 2 brand, 3 warning, 4 danger,
// 5 info, 6 streamer mode, 7 custom, 8 spotify, 9 playstation, 10-12 premium tiers). Any thread.
// keep: it stays until the user dismisses it, in each account: another account's bar shows it too, and
// when something else takes its place (a notice of Discord's), it is shown again once the bar is free.
void notice_show(uint64_t id, const std::string& text, const std::string& button, int colour, bool keep = false);
// Hides Cinder's notice with this id (0: whichever is shown), in every account. Any thread.
void notice_clear(uint64_t id);
// Called on the UI thread: what is "button" (the notice's button), "close" (Dismiss) or "gone".
using NoticeListener = std::function<void(uint64_t id, const char* what)>;
void notice_set_listener(NoticeListener l);
