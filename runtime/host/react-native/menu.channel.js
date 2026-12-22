// Long press on a channel, a category, a thread, a forum post or a group. Each sheet gets { channelId } and
// draws a second component with the channel itself, except the one of a forum post: { thread }.
// Private chats with one person have the same sheet; their entries are those of a user (menu.user.js).
import { edit, hook, ui } from "./lib/ui.js";
import { between, group, on } from "./lib/menu.js";

const SHEETS = new Set([
    "modules/channel/native/ChannelLongPressActionSheet.tsx",
    "modules/threads/native/components/ThreadLongPressActionSheet.tsx",
    "modules/action_sheet/native/components/LongPressForumPostActionSheet.tsx",
]);
export const DM = 1, GROUP = 3, THREADS = new Set([10, 11, 12]);

export default cinder => ({
    late: true, on,
    several: true,
    module(exports, { path }) {
        if (!SHEETS.has(path)) return;
        const hooked = hook(cinder, exports, "default", (tree, { channel, thread }) => {
            channel = channel || thread;
            if (!channel || channel.type === DM) return undefined;
            const target = { channelId: channel.id, kind: channel.type === GROUP ? "group" : THREADS.has(channel.type) ? "thread" : "channel" };
            return edit(cinder, tree, ui(cinder).part("ActionSheet"), sheet => between(cinder, sheet, group(cinder, target)));
        });
        if (hooked) cinder.ready();
    },
});
