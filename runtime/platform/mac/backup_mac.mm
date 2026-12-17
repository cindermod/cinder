// The Cinder page's folder buttons and Backup & Restore on macOS (ui/native_page.cpp's Windows code
// uses ShellExecute and IFileDialog). Folders open in Finder; the file panels are AppKit's, run on
// the main queue after the click has been handled (as plat::pick_file does).
#include "platform/mac/native_page_mac.h"
#include "core/platform.h"
#include "json.hpp"
#import <AppKit/AppKit.h>
#include <atomic>
#include <ctime>
#include <filesystem>
#include <mutex>
#include <string>

void vp_log(const char* fmt, ...);
int cinder_import_vencord(const std::string& text);   // core/import_vencord.cpp
void native_page_request_redraw();

namespace {
namespace fs = std::filesystem;
std::mutex g_mu;
std::string g_status;
std::atomic<bool> g_busy{false};

void set_status(const std::string& s) {
    { std::lock_guard<std::mutex> lk(g_mu); g_status = s; }
    vp_log("backup: %s", s.c_str());
    native_page_request_redraw();
}

// The export: Vencord's backup shape ({"settings": {...}}) plus "cinder": 1.
void write_export(const std::string& file) {
    std::string text;
    nlohmann::json cur = plat::read_file(plat::data_dir() / "settings.json", text)
                             ? nlohmann::json::parse(text, nullptr, false) : nlohmann::json();
    if (!cur.is_object()) cur = nlohmann::json::object();
    nlohmann::json out = {{"cinder", 1}, {"settings", cur}};
    set_status(plat::write_file_atomic(file, out.dump(4)) ? "Settings exported." : "Could not write the file.");
}

// A Cinder backup replaces settings.json (re-read on change); a Vencord backup goes through the
// importer (same-name plugins get its settings).
void read_import(const std::string& text, bool ok) {
    nlohmann::json d = nlohmann::json::parse(text, nullptr, false);
    if (!ok || !d.is_object()) {
        set_status("That file is not a settings backup.");
    } else if (d.contains("cinder") && d.contains("settings") && d["settings"].is_object() && d["settings"].contains("plugins")) {
        set_status(plat::write_file_atomic(plat::data_dir() / "settings.json", d["settings"].dump(4)) ? "Settings imported."
                                                                                                        : "Could not write settings.json.");
    } else {
        int n = cinder_import_vencord(text);
        set_status(n < 0 ? "That file is not a Cinder or Vencord settings backup."
                         : "Vencord settings imported into " + std::to_string(n) + " plugin(s).");
    }
}
}  // namespace

void mac_open_dir(int which) {
    fs::path dir = plat::data_dir();
    if (dir.empty()) return;
    if (which == 1) dir /= "userplugins";
    std::error_code ec;
    fs::create_directories(dir, ec);
    std::string p = dir.string();
    dispatch_async(dispatch_get_main_queue(), ^{
        NSURL* url = [NSURL fileURLWithPath:[NSString stringWithUTF8String:p.c_str()] isDirectory:YES];
        BOOL ok = url && [[NSWorkspace sharedWorkspace] openURL:url];
        vp_log("cinder page: open folder %s: %s", p.c_str(), ok ? "ok" : "failed");
    });
}

void mac_backup_start(bool do_export) {
    bool expect = false;
    vp_log("backup: %s clicked", do_export ? "export" : "import");
    if (!g_busy.compare_exchange_strong(expect, true)) return;
    if (!do_export) {
        plat::pick_file("Import Cinder or Vencord settings", [](std::string name, std::string error, std::string bytes) {
            if (!name.empty()) read_import(bytes, error.empty());
            g_busy = false;
        });
        return;
    }
    time_t now = time(nullptr);
    char def[64];
    strftime(def, sizeof def, "cinder-settings-backup-%Y-%m-%d.json", localtime(&now));
    std::string name = def;
    dispatch_async(dispatch_get_main_queue(), ^{
        NSSavePanel* panel = [NSSavePanel savePanel];
        panel.message = @"Export Cinder settings";
        panel.nameFieldStringValue = [NSString stringWithUTF8String:name.c_str()];
        panel.allowedFileTypes = @[ @"json" ];
        NSModalResponse r = [panel runModal];
        std::string path = r == NSModalResponseOK && panel.URL ? std::string(panel.URL.fileSystemRepresentation) : std::string();
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
            if (!path.empty()) write_export(path);
            g_busy = false;
        });
    });
}

std::string mac_backup_status() {
    std::lock_guard<std::mutex> lk(g_mu);
    return g_status;
}

// For the test build's debug commands (platform/mac/debug_mac.mm): the same export and import
// without the panels.
void mac_backup_export_to(const std::string& file) { write_export(file); }
void mac_backup_import_from(const std::string& file) {
    std::string text;
    bool ok = plat::read_file(file, text);
    read_import(text, ok);
}
