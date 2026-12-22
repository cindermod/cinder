// The sheet of an emoji: long press in the picker, or a tap on one in a message. MessageEmojiActionSheet({
// emojiNode }) draws a BottomSheet around a View.
import { edit, hook, ui } from "./lib/ui.js";
import { group, on } from "./lib/menu.js";

export default cinder => ({
    late: true, on,
    module(exports, { path }) {
        if (path !== "modules/messages/native/emoji/MessageEmojiActionSheet.tsx") return;
        const hooked = hook(cinder, exports, "default", (tree, { emojiNode }) => {
            const { part, RN, React } = ui(cinder);
            return emojiNode && edit(cinder, tree, part("BottomSheet"), sheet => edit(cinder, sheet.props.children, RN.View, view => {
                // A standard emoji has no id.
                const target = { emojiId: emojiNode.id || "0", animated: /\.gif\b|animated=true/.test(emojiNode.src || "") };
                return React.cloneElement(sheet, null, React.cloneElement(view, null, view.props.children, group(cinder, target)));
            }));
        });
        if (hooked) cinder.ready(); else cinder.missing();
    },
});
