// A message that is only the link of a picture shows the picture alone. parseMessageMarkup(message, content,
// hideLink, ...) makes the text of a message, and keeps it for the message object it was given: with the choice
// it gets another object, so that both kinds are kept apart and a change counts at once.
import { choice } from "./lib/choices.js";

export default cinder => {
    const others = new WeakMap();
    return {
        late: true,
        module(exports, { path }) {
            if (path !== "modules/messages/native/renderer/MarkupParsers.tsx") return;
            const parse = cinder.value(exports, "parseMessageMarkup");
            if (typeof parse !== "function") return cinder.missing();
            cinder.replace(exports, "parseMessageMarkup", function (message, content, hideLink, ...rest) {
                if (!hideLink || choice("messages.imageLink") !== "show" || !message || typeof message !== "object") return parse.apply(this, arguments);
                if (!others.has(message)) others.set(message, Object.create(message));
                return parse.call(this, others.get(message), content, false, ...rest);
            });
            cinder.ready();
        },
    };
};
