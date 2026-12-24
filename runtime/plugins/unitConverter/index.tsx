/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Adapted for Cinder on 2026-12-22 from https://github.com/Equicord/Equicord/blob/4e5130f1115b5b33e135661d0795100fb3fe3418/src/equicordplugins/unitConverter/index.tsx
// and ConverterAccessory.tsx next to it. The button on a message is an entry in its menu here, only
// on messages that have something to convert.

import { findGroupChildrenByChildId } from "@api/ContextMenu";
import { definePluginSettings } from "@api/Settings";
import { EquicordDevs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { Menu, UserStore } from "@webpack/common";

import { convert } from "./converter";

const settings = definePluginSettings({
    myUnits: {
        type: OptionType.SELECT,
        description: "the units you use and want things converted to. defaults to imperial",
        options: [
            { default: true, label: "Imperial", value: "imperial" },
            { label: "Metric", value: "metric" }
        ]
    },
});

// message id -> its text, and that with the units converted, while it is shown
const conversions = new Map<string, { from: string; to: string; }>();
let readyUser: string | undefined;
const redraw = () => (globalThis as any).__cinder.uiSchedule?.();

function ConverterAccessory({ message }: { message: any; }) {
    const conversion = conversions.get(message.id);
    if (!conversion) return null;
    return (
        <span style={{ color: "var(--text-muted)" }}>
            {conversion.to} - <span style={{ color: "var(--text-link)" }} onClick={() => { conversions.delete(message.id); redraw(); }}>Dismiss</span>
        </span>
    );
}

export default definePlugin({
    name: "UnitConverter",
    description: "Converts metric units to Imperial units and vice versa",
    tags: ["Utility"],
    authors: [EquicordDevs.sadan],   // private-check: ok, the author's public credit
    privacy: [],
    security: [],
    requires: ["menu.message", "slot.message"],   // its menu item, and the line it shows
    settings,

    contextMenus: {
        message(children, { message }) {
            if (!message?.id || !message.content) return;
            const conversion = convert(message.content, settings.store.myUnits);
            if (conversion === message.content) return;
            const group = findGroupChildrenByChildId("copy-text", children) ?? children;
            group.push(
                <Menu.MenuItem id="vc-convert-units" label="Convert Units" icon="Language"
                    action={() => { conversions.set(message.id, { from: message.content, to: conversion }); redraw(); }} />
            );
        },
    },

    renderMessageAccessory: props => <ConverterAccessory message={props.message} />,

    flux: {
        // (a link's embed comes as an update too: the text is the same then)
        MESSAGE_UPDATE({ message }: any) {
            const kept = conversions.get(message?.id);
            if (!kept || message.content === undefined || message.content === kept.from) return;
            conversions.delete(message.id);
            redraw();
        },
        LOGOUT: () => conversions.clear(),
        // A reconnect keeps them; another account does not.
        READY(e: any) {
            const id = e?.user?.id ?? UserStore.getCurrentUser()?.id;
            if (readyUser !== undefined && id !== readyUser) conversions.clear();
            readyUser = id;
        },
    },

    start() { readyUser = UserStore.getCurrentUser()?.id; },
    stop: () => conversions.clear(),
});
