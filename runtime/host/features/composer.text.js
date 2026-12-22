// The text in the message box on screen.
//
// To the client:   watch()                   from now on, say what is typed. Not before a plugin has asked for it.
//                  append(text)              adds text where the cursor is
//                  replace(expected, text)   only if the box still has the expected text
// From the client: box(channelId)            another box is on screen; null: none
//                  text(channelId, text)     what is in it, after watch() and whenever it changed
export default host => {
    let box = null, watching = false;
    const changed = () => { host.cinder("draftChanged"); };
    function text() {
        if (!watching || host.state() !== "yes") { watching = true; host.send("watch"); }   // also says why it can't
        // A box of another channel than the one that is open says nothing about this one.
        const open = globalThis.__cinder.selectedChannel?.();
        return box && (!open || String(open) === box.channelId) ? box.text : "";
    }
    return {
        native: {
            draftText: text,
            appendDraftText: more => (!!box || host.state() !== "yes") && host.send("append", String(more)),
            replaceDraftText: (expected, now) => text() === String(expected) && !!box && host.send("replace", String(expected), String(now)),
        },
        from: {
            box(channelId) { box = channelId ? { channelId, text: "" } : null; changed(); },
            text(channelId, now) { if (box?.channelId === channelId) { box.text = now; changed(); } },
        },
        connected() { if (watching) host.send("watch"); },
        disconnected() { box = null; },
    };
};
