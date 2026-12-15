// Vencord: src/api/MessageAccessories.tsx. Elements under a message (below its text and
// attachments), e.g. Translate's translation or MessageLinkEmbeds' embeds.
// On Phoenix they are drawn by Cinder's UI slots (cinder/ui.js, ui/ui_inject.cpp): every message
// row has a slot "message:<id>", filled for the messages of the open channel. They line up with
// the message text, as Discord's do.
import { addSlotProvider, removeSlotProvider } from "cinder/ui";
import { ChannelStore, MessageStore, SelectedChannelStore } from "cinder/stores";

export const accessories = new Map();   // identifier -> { render, position }

const MESSAGES = 80;      // the open channel's newest messages get accessories
const TEXT_INSET = 72;    // a message's text starts this far from the row's left edge

export function addMessageAccessory(identifier, render, position) {
    accessories.set(identifier, { render, position });
    sync();
}

export function removeMessageAccessory(identifier) {
    accessories.delete(identifier);
    sync();
}

// Vencord's patch hook; Cinder renders through the slot provider below.
export function _modifyAccessories(elements, props) {
    for (const [key, accessory] of sorted()) {
        try { elements.push(accessory.render(props)); } catch (e) { globalThis.__cinder.report?.(`${key} message accessory`, e); }
    }
    return elements;
}

function sorted() {
    return [...accessories.entries()].sort(([, a], [, b]) => (a.position ?? Infinity) - (b.position ?? Infinity));
}

function provide() {
    const out = new Map();
    const channelId = SelectedChannelStore.getChannelId();
    if (!channelId || !accessories.size) return out;
    const channel = ChannelStore.getChannel(channelId);
    const list = MessageStore.getMessages(channelId).toArray().slice(-MESSAGES);
    for (const message of list) {
        const props = { message, channel, compact: false };
        const items = [];
        for (const [key, accessory] of sorted()) {
            try {
                const el = accessory.render(props);
                if (el != null && el !== false) items.push(el);
            } catch (e) { globalThis.__cinder.report?.(`${key} message accessory`, e); }
        }
        if (!items.length) continue;
        out.set(`message:${message.id}`, () => ({
            type: "div",
            props: { style: { display: "flex", flexDirection: "column", paddingLeft: TEXT_INSET, paddingRight: 16, paddingBottom: 4, gap: 4 }, children: items },
        }));
    }
    return out;
}

let on = false;
function sync() {
    if (accessories.size && !on) { addSlotProvider(provide); on = true; }
    else if (!accessories.size && on) { removeSlotProvider(provide); on = false; }
    else globalThis.__cinder.uiSchedule?.();
}

// definePlugin({ renderMessageAccessory(props) {...} }), as Vencord's PluginManager wires it.
globalThis.__cinder.pluginHooks.add({
    start(p) { if (typeof p.renderMessageAccessory === "function") addMessageAccessory(p.name, props => p.renderMessageAccessory(props), 4); },
    stop(p) { if (typeof p.renderMessageAccessory === "function") removeMessageAccessory(p.name); },
});
