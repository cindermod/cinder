/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/api/ChatButtons.tsx. Buttons in the chat bar, left of Phoenix's own (gift, GIF,
// sticker, emoji, apps), where Vencord unshifts them.
// On Phoenix they are drawn by Cinder's UI slot "chatbar-buttons" (cinder/ui.js,
// ui/ui_inject.cpp), which only the main message box has (not the edit box), so isMainChat and
// isAnyChat are always true. ChatBarButton's tooltip shows above the button on hover.
// The bar is drawn again after a click, a state change (useState) and on any change.
import { addSlotProvider, addSlotRenderer, removeSlotProvider, removeSlotRenderer, owned } from "cinder/ui";
import { onAccountsChange } from "cinder/accounts";
import { ChannelStore, DraftStore, DraftType, PermissionStore, accountCertain, channelsOnScreen, currentLogin, onLoginLost, shownChannelId } from "cinder/stores";
import { Settings } from "@api/Settings";
import { Tooltip } from "@webpack/common";

const C = globalThis.__cinder;

export const ChatBarButtonMap = new Map();   // id -> { render, icon }

// Each button renders, and its handlers run, under the owner that added it (js/cinder.js "owners").
// Drawn as a component of its own, so that its hooks (useState, useEffect) keep their state between
// redraws. The number in its name: a button added again starts afresh.
let nextButton = 0;
export const addChatBarButton = (id, render, icon) => {
    const component = props => render(props);
    component.displayName = `ChatBarButton:${id}:${++nextButton}`;
    ChatBarButtonMap.set(id, { render: C.claim(render), icon, component });
    sync();
};
export const removeChatBarButton = id => { ChatBarButtonMap.delete(id); sync(); };

// Phoenix's own buttons beside these: 32 px cells, 8 px apart, with the icon in the middle. An icon is
// drawn in a line of text and is at most as big as that text (core/inline_icons.cpp), so its size is set here.
const CELL = { width: 32, height: 32, fontSize: 24, display: "flex", alignItems: "center", justifyContent: "center", borderRadius: 8 };
// Vencord's ChatBarButton: an icon button with a tooltip. Right-click calls onContextMenu.
export function ChatBarButton({ children, tooltip, onClick, onContextMenu, onAuxClick, buttonProps }) {
    return C.h(Tooltip, { text: tooltip }, tp => ({
        type: "div",
        props: {
            hoverBackground: "var(--background-modifier-hover, #3f4147)",
            ...buttonProps,
            "aria-label": tooltip,
            style: { ...CELL, color: "var(--interactive-normal, #b5bac1)", ...buttonProps?.style },
            onMouseEnter: tp.onMouseEnter,
            onMouseLeave: tp.onMouseLeave,
            onClick: e => { tp.onClick(); onClick?.(e); },
            onContextMenu: e => { tp.onContextMenu(); (onContextMenu ?? onAuxClick)?.(e); },
            children,
        },
    }));
}

// The message box's props, as far as Cinder knows them (Vencord's ChatBarProps).
function chatProps() {
    const channel = ChannelStore.getChannel(shownChannelId());
    if (!channel) return null;
    const disabled = !PermissionStore.canSendMessages(channel);
    const type = {
        analyticsName: "normal",
        attachments: true,
        emojis: { button: true },
        gifs: { button: true, allowSending: true },
        gifts: { button: true },
        stickers: { button: true, allowSending: true, autoSuggest: true },
        submit: { button: false },
    };
    const isEmpty = !DraftStore.getDraft(channel.id, DraftType.ChannelMessage).trim();
    return { channel, disabled, isEmpty, type, isMainChat: true, isAnyChat: true };
}

function enabled(id) {
    try { return Settings.uiElements?.chatBarButtons?.[id]?.enabled !== false; } catch { return true; }
}

// A button can move when the draft is cleared. Keep its click ids stable while the same
// registration is in the same chat, and check again if a click arrives before a redraw.
let targets = new WeakMap();   // entry -> Map(bar -> target), the bar "" or that of one of two chats
// A second account can connect and leave again before the next redraw, with the same login.
const retireTargets = C.unowned(() => {
    targets = new WeakMap();
    if (ChatBarButtonMap.size) C.uiSchedule?.(true);
});
onAccountsChange(retireTargets);
onLoginLost(retireTargets);

let nextTarget = 0;
function clickTarget(id, entry, channelId, login, bar) {
    if (!targets.has(entry)) targets.set(entry, new Map());
    const mine = targets.get(entry), old = mine.get(bar);
    if (old && old.channelId === channelId && old.login === login) return old;
    const target = {
        revision: ++nextTarget, channelId, login,
        current: () => targets.get(entry)?.get(bar) === target && accountCertain()
            && ChatBarButtonMap.get(id) === entry && enabled(id)
            && login === currentLogin() && shownChannelId() === channelId
            && PermissionStore.canSendMessages(ChannelStore.getChannel(channelId)),
    };
    mine.set(bar, target);
    return target;
}

// The bar's own renderer: no plugin's, even when the first button is added from one's start().
const renderBar = bar => {
    if (!accountCertain()) return null;
    const props = chatProps();
    if (!props || props.disabled) return null;
    const buttons = [];
    const channelId = shownChannelId(), login = currentLogin();
    for (const [id, entry] of ChatBarButtonMap) {
        if (!enabled(id)) continue;
        const Button = entry.render;
        try {
            const el = C.runAs(C.ownerOf(Button), C.h, undefined, entry.component ?? Button, props);
            if (el != null && el !== false) buttons.push(owned(el, C.ownerOf(Button), clickTarget(id, entry, channelId, login, bar)));
        } catch (e) { C.report?.(`${id} chat bar button`, e); }
    }
    if (!buttons.length) return null;
    return { type: "div", props: { style: { display: "flex", gap: 8, marginRight: 8 }, children: buttons } };
};
const render = C.unowned(() => renderBar(""));
// With a thread open beside its channel each chat has a bar of its own: a button shows its own chat's state.
const bars = C.unowned(() => {
    const ids = channelsOnScreen(), slots = new Map();
    for (const id of ids.length > 1 ? ids : []) slots.set("chatbar-buttons:" + id, Object.assign(() => renderBar(id), { chat: id }));
    return slots;
});

let on = false;
function sync() {
    if (ChatBarButtonMap.size && !on) { addSlotRenderer("chatbar-buttons", render); addSlotProvider(bars); on = true; }
    else if (!ChatBarButtonMap.size && on) { removeSlotRenderer("chatbar-buttons", render); removeSlotProvider(bars); on = false; }
    else C.uiSchedule?.();
}

C.removed?.add(name => { for (const [id, b] of [...ChatBarButtonMap]) if (C.isOf(b.render, name)) removeChatBarButton(id); });

// Vencord's patch hook; Cinder renders through the slot above.
export function _injectButtons(buttons, props) { }

// definePlugin({ chatBarButton: { icon, render } }), as Vencord's PluginManager wires it.
C.pluginHooks.add({
    start(p) { if (typeof p.chatBarButton?.render === "function") addChatBarButton(p.name, p.chatBarButton.render, p.chatBarButton.icon); },
    stop(p) { if (p.chatBarButton) removeChatBarButton(p.name); },
});
