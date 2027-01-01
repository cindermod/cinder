/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Buttons at the top of the open channel, before Phoenix's own (threads, notifications, pins, members), where Vencord's
// plugins put theirs. Drawn by Cinder's slot "channel-toolbar" (ui/ui_inject.cpp, the site channel_toolbar).
import { addSlotRenderer, removeSlotRenderer, owned } from "cinder/ui";
import { onAccountsChange } from "cinder/accounts";
import { ChannelStore, accountCertain, currentLogin, onLoginLost, SelectedChannelStore } from "cinder/stores";
import { Settings } from "@api/Settings";
import { Tooltip } from "@webpack/common";

const C = globalThis.__cinder;

export const ChannelToolbarButtonMap = new Map();   // id -> { render, priority, component }

// Each button is drawn, and its handlers run, under the owner that added it (js/cinder.js "owners"), as a component of its
// own, so that its hooks keep their state. The number in its name: a button added again starts afresh.
let nextButton = 0;
export const addChannelToolbarButton = (id, render, priority = 0) => {
    const component = props => render(props);
    component.displayName = `ChannelToolbarButton:${id}:${++nextButton}`;
    ChannelToolbarButtonMap.set(id, { render: C.claim(render), priority, component });
    sync();
};
export const removeChannelToolbarButton = id => { if (ChannelToolbarButtonMap.delete(id)) sync(); };

// Cinder: whether these buttons can be drawn here. Where not, a plugin has its button elsewhere.
export const channelToolbarWorks = () => C.host?.works("slot.channelToolbar") === true;

// Discord's own title bar takes no buttons here, so Equicord's HeaderBarButton stands in the channel's bar as well.
export function ChannelToolbarButton(props) { return HeaderBarButton({ iconSize: 20, ...props }); }
export function HeaderBarButton({ icon, tooltip, iconSize = 18, position = "bottom", selected, onClick, onContextMenu, "aria-label": label }) {
    return C.h(Tooltip, { text: tooltip, position, shouldShow: tooltip != null }, tp => ({
        type: "div",
        props: {
            hoverBackground: "var(--background-modifier-hover, #3f4147)",
            "aria-label": label ?? tooltip,
            style: {
                display: "flex", alignItems: "center", justifyContent: "center", width: 32, height: 32, borderRadius: 8,
                color: selected ? "var(--interactive-active, #ffffff)" : "var(--interactive-normal, #b5bac1)",
            },
            onMouseEnter: tp.onMouseEnter,
            onMouseLeave: tp.onMouseLeave,
            onClick: e => { tp.onClick(); onClick?.(e); },
            onContextMenu: e => { tp.onContextMenu(); onContextMenu?.(e); },
            children: C.h(icon, { width: iconSize, height: iconSize }),
        },
    }));
}

function enabled(id) {
    try { return Settings.uiElements?.headerBarButtons?.[id]?.enabled !== false; } catch { return true; }
}

// A click can arrive after the channel or the account the button was drawn for is gone. The same registration in the same
// channel keeps its click ids, so a redraw between press and release loses none.
let targets = new WeakMap();
const retire = C.unowned(() => {
    targets = new WeakMap();
    if (ChannelToolbarButtonMap.size) C.uiSchedule?.(true);
});
onAccountsChange(retire);
onLoginLost(retire);

// The header is the open channel's. A thread beside it has one of its own, without these buttons.
const openChannelId = () => SelectedChannelStore.getChannelId();

let nextTarget = 0;
function clickTarget(id, entry, channelId, login) {
    const old = targets.get(entry);
    if (old && old.channelId === channelId && old.login === login) return old;
    const target = {
        revision: ++nextTarget, channelId, login,
        current: () => targets.get(entry) === target && accountCertain() && ChannelToolbarButtonMap.get(id) === entry
            && enabled(id) && login === currentLogin() && openChannelId() === channelId,
    };
    targets.set(entry, target);
    return target;
}

// The header's own renderer: no plugin's, even when the first button is added from one's start().
const render = C.unowned(function render() {
    const channelId = openChannelId(), login = currentLogin();
    const channel = accountCertain() ? ChannelStore.getChannel(channelId) : null;
    if (!channel) return null;
    const buttons = [];
    for (const [id, entry] of [...ChannelToolbarButtonMap].sort((a, b) => b[1].priority - a[1].priority)) {
        if (!enabled(id)) continue;
        const owner = C.ownerOf(entry.render);
        try {
            const el = C.runAs(owner, C.h, undefined, entry.component, { channel });
            if (el != null && el !== false) buttons.push(owned(el, owner, clickTarget(id, entry, channelId, login)));
        } catch (e) { C.report?.(`${id} channel button`, e); }
    }
    return buttons.length ? { type: "div", props: { style: { display: "flex", alignItems: "center", gap: 4, marginRight: 4 }, children: buttons } } : null;
});

let on = false;
function sync() {
    const want = ChannelToolbarButtonMap.size > 0;
    if (want === on) { C.uiSchedule?.(); return; }
    on = want;
    if (on) addSlotRenderer("channel-toolbar", render); else removeSlotRenderer("channel-toolbar", render);
}

C.removed?.add(name => { for (const [id, b] of [...ChannelToolbarButtonMap]) if (C.isOf(b.render, name)) removeChannelToolbarButton(id); });

// definePlugin({ headerBarButton: { icon, render, priority } })
C.pluginHooks.add({
    start(p) { if (typeof p.headerBarButton?.render === "function") addChannelToolbarButton(p.name, p.headerBarButton.render, p.headerBarButton.priority); },
    stop(p) { if (p.headerBarButton) removeChannelToolbarButton(p.name); },
});
