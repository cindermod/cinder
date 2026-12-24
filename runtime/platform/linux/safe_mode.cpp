// CINDER_SAFE_MODE, from the launcher (core/safe_mode.h).
#include "core/safe_mode.h"
#include <cstdlib>
#include <cstring>
#include "core/broken.h"
#include "core/plugins.h"
#include "core/settings.h"

void cinder_safe_mode_begin() {
    const char* v = getenv("CINDER_SAFE_MODE");
    if (!v) return;
    const SafeMode mode = !*v || !strcmp(v, "0") ? SafeMode::Off : !strcmp(v, "crashed") ? SafeMode::Crashed : SafeMode::Asked;
    unsetenv("CINDER_SAFE_MODE");
    if (mode == SafeMode::Off) return;
    g_safe_mode = mode;
    cinder_plugin_block_rest(cinder_broken_needed_plugin);
    cinder_native_patches_skip(cinder_plugin_blocked);
}
