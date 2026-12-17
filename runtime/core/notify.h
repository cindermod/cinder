#pragma once
#include <functional>
#include <string>

// A system notification from Phoenix's process (Windows: tray balloon, shown as a toast on 10/11;
// macOS: UNUserNotificationCenter, platform/mac/notify_mac.mm).
// on_click runs on the notification thread (macOS: a UserNotifications callback) when the user
// clicks it.
// title and body are UTF-8.
void cinder_notify(const std::string& title, const std::string& body, std::function<void()> on_click);
