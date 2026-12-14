// ForceOwnerCrown: the owner crown next to the guild owner in the member list even when Phoenix
// hides it (checked live: a hoisted Administrator role hides it), as Vencord's. The member list row
// hook lives in ui/member_row.cpp, shared with the MemberListDecorators API; it checks this flag.
#include "core/plugins.h"

const PluginDef& plugin_forceOwnerCrown() {
    static const PluginDef def = {
        .name = "ForceOwnerCrown",
        .description = "Force the owner crown next to usernames even if the server is large.",
        .authors = {"D3SOX", "Nickyux"},
        .options = {},
        .enabledByDefault = false,
        .start = nullptr,
    };
    return def;
}
