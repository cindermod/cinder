/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Cinder: Vencord's PinDMs. The pins, their categories and the context menu items are Vencord's;
// the DM list is Phoenix's own, ordered natively (native.cpp): pinned DMs sit above the others in
// the order sent from here, category by category as Vencord shows them (within a category by last
// message, or in the custom order). Phoenix's list has no sections: a category's header is drawn
// above its first DM, in that DM row's slot "dm-top:<channel>" (ui/dm_row.cpp). Clicking a header
// collapses it (the chevron turns) but still shows its DMs; right-clicking it opens Vencord's
// category menu. A category with no DMs has no row to draw its header above.

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { addSlotProvider, removeSlotProvider } from "cinder/ui";
import { ChannelStore, ContextMenuApi, FluxDispatcher, Menu } from "@webpack/common";

import { contextMenus } from "./components/contextMenu";
import { openCategoryModal } from "./components/CreateCategoryModal";
import { canMoveCategory, canMoveCategoryInDirection, Category, collapseCategory, currentUserCategories, init as initData, moveCategory, removeCategory } from "./data";

const Native = VencordNative.pluginHelpers.PinDMs as {
    setPins(pins: { ids: string[]; custom: boolean; }): void;
};

// Newest message per DM seen here, in case the channel's last_message_id is not updated yet when
// MESSAGE_CREATE reaches the plugin.
const lastSeen = new Map<string, bigint>();
const lastMessage = (c: any) => {
    const stored = BigInt(c.last_message_id ?? c.id);
    const seen = lastSeen.get(c.id);
    return seen != null && seen > stored ? seen : stored;
};

export const PrivateChannelSortStore = {
    getPrivateChannelIds: () => ChannelStore.getSortedPrivateChannels()
        .sort((a: any, b: any) => (lastMessage(b) > lastMessage(a) ? 1 : -1))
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

// Each category's DMs in the order Phoenix's list should show them (collapsed categories too: the
// list does not hide them yet). Channels that are not open DMs are left out, as Vencord's list does.
function sections(): { category: Category; ids: string[]; }[] {
    const open = PrivateChannelSortStore.getPrivateChannelIds();
    const byMessage = settings.store.pinOrder === PinOrder.LastMessage;
    const known = new Set(open);
    return currentUserCategories.map(category => ({
        category,
        ids: byMessage ? open.filter(id => category.channels.includes(id)) : category.channels.filter(id => known.has(id)),
    }));
}

let sent = "";
// Always the custom order: this order is the categories', and by last message within each one.
export function syncPins(force = true) {
    const ids = sections().flatMap(s => s.ids);
    const key = ids.join(",");
    if (!force && key === sent) return;
    sent = key;
    Native.setPins({ ids, custom: true });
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

const chevron = (open: boolean) => (
    <svg width="16" height="16" fill="none" viewBox="0 0 24 24">
        <path fill="currentColor" d={open
            ? "M5.3 9.3a1 1 0 0 1 1.4 0l5.3 5.29 5.3-5.3a1 1 0 1 1 1.4 1.42l-6 6a1 1 0 0 1-1.4 0l-6-6a1 1 0 0 1 0-1.42Z"
            : "M9.3 5.3a1 1 0 0 0 0 1.4l5.29 5.3-5.3 5.3a1 1 0 1 0 1.42 1.4l6-6a1 1 0 0 0 0-1.4l-6-6a1 1 0 0 0-1.42 0Z"} />
    </svg>
);

function then(fn: () => void) {
    return () => { fn(); syncPins(); };
}

// Vencord's renderCategory: the name in the category's colour, a chevron, and its menu.
function CategoryHeader({ category }: { category: Category; }) {
    return (
        <div
            style={{ display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%", padding: "12px 8px 4px 16px" }}
            onClick={then(() => collapseCategory(category.id, !category.collapsed))}
            onContextMenu={(e: any) => ContextMenuApi.openContextMenu(e, () => (
                <Menu.Menu navId="vc-pindms-header-menu" onClose={() => FluxDispatcher.dispatch({ type: "CONTEXT_MENU_CLOSE" })} color="danger" aria-label="Pin DMs Category Menu">
                    <Menu.MenuItem id="vc-pindms-edit-category" label="Edit Category" action={() => openCategoryModal(category.id, null)} />
                    {canMoveCategory(category.id) && (
                        <>
                            {canMoveCategoryInDirection(category.id, -1) && <Menu.MenuItem id="vc-pindms-move-category-up" label="Move Up" action={then(() => moveCategory(category.id, -1))} />}
                            {canMoveCategoryInDirection(category.id, 1) && <Menu.MenuItem id="vc-pindms-move-category-down" label="Move Down" action={then(() => moveCategory(category.id, 1))} />}
                        </>
                    )}
                    <Menu.MenuSeparator />
                    <Menu.MenuItem id="vc-pindms-delete-category" color="danger" label="Delete Category" action={then(() => removeCategory(category.id))} />
                </Menu.Menu>
            ))}
        >
            <span style={{ color: `#${category.color.toString(16).padStart(6, "0")}`, fontSize: 14, fontWeight: 500 }}>{category.name ?? "uh oh"}</span>
            {chevron(!category.collapsed)}
        </div>
    );
}

// The slots: a header above each category's first DM.
function headers() {
    const out = new Map<string, () => any>();
    for (const { category, ids } of sections()) {
        if (ids.length) out.set(`dm-top:${ids[0]}`, () => <CategoryHeader category={category} />);
    }
    return out;
}

export default definePlugin({
    name: "PinDMs",
    description: "Allows you to pin private channels to the top of your DM list. To pin/unpin or re-order pins, right click DMs",
    tags: ["Friends", "Organisation"],
    authors: [Devs.Ven, Devs.Aria],
    settings,
    contextMenus,

    start() {
        addSlotProvider(headers);
        return init();
    },
    stop() {
        removeSlotProvider(headers);
        sent = "";
        lastSeen.clear();
        Native.setPins({ ids: [], custom: false });
        resort();
    },
    flux: {
        CONNECTION_OPEN: init,
        // By last message, a new message can move a DM within its category.
        MESSAGE_CREATE({ message }: any) {
            if (settings.store.pinOrder !== PinOrder.LastMessage || !message?.channel_id || !message.id) return;
            if (!currentUserCategories.some(c => c.channels.includes(message.channel_id))) return;
            lastSeen.set(message.channel_id, BigInt(message.id));
            syncPins(false);
        },
    },
});
