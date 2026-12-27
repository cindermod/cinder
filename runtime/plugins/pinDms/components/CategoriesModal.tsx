/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Cinder: the choice behind "Pin DMs" where a DM's menu has no submenus and the list draws no category headers. It has
// what Vencord has in the submenu (Add Category, then the categories) and, for every category, also for one without DMs,
// what Vencord has in its header's menu.

import { Button } from "@components/Button";
import { useForceUpdater } from "@utils/react";
import { Modal, openModal } from "@webpack/common";

import { syncPins } from "..";
import { addChannelToCategory, canMoveCategoryInDirection, Category, currentUserCategories, isPinned, moveCategory, removeCategory } from "../data";
import { openCategoryModal } from "./CreateCategoryModal";

function CategoriesModal({ channelId, modalProps }: { channelId: string; modalProps: any; }) {
    const update = useForceUpdater();
    const pinned = isPinned(channelId);

    const then = (fn: () => void) => () => { fn(); syncPins(false); update(); };
    // One window at a time: this one goes before the category's own opens.
    const open = (category: Category | null) => () => { modalProps.onClose(); openCategoryModal(category?.id ?? null, category ? null : channelId); };
    const pin = (category: Category) => () => { addChannelToCategory(channelId, category.id); syncPins(false); modalProps.onClose(); };

    return (
        <Modal {...modalProps} title={pinned ? "Categories" : "Pin DMs"} subtitle={pinned ? undefined : "Click a category to pin this DM to it."}>
            <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                {!pinned && <div style={{ display: "flex", flexDirection: "row" }}><Button onClick={open(null)}>Add Category</Button></div>}
                {currentUserCategories.map(category => (
                    <div key={category.id} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                        <div style={{ display: "flex", flexDirection: "row", padding: "4px 0" }} onClick={pinned ? undefined : pin(category)}>
                            <div style={{ color: `#${category.color.toString(16).padStart(6, "0")}`, fontSize: 16, fontWeight: 500 }}>{category.name}</div>
                        </div>
                        <div style={{ display: "flex", flexDirection: "row", gap: 8 }}>
                            <Button size="small" variant="secondary" onClick={open(category)}>Edit Category</Button>
                            {canMoveCategoryInDirection(category.id, -1) && <Button size="small" variant="secondary" onClick={then(() => moveCategory(category.id, -1))}>Move Up</Button>}
                            {canMoveCategoryInDirection(category.id, 1) && <Button size="small" variant="secondary" onClick={then(() => moveCategory(category.id, 1))}>Move Down</Button>}
                            <Button size="small" variant="dangerSecondary" onClick={then(() => removeCategory(category.id))}>Delete Category</Button>
                        </div>
                    </div>
                ))}
            </div>
        </Modal>
    );
}

export const openCategoriesModal = (channelId: string) =>
    openModal(modalProps => <CategoriesModal channelId={channelId} modalProps={modalProps} />);
