#pragma once
#include <string>

// Said when Discord's new app is not on this PC. install.ps1 has no such words: it gets the app itself. That way is on the
// website, so the window names the page and has a button for it. tools/test_no_app_words.py checks both.
namespace no_app {

inline constexpr wchar_t kPage[] = L"https://cinder.inimi.dev/install";   // the only address the button opens
inline constexpr wchar_t kOpen[] = L"Open the page";
inline constexpr wchar_t kNotOpened[] = L"Windows could not open the page. Type this address in your browser:\n\n";

// channel: "", " PTB" or " Canary"
inline std::wstring text(const std::wstring& channel) {
    return L"Discord" + channel + L"'s new desktop app was not found. If you have it, open it once and restart this installer. "
           L"If not, open cinder.inimi.dev/install and choose \"No, or I'm not sure\" to get it together with Cinder.";
}

}  // namespace no_app
