// A Vencord settings export (Vencord Settings > Backup & Restore > Export Settings) dropped into
// Cinder's folder as import-vencord.json: read once at startup, then renamed. It is shown on Cinder's
// page like one picked there, and imported only from there (js/cinder/vencordImport.js).
#include "core/import_vencord.h"
#include "core/platform.h"
#include <string>
#include "core/log.h"

void cinder_import_vencord_file(const std::filesystem::path& dir) {
    const std::filesystem::path path = dir / "import-vencord.json";
    std::error_code ec;
    if (!std::filesystem::exists(path, ec)) return;
    std::string text;
    const uintmax_t size = std::filesystem::file_size(path, ec);
    const char* problem = ec ? "unreadable" : size > kVencordFileMax ? "big" : plat::read_file(path, text) ? "" : "unreadable";
    if (*problem) text.clear();
    const bool shown = cinder_js_preview_vencord(text, true, problem);
    if (*problem || !shown) {
        vp_log("import: import-vencord.json left where it is: %s", *problem ? problem : "Cinder's plugins are off");
        return;
    }
    std::filesystem::rename(path, dir / "import-vencord.read.json", ec);
    vp_log("import: import-vencord.json read, waiting for the user%s", ec ? " (could not be renamed)" : "");
}
