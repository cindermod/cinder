// The text in Discord's message box (lib/composer.js). See features/composer.text.js.
import { box, onBox, placeBox, textIn } from "./lib/composer.js";

export default cinder => {
    let watching = false, channel, last;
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
        module(exports, { path }) { if (placeBox(cinder, exports, path)) cinder.ready(); },
        on: {
            watch() { watching = true; look(); },
            // Where the cursor is.
            append(text) { const b = box(); if (b) b.ref.current.insertText(text); },
            replace(expected, text) { const b = box(); if (b && textIn(b) === expected) b.ref.current.setText(text); },
        },
    };
};
