#pragma once
#include <functional>
#include <string>
#include "core/toast.h"

// A system notification from Phoenix's process (Windows: tray balloon, shown as a toast on 10/11;
// macOS: UNUserNotificationCenter, platform/mac/notify_mac.mm; Linux: the desktop's notification
// service, platform/linux/notify.cpp).
// on_click runs on the notification thread (macOS: a UserNotifications callback) when the user clicks it;
// nullptr when a click does nothing.
// title and body are UTF-8.
void cinder_notify(const std::string& title, const std::string& body, std::function<void()> on_click);

// The same beside a toast with this text. On Linux a notification that no service takes is shown as a toast; not this one,
// it would only say it twice.
#ifdef __linux__
void cinder_notify_too(const std::string& title, const std::string& body);
#else
inline void cinder_notify_too(const std::string& title, const std::string& body) { cinder_notify(title, body, nullptr); }
#endif

// ui/modal.cpp: one of Cinder's windows is open. Any thread.
bool modal_any_open();

// What came of something the user asked for, by default that it didn't work (kind, as in core/toast.h): one of Phoenix's
// toasts, and a system notification where there are none or where the toast can't say it all. Any thread.
inline void tell_user(const std::string& text, int kind = 2) {
    if (!toast_available()) return cinder_notify("Cinder", text, nullptr);
    toast_show(text, kind);
    if (!toast_is_enough(text, kind, modal_any_open())) cinder_notify_too("Cinder", text);
}
