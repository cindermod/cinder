// The sheet of a server. Its groups are components of their own, exported by GuildActionSheetActions; the
// entries go below the one with leaving and the settings. The rows of this sheet have no icons.
import { ui } from "./lib/ui.js";
import { group, on } from "./lib/menu.js";

export default cinder => ({
    late: true, on,
    module(exports, { path }) {
        if (path !== "modules/guild_action_sheet/native/components/GuildActionSheetActions.tsx") return;
        // The second is a student hub's.
        for (const name of ["GuildActionSheetSecondaryActions", "GuildActionSheetDirectoryActions"]) {
            const Original = cinder.value(exports, name);
            if (typeof Original !== "function") continue;
            cinder.replace(exports, name, props => {
                const { React, h } = ui(cinder);
                const own = h(Original, props);
                try {
                    return h(React.Fragment, null, own, group(cinder, { guildId: props.guild.id }, { icons: false }));
                } catch (e) { cinder.report("menu-hook"); return own; }
            });
            cinder.ready();
        }
    },
});
