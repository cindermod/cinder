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
import { hideSpoilers } from "cinder/markdown";

import { convert } from "./converter";

const settings = definePluginSettings({
    myUnits: {
        type: OptionType.SELECT,
        description: "The units you use and want things converted to. Defaults to imperial",
        options: [
            { default: true, label: "Imperial", value: "imperial" },
            { label: "Metric", value: "metric" }
        ]
    },
});

// Keep at most the last 100 conversions and one open menu. Closing the
// session or removing a message also invalidates a queued menu action.
type Conversion = { id: string; channelId: string; guildId?: string; from: string; to: string; };
const conversions = new Map<string, Conversion>();
let offered: Conversion | undefined;
let menuTurn = 0;
let readyUser: string | undefined;
const redraw = () => (globalThis as any).__cinder.uiSchedule?.();

function clear() {
    offered = undefined;
    conversions.clear();
}
function forget(ids: string[]) {
    let changed = false;
    for (const id of ids) {
        if (offered?.id === id) offered = undefined;
        if (conversions.delete(id)) changed = true;
    }
    if (changed) redraw();
}

function forgetGroup(field: "channelId" | "guildId", id?: string) {
    if (!id) return;
    if (offered?.[field] === id) offered = undefined;
    forget([...conversions.values()].filter(item => item[field] === id).map(item => item.id));
}

// The menu registry can outlive a message. Its callback keeps only a number.
function apply(turn: number) {
    return () => {
        if (turn !== menuTurn || !offered) return;
        const item = offered;
        offered = undefined;
        conversions.delete(item.id);
        conversions.set(item.id, item);
        if (conversions.size > 100) conversions.delete(conversions.keys().next().value!);
        redraw();
    };
}

function ConverterAccessory({ message }: { message: any; }) {
    const conversion = conversions.get(message.id);
    if (message.deleted || !conversion || (message.content !== undefined && message.content !== conversion.from)) return null;
    return (
        <span style={{ color: "var(--text-muted)" }}>
            {conversion.to} - <span style={{ color: "var(--text-link)" }} onClick={() => { if (conversions.get(message.id) === conversion) forget([message.id]); }}>Dismiss</span>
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
    settings,

    contextMenus: {
        message(children, { message }) {
            offered = undefined;
            if (!message?.id || message.deleted || !message.content) return;
            const visible = hideSpoilers(message.content, "[spoiler]");
            const conversion = convert(visible, settings.store.myUnits);
            if (conversion === visible) return;
            // Messages loaded from history may only have a channel ID.
            const guildId = message.guild_id ?? (globalThis as any).__cinder.channelGuild?.(message.channel_id);
            offered = { id: message.id, channelId: message.channel_id, guildId, from: message.content, to: conversion };
            const group = findGroupChildrenByChildId("copy-text", children) ?? children;
            group.push(
                <Menu.MenuItem id="vc-convert-units" freshMessageAction label="Convert Units" icon="Language"
                    action={apply(++menuTurn)} />
            );
        },
    },

    renderMessageAccessory: props => <ConverterAccessory message={props.message} />,

    flux: {
        // (a link's embed comes as an update too: the text is the same then)
        MESSAGE_UPDATE({ message }: any) {
            if (!message?.id || message.content === undefined) return;
            if (offered?.id === message.id && message.content !== offered.from) offered = undefined;
            const kept = conversions.get(message.id);
            if (kept && message.content !== kept.from) {
                conversions.delete(message.id);
                redraw();
            }
        },
        MESSAGE_DELETE({ id }: any) { forget([id]); },
        MESSAGE_DELETE_BULK({ ids }: any) { if (Array.isArray(ids)) forget(ids); },
        CHANNEL_DELETE(event: any) { forgetGroup("channelId", event.channel?.id ?? event.id); },
        THREAD_DELETE({ id }: any) { forgetGroup("channelId", id); },
        GUILD_DELETE({ guild }: any) { if (!guild?.unavailable) forgetGroup("guildId", guild?.id); },
        LOGOUT: clear,
        // A reconnect keeps them; another account does not.
        READY(e: any) {
            const id = e?.user?.id ?? UserStore.getCurrentUser()?.id;
            if (id !== readyUser) clear();
            readyUser = id;
        },
    },

    start() { readyUser = UserStore.getCurrentUser()?.id; },
    stop: clear,
});
