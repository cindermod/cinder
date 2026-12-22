// Test-build driver, off unless CINDER_DEBUG_CMD=1 is in the environment (the test scripts set it;
// the launcher never does). It lets a test drive and see Phoenix's own window from an ssh session,
// which has neither Screen Recording nor Accessibility permission: a Cinder thread reads commands
// from <Cinder dir>/debug-cmd.txt (one per line; the file is removed once read) and runs them on
// the main queue, on this process's own windows only:
//   shot <path>        PNG of the main window (an app may capture its own windows)
//   grab <path> [x y w h]  PNG of the last frame GPUI rendered (read back from its Metal drawable:
//                      the window server does not update a window of a session not on screen),
//                      or of that rectangle of it (drawable pixels)
//   grabpage <path> x y w h  the same rectangle, only if a Cinder settings page was drawn in the
//                      last 500 ms (otherwise nothing is written)
//   click <x> <y>      left click at window coordinates (points, origin top left)
//   move <x> <y>       mouse move there
//   pointer 1|0|-1     pin what plat::pointer_inside answers (-1: the real pointer)
//   scroll <x> <y> <dy> scroll wheel there (lines; negative scrolls down)
//   type <text>        key presses for the text (ASCII)
//   key <code>         one key press by virtual key code (51 delete, 36 return, 53 escape)
//   cmdkey <code> <ch> the same with Command held (40 k: the quick switcher)
//   settings           the app menu's item with the key equivalent "," (User Settings)
//   activate           bring this app and its main window to the front
//   redraw             native_page_request_redraw() (forced frames, App::notify on the settings view)
//   frames             request-frame closure calls, forced frames and layer kicks so far
//   count              how many settings bodies were built so far
//   slot <name>        the JSON of a plugin element slot
//   draw [n]           make GPUI draw n frames now (its display link does not run while this
//                      macOS session is not the one on screen); each frame is a displayLayer: call
//   rclick <x> <y>     right click at window coordinates (opens a context menu)
//   menutest           adds a native message-menu patch ("CinderDebug"): one local item whose
//                      action only logs ("debug: menu item clicked on <message id>")
//   toast <kind> <text> toast_show (kind 0 message, 1 success, 2 failure)
//   notice <colour> <text> | notice clear   notice_show / notice_clear (id 4242, button "Test")
//   backup export|import <path>   the Cinder page's Backup & Restore without the file panels
//   gwfake <frame json>  a gateway dispatch as if the server sent it: through Cinder's inbound
//                      pipeline (plugins, MessageLogger), then handed to Phoenix by gateway_inject
//   msglogclear <id>   MessageLogger's "Clear Message History" on a message (what the menu item runs)
//   settings cinder|plugins  opens User Settings straight on that Cinder page (the page byte is
//                      written before the first settings frame, so My Account is never shown)
//   page [cinder|plugins]  with a page: switch to it (settings open); without: log the page the
//                      settings sidebar last drew ("debug: settings page 22 (Cinder) ...")
//   plugsearch [text]  the Plugins page's search text (empty: clear it)
//   plugexpand <Plugin> [0]  open (or close) a plugin's settings on the Plugins page
//   setopt <Plugin> <key> <json>  a Cinder setting (settings.json only), e.g. setopt X enabled true
//   openurl <url>      hands a URL to this app as macOS would (a discord:// link opens in Phoenix)
// Results go to cinder.log ("debug: ...").
#include "core/context_menu.h"
#include "core/gateway.h"
#include "core/gateway_events.h"
#include "plugins/messageLogger/logger.h"
#include "core/notice.h"
#include "core/toast.h"
#include "core/platform.h"
#include "core/settings.h"
#include "json.hpp"
#include <atomic>
#include "ui/native_page.h"
#include "platform/mac/native_page_mac.h"
void mac_backup_export_to(const std::string& file);    // platform/mac/backup_mac.mm
void mac_backup_import_from(const std::string& file);
#import <AppKit/AppKit.h>
#import <CoreGraphics/CoreGraphics.h>
#import <ImageIO/ImageIO.h>
#include <dlfcn.h>
#include <objc/message.h>
#include <objc/runtime.h>
#import <QuartzCore/QuartzCore.h>
#import <Metal/Metal.h>
#include <unistd.h>
#include <functional>
#include <sstream>
#include <string>

#include "core/log.h"
long settings_entry_mac_dispatches();   // platform/mac/settings_entry_mac.cpp
bool settings_entry_mac_debug_page(int i);
int settings_entry_mac_seen_page(int* cinder_index, long* age_ms);
void native_page_debug_search(const std::string& text);              // ui/native_page.cpp
bool native_page_debug_expand(const std::string& plugin, bool open);
std::shared_ptr<const nlohmann::json> ui_inject_slot(const std::string& name);   // platform/mac/ui_inject_mac.cpp

namespace plat { extern std::atomic<int> g_debug_pointer; }   // platform_mac.mm

namespace {

NSWindow* main_window() {
    NSWindow* best = nil;
    for (NSWindow* w in NSApp.windows) {
        if (!w.visible) continue;
        if (!best || w.frame.size.width * w.frame.size.height > best.frame.size.width * best.frame.size.height) best = w;
    }
    return best;
}

void shot(const std::string& path) {
    NSWindow* w = main_window();
    if (!w) { vp_log("debug: shot: no window"); return; }
    using Create = CGImageRef (*)(CGRect, uint32_t, uint32_t, uint32_t);
    auto create = (Create)dlsym(RTLD_DEFAULT, "CGWindowListCreateImage");
    if (!create) { vp_log("debug: shot: CGWindowListCreateImage unavailable"); return; }
    CGImageRef img = create(CGRectNull, 1 << 3 /* IncludingWindow */, (uint32_t)w.windowNumber, 1 << 0 /* IgnoreFraming */);
    if (!img) { vp_log("debug: shot: no image"); return; }
    NSURL* url = [NSURL fileURLWithPath:[NSString stringWithUTF8String:path.c_str()]];
    CGImageDestinationRef d = CGImageDestinationCreateWithURL((__bridge CFURLRef)url, CFSTR("public.png"), 1, nullptr);
    bool ok = false;
    if (d) {
        CGImageDestinationAddImage(d, img, nullptr);
        ok = CGImageDestinationFinalize(d);
        CFRelease(d);
    }
    vp_log("debug: shot %s: %zux%zu, window %.0fx%.0f %s", path.c_str(), CGImageGetWidth(img), CGImageGetHeight(img),
           w.contentView.bounds.size.width, w.contentView.bounds.size.height, ok ? "saved" : "NOT saved");
    CGImageRelease(img);
}

// The newest drawable GPUI took from its layer (CAMetalLayer -nextDrawable, patched while the
// debug driver is on), and how many it took.
id<CAMetalDrawable> g_last_drawable = nil;
long g_drawables = 0, g_nil_drawables = 0;
IMP g_next_drawable = nullptr;

id next_drawable(CAMetalLayer* self, SEL sel) {
    if (self.framebufferOnly) self.framebufferOnly = NO;   // so the frame can be read back
    id<CAMetalDrawable> d = ((id (*)(id, SEL))g_next_drawable)(self, sel);
    if (d) { g_last_drawable = d; g_drawables++; } else g_nil_drawables++;
    return d;
}

// rect (drawable pixels, origin top left; w 0 = the whole frame): only that part is written.
void grab(const std::string& path, CGRect rect = CGRectZero) {
    id<CAMetalDrawable> d = g_last_drawable;
    vp_log("debug: grab: %ld drawables (%ld nil)", g_drawables, g_nil_drawables);
    if (!d) return;
    id<MTLTexture> t = d.texture;
    if (t.pixelFormat != MTLPixelFormatBGRA8Unorm && t.pixelFormat != MTLPixelFormatBGRA8Unorm_sRGB) {
        vp_log("debug: grab: pixel format %d not read", (int)t.pixelFormat);
        return;
    }
    size_t w = t.width, h = t.height, row = w * 4;
    id<MTLBuffer> buf = [t.device newBufferWithLength:row * h options:MTLResourceStorageModeShared];
    id<MTLCommandQueue> q = [t.device newCommandQueue];
    id<MTLCommandBuffer> cb = [q commandBuffer];
    id<MTLBlitCommandEncoder> blit = [cb blitCommandEncoder];
    [blit copyFromTexture:t sourceSlice:0 sourceLevel:0 sourceOrigin:MTLOriginMake(0, 0, 0) sourceSize:MTLSizeMake(w, h, 1)
                 toBuffer:buf destinationOffset:0 destinationBytesPerRow:row destinationBytesPerImage:row * h];
    [blit endEncoding];
    [cb commit];
    [cb waitUntilCompleted];
    CGColorSpaceRef cs = CGColorSpaceCreateDeviceRGB();
    CGContextRef ctx = CGBitmapContextCreate(buf.contents, w, h, 8, row, cs,
                                             kCGImageAlphaPremultipliedFirst | kCGBitmapByteOrder32Little);
    CGImageRef img = ctx ? CGBitmapContextCreateImage(ctx) : nullptr;
    if (img && rect.size.width > 0) {
        CGImageRef part = CGImageCreateWithImageInRect(img, rect);
        CGImageRelease(img);
        img = part;
        w = (size_t)rect.size.width;
        h = (size_t)rect.size.height;
    }
    bool ok = false;
    if (img) {
        NSURL* url = [NSURL fileURLWithPath:[NSString stringWithUTF8String:path.c_str()]];
        CGImageDestinationRef dst = CGImageDestinationCreateWithURL((__bridge CFURLRef)url, CFSTR("public.png"), 1, nullptr);
        if (dst) {
            CGImageDestinationAddImage(dst, img, nullptr);
            ok = CGImageDestinationFinalize(dst);
            CFRelease(dst);
        }
        CGImageRelease(img);
    }
    if (ctx) CGContextRelease(ctx);
    CGColorSpaceRelease(cs);
    vp_log("debug: grab %s: %zux%zu %s", path.c_str(), w, h, ok ? "saved" : "NOT saved");
}

NSPoint at(NSWindow* w, double x, double y) { return NSMakePoint(x, w.contentView.bounds.size.height - y); }

void mouse(NSEventType type, double x, double y, int clicks) {
    NSWindow* w = main_window();
    if (!w) return;
    NSEvent* e = [NSEvent mouseEventWithType:type location:at(w, x, y) modifierFlags:0 timestamp:NSProcessInfo.processInfo.systemUptime
                                windowNumber:w.windowNumber context:nil eventNumber:0 clickCount:clicks pressure:1];
    [NSApp postEvent:e atStart:NO];
}

// A right-button event. GPUI reads the button from buttonNumber (1 = right) and the position from
// locationInWindow. An NSEvent made with mouseEventWithType may leave buttonNumber at 0; one made
// from a CGEvent has the button but may carry no window, and then its locationInWindow is the
// screen position. So the candidates are checked and the first with button 1 and the wanted
// position is sent, straight to the window (as the mouse move before it).
bool near(NSPoint a, NSPoint b) { return fabs(a.x - b.x) < 0.5 && fabs(a.y - b.y) < 0.5; }

NSEvent* cg_right(bool down, CGPoint global, NSWindow* w, bool with_window) {
    CGEventRef ce = CGEventCreateMouseEvent(nullptr, down ? kCGEventRightMouseDown : kCGEventRightMouseUp, global,
                                            kCGMouseButtonRight);
    if (!ce) return nil;
    CGEventSetIntegerValueField(ce, kCGMouseEventClickState, 1);
    if (with_window) {
        CGEventSetIntegerValueField(ce, kCGMouseEventWindowUnderMousePointer, w.windowNumber);
        CGEventSetIntegerValueField(ce, kCGMouseEventWindowUnderMousePointerThatCanHandleThisEvent, w.windowNumber);
    }
    NSEvent* e = [NSEvent eventWithCGEvent:ce];
    CFRelease(ce);
    return e;
}

void right_mouse(bool down, double x, double y) {
    NSWindow* w = main_window();
    if (!w) return;
    NSPoint want = at(w, x, y);
    NSPoint scr = [w convertPointToScreen:want];
    CGFloat sh = NSScreen.screens.firstObject.frame.size.height;
    NSEvent* cands[4] = {
        [NSEvent mouseEventWithType:down ? NSEventTypeRightMouseDown : NSEventTypeRightMouseUp location:want modifierFlags:0
                          timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:w.windowNumber context:nil
                        eventNumber:0 clickCount:1 pressure:down ? 1 : 0],
        cg_right(down, CGPointMake(scr.x, sh - scr.y), w, true),
        cg_right(down, CGPointMake(scr.x, sh - scr.y), w, false),
        // No window: locationInWindow is the screen position, so put the event where the screen
        // position equals the wanted window position.
        cg_right(down, CGPointMake(want.x, sh - want.y), w, false),
    };
    int pick = -1;
    for (int i = 0; i < 4 && pick < 0; i++)
        if (cands[i] && cands[i].buttonNumber == 1 && near(cands[i].locationInWindow, want)) pick = i;
    static int logged = 0;
    if (logged++ < 4)
        for (int i = 0; i < 4; i++)
            if (cands[i]) vp_log("debug: right %s candidate %d: button %ld, window %ld, at %.1f,%.1f (want %.1f,%.1f)",
                                 down ? "down" : "up", i, (long)cands[i].buttonNumber, (long)cands[i].windowNumber,
                                 cands[i].locationInWindow.x, cands[i].locationInWindow.y, want.x, want.y);
    if (pick < 0) { vp_log("debug: right %s: no event with button 1 at the position, not sent", down ? "down" : "up"); return; }
    [w sendEvent:cands[pick]];
    vp_log("debug: right %s sent (candidate %d)", down ? "down" : "up", pick);
}

void scroll(double x, double y, int dy) {
    NSWindow* w = main_window();
    if (!w) return;
    mouse(NSEventTypeMouseMoved, x, y, 0);
    CGEventRef ce = CGEventCreateScrollWheelEvent(nullptr, kCGScrollEventUnitLine, 1, dy);
    NSPoint p = [w convertPointToScreen:at(w, x, y)];
    CGFloat sh = NSScreen.screens.firstObject.frame.size.height;
    CGEventSetLocation(ce, CGPointMake(p.x, sh - p.y));
    NSEvent* e = [NSEvent eventWithCGEvent:ce];
    CFRelease(ce);
    if (e) [w sendEvent:e];
}

void key(unsigned short code, NSString* chars, NSEventModifierFlags mods = 0) {
    NSWindow* w = main_window();
    if (!w) return;
    for (NSEventType t : {NSEventTypeKeyDown, NSEventTypeKeyUp}) {
        NSEvent* e = [NSEvent keyEventWithType:t location:NSZeroPoint modifierFlags:mods timestamp:NSProcessInfo.processInfo.systemUptime
                                  windowNumber:w.windowNumber context:nil characters:chars charactersIgnoringModifiers:chars
                                     isARepeat:NO keyCode:code];
        [NSApp postEvent:e atStart:NO];
    }
}

bool menu_item(NSMenu* m, NSString* equiv) {
    for (NSInteger i = 0; i < m.numberOfItems; i++) {
        NSMenuItem* it = [m itemAtIndex:i];
        if (it.submenu && menu_item(it.submenu, equiv)) return true;
        if ([it.keyEquivalent isEqualToString:equiv] && it.enabled) {
            vp_log("debug: menu item \"%s\"", it.title.UTF8String);
            [m performActionForItemAtIndex:i];
            return true;
        }
    }
    return false;
}

void run(const std::string& line) {
    std::istringstream in(line);
    std::string cmd;
    in >> cmd;
    double x = 0, y = 0;
    if (cmd == "shot") {
        std::string p;
        in >> p;
        shot(p);
    } else if (cmd == "grab" || cmd == "grabpage") {
        // grab <path> [x y w h]; grabpage <path> x y w h: only when the settings sidebar drew a
        // Cinder page in the last 500 ms (draw first), so nothing else is captured
        std::string p;
        double rx = 0, ry = 0, rw = 0, rh = 0;
        in >> p >> rx >> ry >> rw >> rh;
        if (cmd == "grabpage") {
            int idx = -1;
            long age = -1;
            int page = settings_entry_mac_seen_page(&idx, &age);
            if (idx < 0 || age < 0 || age > 500 || rw <= 0) {
                vp_log("debug: grabpage: not taken (page %d, Cinder index %d, drawn %ld ms ago)", page, idx, age);
                return;
            }
        }
        grab(p, CGRectMake(rx, ry, rw, rh));
    } else if (cmd == "click") {
        in >> x >> y;
        mouse(NSEventTypeMouseMoved, x, y, 0);
        mouse(NSEventTypeLeftMouseDown, x, y, 1);
        mouse(NSEventTypeLeftMouseUp, x, y, 1);
        vp_log("debug: click %.0f,%.0f", x, y);
    } else if (cmd == "rclick") {
        in >> x >> y;
        if (NSWindow* w = main_window())
            [w sendEvent:[NSEvent mouseEventWithType:NSEventTypeMouseMoved location:at(w, x, y) modifierFlags:0
                                           timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:w.windowNumber
                                             context:nil eventNumber:0 clickCount:0 pressure:0]];
        right_mouse(true, x, y);
        right_mouse(false, x, y);
        vp_log("debug: right click %.0f,%.0f", x, y);
    } else if (cmd == "menutest") {
        context_menu_add_message_patch("CinderDebug", [](MessageMenu& m) {
            MenuItem it;
            it.id = "cinder-debug";
            it.label = "Cinder test item";
            it.icon = "Eye";
            it.action = [](uint64_t id) { vp_log("debug: menu item clicked on %llu", (unsigned long long)id); };
            m.add.push_back(std::move(it));
        }, "debug");
        vp_log("debug: menu test patch added");
    } else if (cmd == "toast") {
        int kind = 0;
        in >> kind;
        std::string rest;
        std::getline(in, rest);
        if (!rest.empty() && rest[0] == ' ') rest.erase(0, 1);
        vp_log("debug: toast available %d", (int)toast_available());
        toast_show(rest, kind);
    } else if (cmd == "notice") {
        std::string rest;
        std::getline(in, rest);
        if (!rest.empty() && rest[0] == ' ') rest.erase(0, 1);
        vp_log("debug: notice available %d", (int)notice_available());
        if (rest == "clear") {
            notice_clear(4242);
        } else {
            int colour = atoi(rest.c_str());
            size_t sp = rest.find(' ');
            notice_set_listener([](uint64_t id, const char* what) {
                vp_log("debug: notice %llu: %s", (unsigned long long)id, what);
            });
            notice_show(4242, sp == std::string::npos ? "" : rest.substr(sp + 1), "Test", colour);
        }
    } else if (cmd == "move") {
        // Straight to the window: a posted mouse-moved event did not reach GPUI's listeners.
        // GPUI's view takes it in mouseMoved: (the window does not pass a synthetic move on to it).
        in >> x >> y;
        NSWindow* w = main_window();
        if (!w) return;
        NSEvent* e = [NSEvent mouseEventWithType:NSEventTypeMouseMoved location:at(w, x, y) modifierFlags:0
                                       timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:w.windowNumber
                                         context:nil eventNumber:0 clickCount:0 pressure:0];
        SEL sel = NSSelectorFromString(@"displayLayer:");
        std::function<NSView*(NSView*)> find = [&](NSView* v) -> NSView* {
            if ([v respondsToSelector:sel]) return v;
            for (NSView* c in v.subviews)
                if (NSView* r = find(c)) return r;
            return nil;
        };
        NSView* v = find(w.contentView);
        if (v && [v respondsToSelector:@selector(mouseMoved:)]) [v mouseMoved:e];
        else [w sendEvent:e];
        vp_log("debug: move %.0f,%.0f (%s)", x, y, v ? "to GPUI's view" : "to the window");
    } else if (cmd == "pointer") {
        int v = -1;
        in >> v;
        plat::g_debug_pointer = v;
        vp_log("debug: pointer inside pinned to %d", v);
    } else if (cmd == "scroll") {
        int dy = 0;
        in >> x >> y >> dy;
        scroll(x, y, dy);
    } else if (cmd == "type") {
        std::string rest;
        std::getline(in, rest);
        if (!rest.empty() && rest[0] == ' ') rest.erase(0, 1);
        for (char c : rest) key(0, [NSString stringWithFormat:@"%c", c]);
    } else if (cmd == "key") {
        int code = 0;
        in >> code;
        NSString* ch = code == 51 ? @"\x7f" : code == 36 ? @"\r" : code == 53 ? @"\x1b" : @"";
        key((unsigned short)code, ch);
    } else if (cmd == "cmdkey") {
        int code = 0;
        std::string ch;
        in >> code >> ch;
        key((unsigned short)code, [NSString stringWithUTF8String:ch.c_str()], NSEventModifierFlagCommand);
    } else if (cmd == "activate") {
        [NSApp activateIgnoringOtherApps:YES];
        [main_window() makeKeyAndOrderFront:nil];
        vp_log("debug: active %d, key window %d", (int)NSApp.active, main_window().keyWindow ? 1 : 0);
    } else if (cmd == "draw") {
        int n = 1;
        in >> n;
        SEL sel = NSSelectorFromString(@"displayLayer:");
        // GPUI's view, wherever it is among the subviews (web views join them once a page needs one)
        std::function<NSView*(NSView*)> find = [&](NSView* v) -> NSView* {
            if ([v respondsToSelector:sel]) return v;
            for (NSView* c in v.subviews)
                if (NSView* r = find(c)) return r;
            return nil;
        };
        NSView* v = find(main_window().contentView);
        if (!v || ![v respondsToSelector:sel]) { vp_log("debug: draw: no view with displayLayer:"); return; }
        for (int i = 0; i < n && i < 120; i++) {
            ((void (*)(id, SEL, id))objc_msgSend)(v, sel, v.layer);
            [CATransaction flush];
        }
        vp_log("debug: drew %d frame(s) (%s)", n, class_getName(v.class));
    } else if (cmd == "views") {
        std::function<void(NSView*, int)> dump = [&](NSView* v, int d) {
            unsigned n = 0;
            std::string sels;
            Method* m = class_copyMethodList(v.class, &n);
            for (unsigned i = 0; i < n; i++) {
                const char* nm = sel_getName(method_getName(m[i]));
                if (strcasestr(nm, "display") || strcasestr(nm, "draw") || strcasestr(nm, "frame") || strcasestr(nm, "layer"))
                    (sels += nm) += ' ';
            }
            free(m);
            vp_log("debug: view %*s%s layer=%s [%s]", d * 2, "", class_getName(v.class),
                   v.layer ? class_getName(v.layer.class) : "-", sels.c_str());
            for (NSView* c in v.subviews) dump(c, d + 1);
        };
        for (NSWindow* w in NSApp.windows)
            if (w.visible) { vp_log("debug: window %s", class_getName(w.class)); dump(w.contentView, 1); }
    } else if (cmd == "redraw") {
        native_page_request_redraw();
        vp_log("debug: redraw requested");
    } else if (cmd == "frames") {
        long t = 0, f = 0, k = 0;
        frame_mac_stats(&t, &f, &k);
        vp_log("debug: frames: %ld request-frame calls, %ld forced, %ld kicks (ready %d)", t, f, k, (int)frame_mac_ready());
    } else if (cmd == "count") {
        vp_log("debug: settings bodies built: %ld", settings_entry_mac_dispatches());
    } else if (cmd == "slot") {
        std::string n;
        in >> n;
        auto j = ui_inject_slot(n);
        vp_log("debug: slot %s: %s", n.c_str(), j ? j->dump().c_str() : "(empty)");
    } else if (cmd == "backup") {
        std::string op, path;
        in >> op >> path;
        if (op == "export") mac_backup_export_to(path);
        else if (op == "import") mac_backup_import_from(path);
        vp_log("debug: backup %s %s: %s", op.c_str(), path.c_str(), mac_backup_status().c_str());
    } else if (cmd == "gwfake") {
        std::string frame;
        std::getline(in, frame);
        size_t b = frame.find('{');
        if (b == std::string::npos || !gateway_can_inject()) {
            vp_log("debug: gwfake: %s", gateway_can_inject() ? "no frame" : "injection unavailable");
        } else {
            frame = frame.substr(b);
            const std::string* r = cinder_gateway_frame((const uint8_t*)frame.data(), frame.size());
            gateway_inject(r ? *r : frame);
            vp_log("debug: gwfake: %s queued (%zu bytes%s)", cinder_gateway_event_name((const uint8_t*)frame.data(), frame.size()).c_str(),
                   frame.size(), r ? ", rewritten by Cinder" : "");
        }
    } else if (cmd == "msglogclear") {
        std::string id;
        in >> id;
        std::string f = msglog_clear_history(id, gateway_can_inject());
        if (!f.empty()) gateway_inject(f);
        vp_log("debug: msglogclear %s: %s", id.c_str(), f.empty() ? "no frame" : cinder_gateway_event_name((const uint8_t*)f.data(), f.size()).c_str());
    } else if (cmd == "settings" || cmd == "page") {
        std::string which;
        in >> which;
        int want = which == "cinder" ? 0 : which == "plugins" ? 1 : -1;
        if (!which.empty() && want < 0) { vp_log("debug: %s: unknown page %s", cmd.c_str(), which.c_str()); return; }
        if (want >= 0 && !settings_entry_mac_debug_page(want)) { vp_log("debug: %s: Cinder pages are off", cmd.c_str()); return; }
        if (cmd == "settings") {
            if (!menu_item(NSApp.mainMenu, @",")) vp_log("debug: no menu item with key equivalent ,");
        } else if (want >= 0) {
            native_page_request_redraw();
            vp_log("debug: page %s requested", which.c_str());
        } else {
            int idx = -1;
            long age = -1;
            int p = settings_entry_mac_seen_page(&idx, &age);
            vp_log("debug: settings page %d (%s), drawn %ld ms ago", p, idx == 0 ? "Cinder" : idx == 1 ? "Plugins" : "not Cinder's", age);
        }
    } else if (cmd == "plugsearch") {
        std::string rest;
        std::getline(in, rest);
        if (!rest.empty() && rest[0] == ' ') rest.erase(0, 1);
        native_page_debug_search(rest);
        vp_log("debug: plugsearch \"%s\" queued", rest.c_str());
    } else if (cmd == "plugexpand") {
        std::string name;
        int open = 1;
        in >> name >> open;
        vp_log("debug: plugexpand %s %d: %s", name.c_str(), open, native_page_debug_expand(name, open != 0) ? "ok" : "no such plugin");
    } else if (cmd == "setopt") {
        std::string plugin, key, rest;
        in >> plugin >> key;
        std::getline(in, rest);
        nlohmann::json v = nlohmann::json::parse(rest, nullptr, false);
        if (plugin.empty() || key.empty() || v.is_discarded()) { vp_log("debug: setopt: bad arguments"); return; }
        bool ok = cinder_setting_set(plugin.c_str(), key.c_str(), v);
        native_page_request_redraw();
        vp_log("debug: setopt %s.%s = %s: %s", plugin.c_str(), key.c_str(), v.dump().c_str(), ok ? "saved" : "NOT saved");
    } else if (cmd == "openurl") {
        std::string u;
        in >> u;
        NSURL* url = [NSURL URLWithString:[NSString stringWithUTF8String:u.c_str()]];
        id<NSApplicationDelegate> d = NSApp.delegate;
        if (!url || ![d respondsToSelector:@selector(application:openURLs:)]) {
            vp_log("debug: openurl: %s", url ? "the app delegate takes no URLs" : "bad URL");
            return;
        }
        [d application:NSApp openURLs:@[url]];
        vp_log("debug: openurl %s handed to %s", u.c_str(), class_getName([(id)d class]));
    } else if (!cmd.empty()) {
        vp_log("debug: unknown command %s", cmd.c_str());
    }
}

}  // namespace

void debug_mac_start() {
    const char* on = getenv("CINDER_DEBUG_CMD");
    if (!on || strcmp(on, "1") != 0) return;
    std::string file = (plat::data_dir() / "debug-cmd.txt").string();
    vp_log("debug: on (CINDER_DEBUG_CMD). DON'T SHARE THIS LOG: it can have names and texts now");
    Method m = class_getInstanceMethod([CAMetalLayer class], @selector(nextDrawable));
    if (m) g_next_drawable = method_setImplementation(m, (IMP)&next_drawable);
    plat::start_thread(256 << 10, [file] {
        for (;;) {
            usleep(300 * 1000);
            std::string text;
            if (!plat::read_file(file, text)) continue;
            unlink(file.c_str());
            std::istringstream lines(text);
            std::string line;
            while (std::getline(lines, line)) {
                std::string* l = new std::string(line);
                dispatch_async_f(dispatch_get_main_queue(), l, [](void* p) {
                    std::string* s = (std::string*)p;
                    @autoreleasepool { run(*s); }
                    delete s;
                });
                usleep(150 * 1000);
            }
        }
    });
}
