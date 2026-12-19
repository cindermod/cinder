// ColorSighted: Phoenix's avatar status badges draw idle, dnd, offline and streaming from its
// embedded icons mana/status-{idle,dnd,offline,streaming}.svg (in the avatar renderer,
// 0xa839220 on 2.0.101989), each in the status colour. While the plugin is on, each loads as
// mana/status-online.svg, the plain circle, as Vencord swaps the masks for Masks.STATUS_ONLINE.
// All five are in the same bundle (mana/). The overrides go in before Phoenix's first frame when
// the plugin is on at that point (core/asset_overrides.h), so turning it on or off shows after a
// restart, as Vencord's patches do.
#include "core/asset_overrides.h"
#include "core/log.h"
#include "core/plugins.h"

namespace {

void start() {
    if (!asset_overrides_active()) vp_log("ColorSighted: status icons unchanged (asset overrides off on this build)");
}

}  // namespace

static AssetOverride idle{"ColorSighted", "mana/status-idle.svg", "mana/status-online.svg"};
static AssetOverride dnd{"ColorSighted", "mana/status-dnd.svg", "mana/status-online.svg"};
static AssetOverride offline{"ColorSighted", "mana/status-offline.svg", "mana/status-online.svg"};
static AssetOverride streaming{"ColorSighted", "mana/status-streaming.svg", "mana/status-online.svg"};

// The plugin itself (definition) is index.ts; this is its native side. Portable: paths of
// Phoenix's own assets, looked up through the map's asset_embedded_get.
static NativePatch reg{"ColorSighted", start, true};
