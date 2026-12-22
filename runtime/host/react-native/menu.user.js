// The menu of a user is in two places on a phone: the "..." of their profile (UserProfileOverflowMenu, a
// popup), and long press on the private chat with them (the sheet of channels).
import { edit, hook, ui } from "./lib/ui.js";
import { between, group, on, popup } from "./lib/menu.js";
import { DM } from "./menu.channel.js";

export default cinder => {
    const places = {
        "modules/user_profile/native/UserProfileOverflowMenu.tsx": (tree, { user, displayProfile, channel }) => {
            const guildId = displayProfile && displayProfile.guildId || channel && channel.guild_id || undefined;
            return user && edit(cinder, tree, ui(cinder).part("ContextMenu"), menu => popup(cinder, { userId: user.id, guildId, profile: true }, menu));
        },
        "modules/channel/native/ChannelLongPressActionSheet.tsx": (tree, { channel }) => {
            const userId = channel && channel.type === DM && Array.isArray(channel.recipients) && channel.recipients[0];
            if (typeof userId !== "string") return undefined;
            return edit(cinder, tree, ui(cinder).part("ActionSheet"), sheet => between(cinder, sheet, group(cinder, { userId })));
        },
    };
    const own = Object.prototype.hasOwnProperty;
    return {
        late: true, on,
        several: true,
        module(exports, { path }) {
            if (!own.call(places, path)) return;
            if (hook(cinder, exports, "default", places[path])) cinder.ready();
        },
    };
};
