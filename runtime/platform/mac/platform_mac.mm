// core/platform.h on macOS (Objective-C++, built with -fobjc-arc).
#include "core/platform.h"
#import <AppKit/AppKit.h>
#import <CoreServices/CoreServices.h>
#import <ImageIO/ImageIO.h>
#include <fcntl.h>
#include <stdlib.h>
#include <pthread.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>
#include <atomic>
#include <cstdio>

#include "core/log.h"
#include "core/no_throw.h"

namespace plat {
namespace {
// Runs block on the main thread and waits for it (AppKit wants its UI calls there). Never while the
// JS lock is held: the main thread waits for that lock when it builds a plugin's menu, and then
// neither would ever go on.
void on_main(void (^block)(void)) {
    if ([NSThread isMainThread]) block();
    else dispatch_sync(dispatch_get_main_queue(), block);
}
}  // namespace

uint64_t now_ms() { return clock_gettime_nsec_np(CLOCK_UPTIME_RAW) / 1000000ull; }

fs::path data_dir() {
    const char* home = getenv("HOME");
    if (!home || !*home) return {};
    fs::path dir = fs::path(home) / "Library" / "Application Support" / "Cinder";
    std::error_code ec;
    fs::create_directories(dir, ec);
    return fs::is_directory(dir, ec) ? dir : fs::path();
}

bool read_file(const fs::path& path, std::string& out) {
    FILE* f = fopen(path.c_str(), "rb");
    if (!f) return false;
    out.clear();
    char buf[8192];
    size_t n;
    while ((n = fread(buf, 1, sizeof buf, f)) > 0) out.append(buf, n);
    const bool ok = !ferror(f);   // else out is only the first part
    fclose(f);
    return ok;
}

bool write_file_atomic(const fs::path& path, const std::string& data, int64_t* mtime) {
    std::string tmp = (path.parent_path() / ".cinder-save-XXXXXX.tmp").string();
    int fd = mkstemps(tmp.data(), 4);
    if (fd < 0) return false;
    size_t at = 0;
    bool ok = fcntl(fd, F_SETFD, FD_CLOEXEC) == 0;
    while (ok && at < data.size()) {
        ssize_t w = write(fd, data.data() + at, data.size() - at);
        if (w <= 0) { ok = false; break; }
        at += (size_t)w;
    }
    ok = ok && fsync(fd) == 0;
    close(fd);
    if (!ok || rename(tmp.c_str(), path.c_str()) != 0) {
        unlink(tmp.c_str());
        return false;
    }
    if (mtime) file_mtime(path, *mtime);
    return true;
}

bool file_mtime(const fs::path& path, int64_t& mtime) {
    struct stat st;
    if (stat(path.c_str(), &st) != 0) return false;
    mtime = (int64_t)st.st_mtimespec.tv_sec * 1000000000ll + st.st_mtimespec.tv_nsec;
    return true;
}

// Off the main thread the text is handed over without waiting (see on_main), and true means that.
bool clipboard_set(const std::string& text) {
    NSString* s = [[NSString alloc] initWithBytes:text.data() length:text.size() encoding:NSUTF8StringEncoding];
    if (!s) return false;
    bool (^put)(void) = ^bool {
        NSPasteboard* pb = [NSPasteboard generalPasteboard];
        [pb clearContents];
        bool ok = [pb setString:s forType:NSPasteboardTypeString];
        if (!ok) vp_log("copy: the clipboard didn't take the text");
        return ok;
    };
    if ([NSThread isMainThread]) return put();
    dispatch_async(dispatch_get_main_queue(), ^{ (void)put(); });
    return true;
}

// NSRunningApplication may be asked on any thread, NSApp only on the main one.
bool app_focused() { return [NSRunningApplication currentApplication].active; }
bool reduced_motion() { return [NSWorkspace sharedWorkspace].accessibilityDisplayShouldReduceMotion; }

// The debug command `pointer 1|0` (debug_mac.mm) pins the answer: synthetic moves leave the real
// pointer wherever it is. -1: ask the window server.
std::atomic<int> g_debug_pointer{-1};

// The main thread's last answer; each question asks it to look again, without waiting (see on_main).
// js/cinder/ui.js asks every 200 ms while something is hovered, so it hears of a pointer that left one
// question later. An older answer says nothing about now: -1.
std::atomic<int> g_pointer_in{-1};
std::atomic<uint64_t> g_pointer_at{0};
std::atomic<bool> g_pointer_asked{false};
constexpr uint64_t kPointerFreshMs = 350;

int pointer_inside() {
    if (int pinned = g_debug_pointer.load(); pinned >= 0) return pinned;
    int last = now_ms() - g_pointer_at.load() <= kPointerFreshMs ? g_pointer_in.load() : -1;
    if (!g_pointer_asked.exchange(true)) {
        dispatch_async(dispatch_get_main_queue(), ^{
            int in = -1;
            if (NSApp) {
                NSPoint p = [NSEvent mouseLocation];
                NSInteger num = [NSWindow windowNumberAtPoint:p belowWindowWithWindowNumber:0];
                in = [NSApp windowWithWindowNumber:num] != nil ? 1 : 0;
            }
            g_pointer_in = in;
            g_pointer_at = now_ms();
            g_pointer_asked = false;
        });
    }
    return last;
}

bool decode_image(const std::string& bytes, uint32_t& w, uint32_t& h, std::string& rgba) {
    if (bytes.empty() || bytes.size() > (64u << 20)) return false;
    CFDataRef data = CFDataCreate(nullptr, (const UInt8*)bytes.data(), (CFIndex)bytes.size());
    if (!data) return false;
    CGImageSourceRef src = CGImageSourceCreateWithData(data, nullptr);
    CFRelease(data);
    if (!src) return false;
    CGImageRef img = CGImageSourceCreateImageAtIndex(src, 0, nullptr);
    CFRelease(src);
    if (!img) return false;
    size_t iw = CGImageGetWidth(img), ih = CGImageGetHeight(img);
    bool ok = false;
    if (iw && ih && iw <= 4096 && ih <= 4096) {
        rgba.assign(iw * ih * 4, '\0');
        CGColorSpaceRef cs = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
        // Core Graphics only draws premultiplied alpha; undone below for straight alpha.
        CGContextRef ctx = CGBitmapContextCreate(rgba.data(), iw, ih, 8, iw * 4, cs,
                                                 kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big);
        CGColorSpaceRelease(cs);
        if (ctx) {
            CGContextSetBlendMode(ctx, kCGBlendModeCopy);
            CGContextDrawImage(ctx, CGRectMake(0, 0, iw, ih), img);
            CGContextRelease(ctx);
            uint8_t* p = (uint8_t*)rgba.data();
            for (size_t i = 0; i < iw * ih; i++, p += 4) {
                uint8_t a = p[3];
                if (a && a != 255)
                    for (int c = 0; c < 3; c++) p[c] = (uint8_t)std::min(255, (p[c] * 255 + a / 2) / a);
            }
            w = (uint32_t)iw; h = (uint32_t)ih; ok = true;
        }
    }
    CGImageRelease(img);
    return ok;
}

void pick_file(const std::string& title, std::function<void(std::string, std::string, std::string)> done) {
    NSString* t = [NSString stringWithUTF8String:title.c_str()] ?: @"Choose a file";
    auto* cb = new std::function<void(std::string, std::string, std::string)>(std::move(done));
    dispatch_async(dispatch_get_main_queue(), ^{
        NSOpenPanel* panel = [NSOpenPanel openPanel];
        panel.canChooseFiles = YES;
        panel.canChooseDirectories = NO;
        panel.allowsMultipleSelection = NO;
        panel.message = t;
        NSModalResponse r = [panel runModal];
        NSURL* url = r == NSModalResponseOK ? panel.URLs.firstObject : nil;
        std::string path = url ? std::string(url.fileSystemRepresentation) : std::string();
        // Reading may take a while: off the main thread.
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
            std::string name, error, bytes;
            if (!path.empty()) {
                name = fs::path(path).filename().string();
                struct stat st;
                if (stat(path.c_str(), &st) != 0) error = "could not open the file";
                else if (st.st_size > (500ll << 20)) error = "the file is larger than 500 MB";
                else if (!read_file(path, bytes)) error = "could not read the file";
                if (!error.empty()) bytes.clear();
            }
            (*cb)(std::move(name), std::move(error), std::move(bytes));
            delete cb;
        });
    });
}

void save_file(const std::string& title, const std::string& name, std::string bytes, std::function<void(bool, std::string)> done) {
    auto data = std::make_shared<std::string>(std::move(bytes));
    auto cb = std::make_shared<std::function<void(bool, std::string)>>(std::move(done));
    dispatch_async(dispatch_get_main_queue(), ^{
        NSSavePanel* panel = [NSSavePanel savePanel];
        panel.message = [NSString stringWithUTF8String:title.c_str()] ?: @"Save a file";
        panel.nameFieldStringValue = [NSString stringWithUTF8String:name.c_str()] ?: @"file";
        NSModalResponse r = [panel runModal];
        std::string path = r == NSModalResponseOK && panel.URL ? std::string(panel.URL.fileSystemRepresentation) : std::string();
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
            const bool saved = !path.empty() && write_file_atomic(path, *data);
            (*cb)(saved, path.empty() || saved ? "" : "could not write the file");
        });
    });
}

void watch_folder(const fs::path& folder, std::function<void(bool over)> changed) {
    @autoreleasepool {
        NSString* path = [NSString stringWithUTF8String:folder.c_str()];
        auto* fn = new std::function<void(bool)>(std::move(changed));   // (as long as Discord runs)
        if (!path) return (*fn)(true);
        FSEventStreamContext context{0, fn, nullptr, nullptr, nullptr};
        FSEventStreamRef stream = FSEventStreamCreate(nullptr, [](ConstFSEventStreamRef, void* info, size_t, void*, const FSEventStreamEventFlags*, const FSEventStreamEventId*) {
            (*(std::function<void(bool)>*)info)(false);   // (a folder that comes back under this name is watched again by itself)
        }, &context, (__bridge CFArrayRef)@[path], kFSEventStreamEventIdSinceNow, 0.1, kFSEventStreamCreateFlagFileEvents);
        if (!stream) return (*fn)(true);
        FSEventStreamSetDispatchQueue(stream, dispatch_get_global_queue(QOS_CLASS_UTILITY, 0));
        if (!FSEventStreamStart(stream)) { FSEventStreamInvalidate(stream); FSEventStreamRelease(stream); (*fn)(true); }
    }
}

void start_thread(size_t stack, std::function<void()> fn) {
    auto* f = new std::function<void()>(std::move(fn));
    pthread_attr_t attr;
    pthread_attr_init(&attr);
    pthread_attr_setstacksize(&attr, stack < (512u << 10) ? (512u << 10) : (stack + 16383) & ~(size_t)16383);
    pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
    pthread_t t;
    if (pthread_create(&t, &attr, [](void* p) -> void* {
            auto* f = (std::function<void()>*)p;
            cinder_no_throw("thread", *f);
            delete f;
            return nullptr;
        }, f) != 0)
        delete f;
    pthread_attr_destroy(&attr);
}

bool open_url(const std::string& url) {
    NSString* s = [[NSString alloc] initWithBytes:url.data() length:url.size() encoding:NSUTF8StringEncoding];
    NSURL* u = s ? [NSURL URLWithString:s] : nil;
    if (!u || !([u.scheme isEqualToString:@"https"] || [u.scheme isEqualToString:@"http"])) return false;
    __block bool ok = false;
    on_main(^{ ok = [[NSWorkspace sharedWorkspace] openURL:u]; });
    return ok;
}
}  // namespace plat
