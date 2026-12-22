// A Vencord settings export (Vencord Settings > Backup & Restore > Export Settings) dropped into
// Cinder's folder as import-vencord.json: read once at startup, then renamed. It is shown on Cinder's
// page like one picked there, and imported only from there (js/cinder/vencordImport.js).
#include "core/platform.h"
#include <string>
#include "core/log.h"

bool cinder_js_preview_vencord(const std::string& text, bool from_file);   // core/js.cpp

void cinder_import_vencord_file(const std::filesystem::path& dir) {
    const std::filesystem::path path = dir / "import-vencord.json";
    std::error_code ec;
    if (!std::filesystem::exists(path, ec)) return;
    std::string text;
    if (!plat::read_file(path, text) || !cinder_js_preview_vencord(text, true)) {
        vp_log("import: import-vencord.json could not be read, left where it is");
        return;
    }
    std::filesystem::rename(path, dir / "import-vencord.read.json", ec);
    vp_log("import: import-vencord.json read, waiting for the user%s", ec ? " (could not be renamed)" : "");
}
