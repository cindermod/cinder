#pragma once
// The desktop portal (org.freedesktop.portal.Desktop on the session bus) for what may show the user a dialog:
// picking a file (platform/linux/filedialog.cpp), opening a link (platform/linux/open.cpp).
#include <functional>
#include <string>
#include "platform/linux/dbus.h"

struct PortalAnswer {
    // closed: the user ended the dialog without an answer. failed: there was none, why says what is wrong.
    enum { done, closed, failed } how = failed;
    dbus::Message response;   // done: its body is the code (u) and the results (a{sv})
    std::string why, kind;    // kind: why, without a service's own words (for the log)
    void fail(const std::string& text) { how = failed; why = kind = text; }
};

// Calls method(no parent window, text, options) and waits as long as the user needs, so only on a thread of its
// own. add_options: entries of the a{sv}, with portal_option.
PortalAnswer portal_ask(const char* interface, const char* method, const std::string& text,
                        const std::function<void(dbus::Writer&)>& add_options = nullptr);
// An entry of an a{sv}: its key and its value's type; the value follows.
void portal_option(dbus::Writer& w, const char* key, const char* type);
