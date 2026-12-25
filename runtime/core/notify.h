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

// Something the user asked for didn't work: one of Phoenix's toasts, or a system notification where there
// are none. Any thread.
inline void tell_user(const std::string& text) {
    if (toast_available()) toast_show(text, 2);
    else cinder_notify("Cinder", text, nullptr);
}
