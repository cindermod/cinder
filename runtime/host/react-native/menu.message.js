// Long press on a message: LongPressMessageActionSheet({ message, channel, ... }) returns an ActionSheet with
// groups of ActionSheetRow. The entries are a group of their own, above the one with Delete and Report.
// Discord loads the sheet when it is first opened.
import { edit, hook, ui } from "./lib/ui.js";
import { between, group } from "./lib/menu.js";
import { messageOf } from "./lib/message.js";

export default cinder => ({
    late: true,
    module(exports, { path }) {
        if (path !== "modules/messages/native/long_press/LongPressMessageActionSheet.tsx") return;
        const hooked = hook(cinder, exports, "default", (tree, { message, channel }) => {
            // A message that is still being sent, or wasn't, has no id of Discord's yet.
            if (!message || message.state === "SENDING" || message.state === "SEND_FAILED") return undefined;
            return edit(cinder, tree, ui(cinder).part("ActionSheet"), sheet => between(cinder, sheet, group(cinder, messageOf(message, channel))));
        });
        if (hooked) cinder.ready(); else cinder.missing();
    },
});
