// Cinder's own: a plugin's page in place of a channel's chat. Vencord's plugins patch the component that draws the chat
// (ShowHiddenChannels' lock screen). Here they give the page of a channel, or nothing for one whose chat stays; the first
// plugin with a page for it has the place. The channel's header and the member list stay. A forum's page with its posts is
// a place for one, too.
// Phoenix's part is platform/linux/chat_page.cpp (Linux so far): it says which channels chat panes show (chatChannels),
// and draws the slot "chat:<channel id>" where there is one.
import { addSlotProvider, removeSlotProvider, renderProviderNow, owned } from "cinder/ui";
import { ChannelStore } from "cinder/stores";

const C = globalThis.__cinder;
const N = globalThis.__native;

const pages = new Map();   // id -> page(channel)

const has = () => !!C.host?.has("slot.chat");
const FORUMS = new Set([15, 16]);   // forum, media channel
/** Whether pages show here, or in this channel: a forum has a place of its own. It can change: ask each time. */
export const chatPagesSupported = channel => has() && !!(N.chatPages() & (FORUMS.has(channel?.type) ? 2 : 1));
export function addChatPage(id, page) {
    // Rendered, and its handlers run, under the owner that added it (js/cinder.js "owners").
    pages.set(id, C.claim(page));
    sync();
}
export function removeChatPage(id) {
    pages.delete(id);
    sync();
}

let on = false;
let shown = [];   // the channels chat panes and forums show, the one drawn last first

const pageOf = channel => {
    for (const [id, page] of pages) {
        try {
            const el = C.callOwned(page, undefined, channel);
            if (el != null && typeof el !== "boolean") return owned(el, C.ownerOf(page));
        } catch (e) { C.report?.(`${id} chat page`, e); }
    }
};
// Asked again on every event and once a second, as all slots: a page is drawn from the stores each time.
const provide = C.unowned(() => {
    const out = new Map();
    for (const id of shown) {
        const channel = ChannelStore.getChannel(id);
        if (channel) out.set(`chat:${id}`, () => pageOf(channel));   // (nothing: no page)
    }
    return out;
});

// From Phoenix's UI thread, while it draws a pane with another channel: the slots are set before this returns.
C.chatChannels = ids => {
    shown = String(ids).split(",").filter(Boolean);
    if (on) renderProviderNow(provide);
};

function sync() {
    const want = pages.size > 0 && (on || has());
    if (want === on) { if (on) C.uiSchedule?.(true); return; }
    on = want;
    if (on) addSlotProvider(provide); else { removeSlotProvider(provide); shown = []; }
    N.chatPages(on);
}

C.removed?.add(name => { for (const [id, page] of [...pages]) if (C.isOf(page, name)) removeChatPage(id); });

// definePlugin({ chatPage(channel) {...} })
C.pluginHooks.add({
    start(p) { if (typeof p.chatPage === "function") addChatPage(p.name, channel => p.chatPage(channel)); },
    stop(p) { if (typeof p.chatPage === "function") removeChatPage(p.name); },
});
