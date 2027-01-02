// Runtime features that hook Phoenix's UI or network code and are not ported to macOS yet. Each
// reports "unavailable" the way the Windows code does before its hooks are live, so plugins and
// the JS API degrade instead of failing. Delete an entry here when its real implementation joins
// platform/mac/build.sh.
#include "core/context_menu.h"
#include "core/inline_icons.h"
#include "core/notice.h"
#include "core/toast.h"
#include "ui/ui_inject.h"
#include "ui/themes.h"
#include <vector>
#include "core/platform.h"
#include <string>

#include "core/log.h"

// core/inline_icons.cpp (icons: platform/mac/decor_mac.cpp; images are not ported)
std::string inline_image_marker(const std::string&, float, float, float, bool) { return {}; }
bool inline_image_ready(const std::string&, float, float, float) { return false; }
bool inline_image_solid(const std::string&, float, float, float) { return false; }
// core/links.cpp
void cinder_open_url_direct(const std::string& url) { plat::open_url(url); }
bool cinder_key_pressed_within(int, unsigned) { return false; }
// Plugin keybinds (core/links.cpp on Windows): not ported, so plugins get no onKeyDown here.
void cinder_key_want(int, int, bool) {}
void cinder_set_key_listener(void (*)(int, int, bool)) {}
// ui/ui_inject.cpp (the slots and the settings footer: platform/mac/ui_inject_mac.cpp)
std::string ui_inject_draft() { return {}; }
std::string ui_inject_draft_in(uint64_t) { return {}; }
bool ui_inject_can_write_draft() { return false; }
bool ui_inject_append_draft(const std::string&, const std::string&) { return false; }
bool ui_inject_replace_draft(const std::string&, const std::string&, const std::string&) { return false; }
void ui_inject_set_draft_listener(void (*)(bool)) {}
void ui_inject_set_channel_listener(void (*)(uint64_t, bool)) {}
void ui_inject_channel_again() {}
// ui/navigate.cpp (no deep link handler symbol on macOS: core/js.cpp gives the link to the OS)
bool ui_open_deep_link(const std::string&) { return false; }
// ui/modal.cpp
bool modal_ready() { return false; }
bool modal_any_open() { return false; }
void modal_look() {}
void modal_capture(void*, void*) {}
bool modal_request_open(const std::string&) { return false; }
bool modal_request_close(const std::string&) { return false; }
void modal_set_closed_listener(void (*)(const std::string&)) {}
void modal_set_drawn_listener(void (*)(const std::string&)) {}
// ui/themes.cpp (the Themes page is not borrowed on macOS)
bool themes_ready() { return false; }
bool themes_under_gradient(void*) { return false; }
namespace theme_pages { bool server_open(bool) { return false; } }
uint32_t themes_token(void*, const char*, uint32_t fallback) { return fallback; }
bool themes_colour(const std::string&, uint32_t*) { return false; }
void themes_on_colours(void (*)()) {}
std::string themes_header_color(uint32_t) { return {}; }
void themes_reload() {}
void themes_apply(void*) {}
std::vector<ThemeInfo> themes_list() { return {}; }
void themes_set_enabled(const std::string&, bool) {}
void themes_set_sounds(const std::string&, bool) {}
std::wstring themes_dir() { return {}; }
std::string themes_defaults_json() { return {}; }
int themes_set_plugin_colors(const std::string&, const std::vector<std::pair<std::string, uint32_t>>&, const std::vector<std::pair<std::string, uint32_t>>&,
                             const std::vector<std::pair<std::string, uint32_t>>&) { return -1; }
void theme_icons_install() {}   // ui/theme_icons.cpp
const char* theme_icons_note(bool, bool, bool) { return ""; }
void theme_boost_install() {}   // ui/theme_boost.cpp
const char* theme_boost_note(bool, bool) { return ""; }
void theme_home_install() {}    // ui/theme_home.cpp
const char* theme_home_note() { return ""; }
void theme_sounds_install() {}
const char* theme_sounds_note() { return ""; }
// ui/spoilers.cpp
bool spoilers_reveal(const std::vector<uint64_t>&) { return false; }
// ui/click_actions.cpp
bool click_actions_last_press(float*, float*) { return false; }
void click_actions_run_later(const std::string&) {}
bool click_actions_on() { return false; }
bool click_actions_drop_key_commands() { return false; }
// ui/nav_menus.cpp
bool nav_menu_open(const std::string&, float, float) { return false; }
bool nav_user_profile_ready() { return false; }
bool nav_open_user_profile(uint64_t, void*, void*, void*) { return false; }
