/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord's menu items. Cinder has no modals yet, so "Add Category" makes a category named
// "Pinned" (or "Pinned 2", ...) and pins the DM there; categories made on Vencord come along with
// the settings.

import { findGroupChildrenByChildId, NavContextMenuPatchCallback } from "@api/ContextMenu";
import { Menu } from "@webpack/common";

import { PinOrder, settings, syncPins } from "..";
import { addChannelToCategory, canMoveChannelInDirection, createCategory, currentUserCategories, isPinned, moveChannel, removeChannelFromCategory } from "../data";
import { DEFAULT_COLOR } from "../constants";

function then(fn: () => void) {
    return () => { fn(); syncPins(); };
}

function newCategory(channelId: string) {
    const taken = new Set(currentUserCategories.map(c => c.name));
    let name = "Pinned";
    for (let i = 2; taken.has(name); i++) name = `Pinned ${i}`;
    const id = String(Date.now());
    createCategory({ id, name, color: DEFAULT_COLOR, channels: [] });
    addChannelToCategory(channelId, id);
}

function createPinMenuItem(channelId: string) {
    const pinned = isPinned(channelId);
    const showSeparator = pinned || currentUserCategories.length > 0;

    return (
        <Menu.MenuItem
            id="vc-pin-dm"
            label="Pin DMs"
        >
            {!pinned && (
                <>
                    <Menu.MenuItem
                        id="vc-add-category"
                        label="Add Category"
                        color="brand"
                        action={then(() => newCategory(channelId))}
                    />
                    {showSeparator && <Menu.MenuSeparator />}
                    {
                        currentUserCategories.map(category => (
                            <Menu.MenuItem
                                key={category.id}
                                id={`pin-category-${category.id}`}
                                label={category.name}
                                action={then(() => addChannelToCategory(channelId, category.id))}
                            />
                        ))
                    }
                </>
            )}

            {pinned && (
                <>
                    <Menu.MenuItem
                        id="vc-unpin-dm"
                        label="Unpin DM"
                        color="danger"
                        action={then(() => removeChannelFromCategory(channelId))}
                    />
                    {
                        settings.store.pinOrder === PinOrder.Custom && canMoveChannelInDirection(channelId, -1) && (
                            <Menu.MenuItem
                                id="move-up"
                                label="Move Up"
                                action={then(() => moveChannel(channelId, -1))}
                            />
                        )
                    }
                    {
                        settings.store.pinOrder === PinOrder.Custom && canMoveChannelInDirection(channelId, 1) && (
                            <Menu.MenuItem
                                id="move-down"
                                label="Move Down"
                                action={then(() => moveChannel(channelId, 1))}
                            />
                        )
                    }
                </>
            )}
        </Menu.MenuItem>
    );
}

const GroupDMContext: NavContextMenuPatchCallback = (children, props) => {
    const container = findGroupChildrenByChildId("leave-channel", children);
    container?.unshift(createPinMenuItem(props.channel.id));
};

const UserContext: NavContextMenuPatchCallback = (children, props) => {
    const container = findGroupChildrenByChildId("close-dm", children);
    if (container) {
        const idx = container.findIndex(c => c?.props?.id === "close-dm");
        container.splice(idx, 0, createPinMenuItem(props.channel.id));
    }
};

export const contextMenus = {
    "gdm-context": GroupDMContext,
    "user-context": UserContext
};
