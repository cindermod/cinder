// Prints what the built-in plugins said of themselves when they were loaded, for test/js_bytecode_test.sh, which
// compares a run from bytecode with one from the source. A user plugin adds where an error in Cinder's own
// JavaScript was thrown, so the places in error texts are compared too.
#include "core/js.h"
#include "core/plugins.h"
#include "core/settings.h"
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <unistd.h>

int main(int argc, char** argv) {
    if (argc < 2) return 2;
    const std::filesystem::path dir = argv[1];
    std::filesystem::create_directories(dir / "userplugins");
    std::ofstream(dir / "userplugins" / "where.js") << R"(import definePlugin from "@utils/types";
import { findByProps } from "@webpack";
let stack = "";
try { definePlugin(null); } catch (e) { stack = e.stack; }
export default definePlugin({ name: "Where", description: "thrown at " + stack, authors: [] });)";
    std::ofstream(dir / "settings.json") << "{}";
    cinder_settings_init(dir / "settings.json");
    if (!cinder_js_init(dir / "userplugins")) return 1;
    for (const PluginDef& p : cinder_plugins()) {
        printf("%s | %s | %d | %s |", p.name, p.description, p.enabledByDefault, p.off ? p.off : "");
        for (const PluginOption& o : p.options) printf(" %s=%s", o.key, o.def.dump().c_str());
        printf("\n");
    }
    fflush(stdout);
    _exit(0);
}
