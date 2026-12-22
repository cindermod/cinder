// Discord counts a message's characters, but only shows how many are left when it gets close to the limit.
// Until then this writes "123/2000" in the same place. From there on it is Discord's own number.
import { choice } from "./lib/choices.js";
import { ui } from "./lib/ui.js";

export default cinder => ({
    late: true,
    module(exports, { path }) {
        if (path !== "modules/chat_input/native/accessories/ChatInputCharCounter.tsx") return;
        const Counter = cinder.value(exports, "default");
        if (!Counter) return cinder.missing();
        // The message box tells the counter each new length through ref: { onMessageLengthChanged(length) }.
        cinder.replace(exports, "default", function ChatInputCharCounter(props) {
            const { React, h, part } = ui(cinder);
            const [length, setLength] = React.useState(0), inner = React.useRef(null);
            React.useImperativeHandle(props.ref, () => ({
                onMessageLengthChanged(now) {
                    if (inner.current) inner.current.onMessageLengthChanged(now);
                    setLength(now);
                },
            }), []);
            // Always in the same place of the tree, or it would start over and forget the length.
            const show = own => h(React.Fragment, null, h(Counter, Object.assign({}, props, { key: "theirs", ref: inner })), own);
            const limitOf = cinder.value(cinder.find("modules/messages/useMessageMaxLength.tsx"), "getMaxMessageLength"), Text = part("Text");
            if (choice("composer.counter") !== "always" || !length || !limitOf || !Text) return show(null);
            let limit;
            try { limit = limitOf(); } catch (e) { cinder.report("counter"); }
            if (!limit || length >= limit - limit / 10) return show(null);
            return show(h(Text, { key: "CINDER", variant: "footnote/semibold", color: "text-muted", lineClamp: 1, style: props.style }, `${length}/${limit}`));
        });
        cinder.ready();
    },
});
