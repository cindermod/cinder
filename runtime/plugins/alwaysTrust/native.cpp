// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// AlwaysTrust: links open without the "Leaving Discord" dialog, and links to a file type that can
// run code open without the "Potential Dangerous Download" warning, as Vencord's makes
// `isTrustedDomain` answer true and the suspicious download check answer null.
//
// Phoenix (all found by the patcher, all optional: a build without one keeps Phoenix's dialog or
// warning on that path):
// - masked_link_domain_trusted: the trusted-domain check getOnClick asks for an http(s) link
//   (a no means the "Leaving Discord" dialog). check(ctx, url, url_len) -> al on 2.0.101321
//   (0xf132833) and 2.0.101652 (0x109ba5a8), called once by getOnClick; on 2.0.101989 (0x10c2b619)
//   check(ctx, url, url_len, key) -> al, a lookup taking the key function, called twice. Its other
//   caller is the dialog's domain save ("Trust example.com links from now on"), which saves the
//   domain unless the check says it is already there. While `domain` is on, the hook answers yes
//   only to getOnClick's calls (masked_link_domain_trusted_ret, _ret2 on 2.0.101989), so getOnClick
//   acts as if every domain were in the user's trusted list; the save keeps Phoenix's answer, so a
//   domain trusted from the dialog is still saved. Without a return address the hook is not
//   installed. (getOnClick's other trust check, for links whose scheme isn't http(s), is the
//   trusted-protocol one, which Vencord leaves alone, and so does this plugin.)
// - masked_link_download_warning (0xaec3480 / 0xe2d5b80 / 0xe8325d0), check(out, url, url_len)
//   -> out: writes Some(the warning, 24 bytes) to *out for a link to a file that can run code,
//   None (-1 in the first qword) otherwise. It decides from the url alone. While `file` is on, the
//   hook writes a full None (-1, 0, 0) to getOnClick's call (masked_link_download_ret), with no
//   check of how the link was reached, as in Vencord: getOnClick only runs when a link is opened.
//   On 2.0.101989 a chat link click reaches getOnClick twice: from the click (through the link
//   classifier), and then, for the open, through deferred closures, the open-URL handler and
//   0x8d2bae3 (the function holding "MALFORMED_LINK_BODY"), which asks the classifier again; that
//   second call is the one that checks downloads, with no click on the stack (integ16). So
//   0x8d2bae3 is on the normal click path. The attachment link classifier calls the check itself
//   (masked_link_download_attachment_ret, 0x10c2b79b on 2.0.101989) and is answered the same way,
//   as Vencord drops the warning for attachments too. The check's other callers keep Phoenix's
//   answer: the workspace's open-URL predicate, the video player's tile action (0xe40bc03) and
//   Activities' RPC link requests (0x123b5c93).
// Neither hook skips anything that records state: trusting a domain from the dialog, and its
// analytics, are in the dialog's own handlers, which keep Phoenix's answers.
#include <windows.h>
#include <intrin.h>
#include <atomic>
#include <cstdint>
#include "MinHook.h"
#include "core/plugins.h"
#include "core/settings.h"
#include "core/symbols.h"
#include "core/log.h"

namespace {

#if defined(_WIN32) || defined(__linux__)
using trusted_t = bool(__fastcall*)(void*, const char*, uintptr_t, void*);
using download_t = void*(__fastcall*)(void*, const char*, uintptr_t);
trusted_t g_orig_trusted = nullptr;
download_t g_orig_download = nullptr;
uint8_t* g_domain_ret = nullptr;               // getOnClick's call of the domain check
uint8_t* g_domain_ret2 = nullptr;              // its second call (2.0.101989), or none
uint8_t* g_download_ret = nullptr;             // getOnClick's call of the download check
uint8_t* g_download_attachment_ret = nullptr;  // the attachment link classifier's
std::atomic<bool> g_logged_domain{false}, g_logged_domain_off{false}, g_logged_other{false};
std::atomic<bool> g_logged_file{false}, g_logged_file_off{false}, g_logged_attachment{false};

// One log line per session for each of these events, so a live check can see what happened.
void log_once(std::atomic<bool>& done, const char* fmt, uint8_t* at) {
    if (done.exchange(true)) return;
    uint8_t* exe = cinder_exe_base();
    vp_log(fmt, (unsigned long long)(at && exe ? at - exe : 0));
}

// The settings, read again only when they change: the attachment classifier runs at layout.
enum : unsigned { kDomain = 1, kFile = 2 };
unsigned settings() {
    static std::atomic<unsigned> gen{~0u}, cached{0};
    unsigned g = cinder_settings_generation();
    if (gen.load(std::memory_order_acquire) != g) {
        unsigned v = 0;
        if (cinder_plugin_enabled("AlwaysTrust", false)) {
            if (cinder_setting_bool("AlwaysTrust", "domain", true)) v |= kDomain;
            if (cinder_setting_bool("AlwaysTrust", "file", true)) v |= kFile;
        }
        cached.store(v, std::memory_order_relaxed);
        gen.store(g, std::memory_order_release);
    }
    return cached.load(std::memory_order_relaxed);
}

// The key argument is 2.0.101989's (the function making the lookup's key); on the builds whose
// check takes three arguments, the fourth register is passed through unread.
bool __fastcall trusted_hook(void* ctx, const char* url, uintptr_t url_len, void* key) {
    uint8_t* from = (uint8_t*)_ReturnAddress();
    if (from == g_domain_ret || (g_domain_ret2 && from == g_domain_ret2)) {
        if (settings() & kDomain) {
            log_once(g_logged_domain, "AlwaysTrust: domain: getOnClick's trusted domain check answered yes (+%#llx; once)",
                     from);
            return true;
        }
        log_once(g_logged_domain_off, "AlwaysTrust: domain: getOnClick asked (+%#llx), domain or the plugin off", from);
    } else {
        log_once(g_logged_other, "AlwaysTrust: domain: trusted domain check asked from +%#llx, Phoenix answers", from);
    }
    return g_orig_trusted(ctx, url, url_len, key);
}

void* __fastcall download_hook(void* out, const char* url, uintptr_t url_len) {
    uint8_t* from = (uint8_t*)_ReturnAddress();
    bool attachment = g_download_attachment_ret && from == g_download_attachment_ret;
    if (from == g_download_ret || attachment) {
        if (settings() & kFile) {
            if (attachment)
                log_once(g_logged_attachment,
                         "AlwaysTrust: file: the attachment classifier's download check answered no warning (+%#llx; once)",
                         from);
            else
                log_once(g_logged_file, "AlwaysTrust: file: getOnClick's download check answered no warning (+%#llx; once)",
                         from);
            uint64_t* o = (uint64_t*)out;  // a full None: -1, and no stale pointer or length after it
            o[0] = ~0ull;
            o[1] = 0;
            o[2] = 0;
            return out;
        }
        log_once(g_logged_file_off, "AlwaysTrust: file: asked from +%#llx, file or the plugin off", from);
    }
    return g_orig_download(out, url, url_len);
}

bool start() {
    if (!cinder_exe_base()) return false;
    g_domain_ret = cinder_symbol_opt("masked_link_domain_trusted_ret");
    g_domain_ret2 = cinder_symbol_opt("masked_link_domain_trusted_ret2");
    if (g_domain_ret)
        cinder_hook("masked_link_domain_trusted", (void*)&trusted_hook, (void**)&g_orig_trusted);
    else
        vp_log("AlwaysTrust: where a link asks if its domain is trusted is not found on this build");
    g_download_ret = cinder_symbol_opt("masked_link_download_ret");
    g_download_attachment_ret = cinder_symbol_opt("masked_link_download_attachment_ret");
    if (!g_download_ret)
        vp_log("AlwaysTrust: getOnClick's download warning call is not found on this build; links keep the warning");
    if (!g_download_attachment_ret)
        vp_log("AlwaysTrust: the attachment classifier's download warning call is not found; attachments keep the warning");
    if (g_download_ret || g_download_attachment_ret)
        cinder_hook("masked_link_download_warning", (void*)&download_hook, (void**)&g_orig_download);
    return g_orig_trusted || g_orig_download;
}
#else
bool start() { vp_log("AlwaysTrust: off on this platform"); return false; }
#endif

}  // namespace

// The plugin itself (definition) is index.ts; this is its native side.
// Linux: scanner/src/finders/links.rs finds the same checks (seen on 2.0.101989 and 2.0.102170).
// Portable: the checks' arguments, the bool result and the Option's None (-1 in its first qword).
// Compared on 2.0.101321, 2.0.101652 and 2.0.101989: the same code and callers.
static NativePatch reg{"AlwaysTrust", start, true};
