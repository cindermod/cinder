// Runtime features that hook Phoenix's UI or network code and are not ported to macOS yet. Each
// reports "unavailable" the way the Windows code does before its hooks are live, so plugins and
// the JS API degrade instead of failing. Delete an entry here when its real implementation joins
// platform/mac/build.sh.
#include "core/context_menu.h"
#include "core/gateway.h"
#include "core/inline_icons.h"
#include "core/notice.h"
#include "core/notify.h"
#include "core/rest.h"
#include "core/toast.h"
#include "ui/ui_inject.h"
#include "core/platform.h"
#include <string>

void vp_log(const char* fmt, ...);

// core/rest.cpp: REST through Phoenix's own client (needs its HTTP hooks).
void cinder_rest(int, const std::string&, const std::string&, RestDone done) {
    plat::start_thread(64 << 10, [done = std::move(done)] { done(0, {}, "REST is not available on macOS yet"); });
}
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
// core/notify.cpp (Windows tray balloon); macOS notifications need UNUserNotificationCenter.
void cinder_notify(const std::string& title, const std::string&, std::function<void()>) {
    vp_log("notify: not available on macOS yet (%s)", title.c_str());
}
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
// ui/native_page.cpp
void native_page_request_redraw() {}
void native_tree_set_input_listener(void (*)(const std::string&, const std::string&)) {}
void native_page_set_expand_listener(void (*)(const std::string&, bool)) {}
// ui/click_actions.cpp
bool click_actions_last_press(float*, float*) { return false; }
// ui/nav_menus.cpp
bool nav_menu_open(const std::string&, float, float) { return false; }
