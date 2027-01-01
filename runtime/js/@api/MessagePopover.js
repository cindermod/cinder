/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/api/MessagePopover.tsx. Buttons in the bar over the message under the mouse, after the quick reactions.
// On Phoenix they are drawn by Cinder's slot "message-popover:<id>" (ui/message_popover.cpp). The native side says which
// messages have the bar (Cinder.messagePopoverShown): Phoenix draws several in one frame. Only their buttons are built, a
// moment after the bar. Discord's own buttons are on the left of ours and the bar's right edge is fixed, so the place of
// ours is always equally wide, from the bar's first frame on: a click meant for a button must not land on a reaction.
import { addSlotProvider, removeSlotProvider, owned } from "cinder/ui";
import { onAccountsChange } from "cinder/accounts";
import { ChannelStore, MessageStore, accountCertain, channelsOnScreen, currentLogin, onLoginLost } from "cinder/stores";
import { Settings } from "@api/Settings";
import { Tooltip } from "@webpack/common";

const C = globalThis.__cinder;
const N = globalThis.__native;

export const MessagePopoverButtonMap = new Map();   // id -> { render, icon }

// Each button is made, and its handlers run, under the owner that added it (js/cinder.js "owners").
export const addMessagePopoverButton = (id, render, icon) => {
    MessagePopoverButtonMap.set(id, { render: C.claim(render), icon });
    sync();
};
export const removeMessagePopoverButton = id => { if (MessagePopoverButtonMap.delete(id)) sync(); };

// Cinder: whether these buttons can be drawn here. Where not, a plugin offers the same in the message's menu.
export const messagePopoverWorks = () => N.messagePopoverWant?.() === true;

const SIZE = 28, ICON = 20;   // as Phoenix's own buttons of this bar

function PopoverButton({ item }) {
    const Icon = item.icon;
    return C.h(Tooltip, { text: item.label }, tp => ({
        type: "div",
        props: {
            hoverBackground: "var(--background-modifier-hover, #3f4147)",
            "aria-label": item.label,
            style: {
                display: "flex", alignItems: "center", justifyContent: "center", width: SIZE, height: SIZE, borderRadius: 4,
                color: "var(--interactive-normal, #b5bac1)",
            },
            onMouseEnter: tp.onMouseEnter,
            onMouseLeave: tp.onMouseLeave,
            onClick: e => { tp.onClick(); item.onClick?.(e); },
            onContextMenu: e => { tp.onContextMenu(); item.onContextMenu?.(e); },
            children: C.h(Icon, { width: ICON, height: ICON, className: "icon" }),
        },
    }));
}

function enabled(id) {
    try { return Settings.uiElements?.messagePopoverButtons?.[id]?.enabled !== false; } catch { return true; }
}

const find = id => {
    for (const channel of channelsOnScreen()) {
        const message = MessageStore.getMessage(channel, id);
        if (message) return message;
    }
};

// The messages whose bar Phoenix builds, as ui/message_popover.cpp says: it names each once, and says when one is gone. So
// nothing here may drop one, or its buttons stay away. What belongs to another login is made anew instead (renew): a
// click can arrive after the message or the account it was for is gone.
const shown = new Map();   // id -> { login, revision }
let on = false, revision = 0;
const renew = (id, login) => { const at = { login, revision: ++revision }; shown.set(id, at); return at; };
const forget = C.unowned(() => {
    if (!shown.size) return;
    for (const id of [...shown.keys()]) renew(id);
    C.uiSchedule?.(true);
});
onAccountsChange(forget);
onLoginLost(forget);
C.messagePopoverShown = id => {
    if (shown.has(String(id))) return;
    renew(String(id), currentLogin());
    C.uiSchedule?.(true);
};
C.messagePopoverGone = id => { if (shown.delete(String(id))) C.uiSchedule?.(); };

// Vencord's own way in: the buttons for a message, as elements.
export function _buildPopoverElements(_Component, message) {
    const channel = message && ChannelStore.getChannel(message.channel_id), out = [];
    if (!channel) return out;
    const at = shown.get(message.id);
    for (const [id, entry] of MessagePopoverButtonMap) {
        if (!enabled(id)) continue;
        try {
            const item = C.callOwned(entry.render, undefined, message);
            if (!item) continue;
            const target = {
                revision: at?.revision,
                current: () => shown.get(message.id) === at && accountCertain() && at?.login === currentLogin()
                    && MessagePopoverButtonMap.get(id) === entry && enabled(id) && !!find(message.id),
            };
            const tree = C.h(PopoverButton, { key: item.key ?? id, item: { ...item, icon: item.icon ?? entry.icon, message, channel } });
            out.push(owned(tree, C.ownerOf(entry.render), at ? target : undefined));
        } catch (e) { C.report?.(`${id} message button`, e); }
    }
    return out;
}

// The bar's own provider: no plugin's, even when the first button is added from one's start(). What it returns leads to a
// frame, so nothing in it may ask for another run.
const provide = C.unowned(function provide() {
    const login = accountCertain() ? currentLogin() : null;
    for (const [id, at] of login ? [...shown] : []) if (at.login !== login) renew(id, login);
    const out = new Map(), width = SIZE * [...MessagePopoverButtonMap.keys()].filter(enabled).length;
    if (!width) return out;
    const place = children => () => ({ type: "div", props: { style: { display: "flex", justifyContent: "flex-end", flexShrink: 0, width, height: SIZE }, children } });
    out.set("message-popover-place", place([]));   // for a bar whose buttons aren't there yet
    for (const id of shown.keys()) {
        const message = login ? find(id) : null;
        const buttons = message ? _buildPopoverElements(PopoverButton, message) : [];
        if (buttons.length) out.set(`message-popover:${id}`, place(buttons));
    }
    return out;
});

// The events that can change a button: about messages, about who may do what, and what a plugin with a button handles itself.
let handled = new Set();
const changes = type => shown.size > 0 && (handled.has(type) || /^(MESSAGE|CHANNEL|THREAD|GUILD_ROLE|GUILD_MEMBER_UPDATE)/.test(type));

function sync() {
    const owners = new Set([...MessagePopoverButtonMap.values()].map(b => C.ownerOf(b.render)));
    handled = new Set([...C.plugins ?? []].filter(p => owners.has(p.name)).flatMap(p => Object.keys(p.flux ?? {})));
    const want = MessagePopoverButtonMap.size > 0;
    if (want === on) { C.uiSchedule?.(); return; }
    on = want;
    if (on) addSlotProvider(provide, changes); else { removeSlotProvider(provide); shown.clear(); }
    N.messagePopoverWant?.(on);
}

C.removed?.add(name => { for (const [id, b] of [...MessagePopoverButtonMap]) if (C.isOf(b.render, name)) removeMessagePopoverButton(id); });

// definePlugin({ messagePopoverButton: { icon, render } }), as Vencord's PluginManager wires it.
C.pluginHooks.add({
    start(p) { if (typeof p.messagePopoverButton?.render === "function") addMessagePopoverButton(p.name, p.messagePopoverButton.render, p.messagePopoverButton.icon); },
    stop(p) { if (p.messagePopoverButton) removeMessagePopoverButton(p.name); },
});
