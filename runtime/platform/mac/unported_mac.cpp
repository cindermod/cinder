// Runtime features that hook Phoenix's UI or network code and are not ported to macOS yet. Each
// reports "unavailable" the way the Windows code does before its hooks are live, so plugins and
// the JS API degrade instead of failing. Delete an entry here when its real implementation joins
// platform/mac/build.sh.
#include "core/context_menu.h"
#include "core/gateway.h"
#include "core/inline_icons.h"
#include "core/notice.h"
#include "core/toast.h"
#include "ui/ui_inject.h"
#include "ui/themes.h"
#include "json.hpp"
#include <memory>
#include <vector>
#include "core/platform.h"
#include <string>

void vp_log(const char* fmt, ...);

// core/gateway.cpp
void gateway_inject(std::string) {}
bool gateway_can_inject() { return false; }
// core/context_menu.cpp
void context_menu_add_message_patch(const char*, MessageMenuPatch, const char*) {}
// core/inline_icons.cpp
std::string inline_icon_marker(const std::string&, const std::string&, uint32_t, float) { return {}; }
std::string inline_image_marker(const std::string&, float, float, float, bool) { return {}; }
// core/notice.cpp
bool notice_available() { return false; }
void notice_show(uint64_t, const std::string&, const std::string&, int) {}
void notice_clear(uint64_t) {}
void notice_set_listener(NoticeListener) {}
// core/toast.cpp
bool toast_available() { return false; }
void toast_show(const std::string&, int) {}
// core/links.cpp
void cinder_open_url_direct(const std::string& url) { plat::open_url(url); }
bool cinder_key_pressed_within(int, unsigned) { return false; }
// ui/ui_inject.cpp
void ui_inject_set(const std::string&, const std::string&) {}
void ui_inject_set_click_listener(void (*)(uint64_t, int)) {}
std::string ui_inject_draft() { return {}; }
bool ui_inject_can_write_draft() { return false; }
void ui_inject_append_draft(const std::string&) {}
void ui_inject_set_draft_listener(void (*)(bool)) {}
// ui/modal.cpp
bool modal_request_open(const std::string&) { return false; }
bool modal_request_close(const std::string&) { return false; }
void modal_set_closed_listener(void (*)(const std::string&)) {}
// ui/ui_inject.cpp (used by ui/native_page.cpp's element trees)
std::shared_ptr<const nlohmann::json> ui_inject_slot(const std::string&) { return nullptr; }
void ui_inject_add_press(uint8_t*, uint64_t) {}
void ui_inject_add_hover(uint8_t*, uint64_t) {}
// ui/themes.cpp (the Themes page is not borrowed on macOS)
bool themes_ready() { return false; }
void themes_reload() {}
void themes_apply(void*) {}
std::vector<ThemeInfo> themes_list() { return {}; }
void themes_set_enabled(const std::string&, bool) {}
std::wstring themes_dir() { return {}; }
// ui/click_actions.cpp
bool click_actions_last_press(float*, float*) { return false; }
// ui/nav_menus.cpp
bool nav_menu_open(const std::string&, float, float) { return false; }
