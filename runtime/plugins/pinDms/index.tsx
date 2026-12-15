/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Cinder: Vencord's PinDMs. The pins, their categories and the context menu items are Vencord's;
// the DM list is Phoenix's own, ordered natively (native.cpp): pinned DMs sit above the others, by
// last message or in the custom order. Phoenix's list has no section headers, so categories set
// the order of the pins but are not shown as headers.

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { ChannelStore, FluxDispatcher } from "@webpack/common";

import { contextMenus } from "./components/contextMenu";
import { Category, currentUserCategories, init as initData } from "./data";

const Native = VencordNative.pluginHelpers.PinDMs as {
    setPins(pins: { ids: string[]; custom: boolean; }): void;
};

export const PrivateChannelSortStore = {
    getPrivateChannelIds: () => ChannelStore.getSortedPrivateChannels()
        .sort((a: any, b: any) => (BigInt(b.last_message_id ?? b.id) > BigInt(a.last_message_id ?? a.id) ? 1 : -1))
        .map((c: any) => c.id),
};

export const enum PinOrder {
    LastMessage,
    Custom
}

export const settings = definePluginSettings({
    pinOrder: {
        type: OptionType.SELECT,
        description: "Which order should pinned DMs be displayed in?",
        options: [
            { label: "Most recent message", value: PinOrder.LastMessage, default: true },
            { label: "Custom (right click channels to reorder)", value: PinOrder.Custom }
        ],
        onChange: () => syncPins()
    },
    canCollapseDmSection: {
        type: OptionType.BOOLEAN,
        displayName: "Can Collapse DM Section",
        description: "Allow uncategorised DMs section to be collapsable (not on Phoenix yet)",
        default: false
    },
    dmSectionCollapsed: {
        type: OptionType.BOOLEAN,
        displayName: "DM Section Collapsed",
        description: "Collapse DM section",
        default: false,
        hidden: true
    },
    userBasedCategoryList: {
        type: OptionType.CUSTOM,
        default: {} as Record<string, Category[]>
    }
});

// The pins in the order Phoenix's list should show them: category by category, collapsed ones too.
export function syncPins() {
    const ids = currentUserCategories.flatMap(c => [...c.channels]);
    Native.setPins({ ids, custom: settings.store.pinOrder === PinOrder.Custom });
    resort();
}

function resort() {
    // Phoenix re-sorts its DM list only while handling an event; a call ending in a channel that
    // does not exist is one that changes nothing else.
    FluxDispatcher.dispatch({ type: "CALL_DELETE", d: { channel_id: "1" } });
}

async function init() {
    await initData();
    syncPins();
}

export default definePlugin({
    name: "PinDMs",
    description: "Allows you to pin private channels to the top of your DM list. To pin/unpin or re-order pins, right click DMs",
    tags: ["Friends", "Organisation"],
    authors: [Devs.Ven, Devs.Aria],
    settings,
    contextMenus,

    start: init,
    stop() {
        Native.setPins({ ids: [], custom: false });
        resort();
    },
    flux: {
        CONNECTION_OPEN: init,
    },
});
