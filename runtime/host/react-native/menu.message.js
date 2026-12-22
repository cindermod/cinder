// Long press on a message: LongPressMessageActionSheet({ message, channel, ... }) returns an ActionSheet with
// groups of ActionSheetRow. The entries are a group of their own, above the one with Delete and Report.
// Plugins can hide some of Discord's rows (MessageLogger, for a deleted message).
// Discord loads the sheet when it is first opened.
import { edit, hook, ui } from "./lib/ui.js";
import { logged } from "./lib/logged.js";
import { hiding, on } from "./lib/menu.js";
import { messageOf } from "./lib/message.js";

// The runtime's ids (cinder.js STOCK_MESSAGE_GROUPS), and the keys of the labels Discord has for them, from
// longPressMessageOptionHandler in LongPressMessageActionSheetUtils. Two: one for each state of the row.
export const ROWS = {
    reply: ["5IEsGx"], forward: ["I3ltXO"], thread: ["rBIGBL"], edit: ["fsBWmS"], delete: ["xwMqD7"],
    pin: ["CvQ18w", "Bse+F/"], bookmark: ["tpxJto", "SvXS1Z"], reminder: ["mJ3P0N", "vrbqs1"], "mark-unread": ["RpE9k7"], apps: ["PHjkRE"],
    "copy-text": ["JrGD7E"], "copy-link": ["Xrt5Po"], publish: ["MFGE51"], reactions: ["gHp0C4"], "remove-reactions": ["ZbtGBm"],
    "end-poll-early": ["grdwwt"], "view-interaction-info": ["Rjezbz"],
    // Every other row of the sheet. They are never hidden (cinder.js mayHideRow, and no plugin can name them), but
    // a language may give one of them the label of a row above.
    report: ["+78Pfm", "n5EBAJ", "1D+vqy"], "copy-id": ["zBoHlf"], other: ["39d0Wj", "Y8ujqr", "kFwAsa", "5911Lb", "lfIHs4", "g33r/P", "k5WiPf", "+TSRGD", "P8tvKG", "cduTBL",
        "lE/PG3", "2km5Gf", "S/xNKV", "JVuuz3", "vbAEaA", "92CPQ+", "8xHmxo", "ZH7P2h", "4sxKOb", "wUIMqa"],
};

export default cinder => ({
    late: true, on,
    module(exports, { path }) {
        if (path !== "modules/messages/native/long_press/LongPressMessageActionSheet.tsx") return;
        const hooked = hook(cinder, exports, "default", (tree, { message, channel }) => {
            // A message that is still being sent, or wasn't, has no id of Discord's yet.
            if (!message || message.state === "SENDING" || message.state === "SEND_FAILED") return undefined;
            return edit(cinder, tree, ui(cinder).part("ActionSheet"), sheet => hiding(cinder, Object.assign(messageOf(cinder, message, channel), logged.of(message.id)), sheet, ROWS));
        });
        if (hooked) cinder.ready(); else cinder.missing();
    },
});
