// The text in Discord's message box (lib/composer.js). See features/composer.text.js.
import { box, onBox, placeBox, textIn } from "./lib/composer.js";

export default cinder => {
    let watching = false, channel, last, mention;
    // <@1> as Discord's own menus and suggestions write it into the box: "@name". Discord makes the mention of it
    // when it sends. Somebody it doesn't know stays as they are.
    const readable = text => text.replace(/<@!?(\d+)>/g, (raw, id) => {
        const users = cinder.value(cinder.find("stores/UserStore.tsx"), "default"), user = users && users.getUser(id);
        // Its function for that loads with its first suggestions. Names with a number are from before 2023.
        const plain = u => u.username ? `@${u.username}${u.discriminator && u.discriminator !== "0" ? `#${u.discriminator}` : ""}` : undefined;
        try { return user && (mention ? mention("@", user) : plain(user)) || raw; } catch (e) { return raw; }
    });
    function look() {
        const b = box(), id = b ? b.channelId : null;
        if (id !== channel) { channel = id; last = undefined; cinder.post("box", id); }
        if (!b || !watching) return;
        const text = textIn(b);
        if (text !== last) { last = text; cinder.post("text", id, text); }
    }
    onBox(look);
    return {
        late: true,   // with the first chat that opens
        several: true,
        module(exports, { path }) {
            if (cinder.own(exports, "getMentionTextWithUser")) mention = cinder.value(exports, "getMentionTextWithUser");
            if (placeBox(cinder, exports, path)) cinder.ready();
        },
        on: {
            watch() { watching = true; look(); },
            // Where the cursor is.
            append(text) { const b = box(); if (b) b.ref.current.insertText(readable(text)); },
            replace(expected, text) { const b = box(); if (b && textIn(b) === expected) b.ref.current.setText(text); },
        },
    };
};
