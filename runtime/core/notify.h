#pragma once
#include <functional>
#include <string>

// Windows notification (tray balloon, shown as a toast on Windows 10/11) from Phoenix's process.
// on_click runs on the notification thread when the user clicks it.
void cinder_notify(const std::wstring& title, const std::wstring& body, std::function<void()> on_click);
