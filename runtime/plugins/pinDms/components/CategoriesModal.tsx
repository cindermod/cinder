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
import { Modal, useRef } from "@webpack/common";

import { editorAction, openPinModal, syncPins } from "..";
import { addChannelToCategory, canMoveCategoryInDirection, Category, currentUserCategories, moveCategory, removeCategory } from "../data";
import { openCategoryModal } from "./CreateCategoryModal";

function CategoriesModal({ channelId, modalProps }: { channelId: string; modalProps: any; }) {
    const update = useForceUpdater();
    const pinned = currentUserCategories.find(c => c.channels.includes(channelId));

    // Retire old click IDs on any change to the order or the available buttons.
    const layout = useRef({ key: "", revision: 0 });
    const key = JSON.stringify(currentUserCategories.map(c => [c.id, c.channels.includes(channelId)]));
    if (layout.current.key !== key) layout.current = { key, revision: layout.current.revision + 1 };
    const revision = layout.current.revision;
    const then = (fn: () => void) => editorAction(() => { fn(); syncPins(false); update(); });
    // One window at a time: this one goes before the category's own opens.
    const open = (category: Category | null) => editorAction(() => { modalProps.onClose(); openCategoryModal(category?.id ?? null, category ? null : channelId); });
    const pin = (category: Category) => editorAction(() => { addChannelToCategory(channelId, category.id); syncPins(false); modalProps.onClose(); });

    return (
        <Modal {...modalProps} title={pinned ? "Categories" : "Pin DMs"} subtitle={pinned ? undefined : "Click a category to pin this DM to it."}>
            <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                {!pinned && <div style={{ display: "flex", flexDirection: "row" }}><Button data-click-revision={revision} onClick={open(null)}>Add Category</Button></div>}
                {currentUserCategories.map(category => (
                    <div key={category.id} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                        <div style={{ display: "flex", flexDirection: "row", padding: "4px 0" }} data-click-revision={revision} onClick={pinned ? undefined : pin(category)}>
                            <div style={{ color: `#${category.color.toString(16).padStart(6, "0")}`, fontSize: 16, fontWeight: 500 }}>{category.name}</div>
                        </div>
                        <div style={{ display: "flex", flexDirection: "row", gap: 8 }}>
                            <Button size="small" variant="secondary" data-click-revision={revision} onClick={open(category)}>Edit Category</Button>
                            {canMoveCategoryInDirection(category.id, -1) && <Button size="small" variant="secondary" data-click-revision={revision} onClick={then(() => moveCategory(category.id, -1))}>Move Up</Button>}
                            {canMoveCategoryInDirection(category.id, 1) && <Button size="small" variant="secondary" data-click-revision={revision} onClick={then(() => moveCategory(category.id, 1))}>Move Down</Button>}
                            <Button size="small" variant="dangerSecondary" data-click-once data-click-revision={revision} onClick={then(() => removeCategory(category.id))}>Delete Category</Button>
                        </div>
                    </div>
                ))}
            </div>
        </Modal>
    );
}

export const openCategoriesModal = (channelId: string) =>
    openPinModal(modalProps => <CategoriesModal channelId={channelId} modalProps={modalProps} />);
