/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { findGroupChildrenByChildId, NavContextMenuPatchCallback } from "@api/ContextMenu";
import { Menu } from "@webpack/common";

import { headersDrawn, pinAction, PinOrder, pinsReady, settings, syncPins } from "..";
import { addChannelToCategory, canMoveChannelInDirection, currentUserCategories, isPinned, moveChannel, removeChannelFromCategory } from "../data";
import { openCategoriesModal } from "./CategoriesModal";
import { openCategoryModal } from "./CreateCategoryModal";

function then(fn: () => void) {
    return pinAction(() => { fn(); syncPins(false); });
}

function createPinMenuItem(channelId: string) {
    const pinned = isPinned(channelId);
    const showSeparator = pinned || currentUserCategories.length > 0;

    // Cinder: a PC's menus have no submenus, so every category would be an item of its own ("Pin DMs: Friends").
    if (!headersDrawn && !pinned && currentUserCategories.length > 0)
        return <Menu.MenuItem id="vc-pin-dm" label="Pin DMs" freshNavAction action={pinAction(() => openCategoriesModal(channelId))} />;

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
                        freshNavAction action={pinAction(() => openCategoryModal(null, channelId))}
                    />
                    {showSeparator && <Menu.MenuSeparator />}
                    {
                        currentUserCategories.map(category => (
                            <Menu.MenuItem
                                key={category.id}
                                id={`pin-category-${category.id}`}
                                label={category.name}
                                freshNavAction action={then(() => addChannelToCategory(channelId, category.id))}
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
                        freshNavAction action={then(() => removeChannelFromCategory(channelId))}
                    />
                    {
                        settings.store.pinOrder === PinOrder.Custom && canMoveChannelInDirection(channelId, -1) && (
                            <Menu.MenuItem
                                id="move-up"
                                label="Move Up"
                                freshNavAction action={then(() => moveChannel(channelId, -1))}
                            />
                        )
                    }
                    {
                        settings.store.pinOrder === PinOrder.Custom && canMoveChannelInDirection(channelId, 1) && (
                            <Menu.MenuItem
                                id="move-down"
                                label="Move Down"
                                freshNavAction action={then(() => moveChannel(channelId, 1))}
                            />
                        )
                    }
                    {!headersDrawn && <Menu.MenuItem id="vc-pin-categories" label="Categories" freshNavAction action={pinAction(() => openCategoriesModal(channelId))} />}
                </>
            )}
        </Menu.MenuItem>
    );
}

const GroupDMContext: NavContextMenuPatchCallback = (children, props) => {
    if (!pinsReady()) return;
    const container = findGroupChildrenByChildId("leave-channel", children);
    container?.unshift(createPinMenuItem(props.channel.id));
};

const UserContext: NavContextMenuPatchCallback = (children, props) => {
    if (!pinsReady()) return;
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
