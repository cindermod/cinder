/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/api/ContextMenu.ts
const C = globalThis.__cinder;

// The plugin is taken from the caller's module when possible; patches added in start() belong to
// the plugin being started (see __cinder.currentPlugin).
export function addContextMenuPatch(navId, patch) { C.addContextMenuPatch(navId, patch, C.currentPlugin); }
export function removeContextMenuPatch(navId, patch) { C.removeContextMenuPatch(navId, patch); }
export function addGlobalContextMenuPatch() { /* Phoenix only exposes the message menu so far */ }
export function removeGlobalContextMenuPatch() { }

// Cinder: whether plugins can add to the menu of a server ("guild-context"). False on macOS and on a
// build of Discord whose server menu Cinder can't use; what belongs there goes to the message menu then.
export const hasServerMenus = () => globalThis.__native.serverMenus?.() !== false;

export function findGroupChildrenByChildId(id, children, matchSubstring = false) {
    for (const child of children) {
        if (child == null) continue;
        if (Array.isArray(child)) {
            const found = findGroupChildrenByChildId(id, child, matchSubstring);
            if (found !== null) return found;
        }
        const cid = child.props?.id;
        const hit = Array.isArray(id)
            ? id.some(i => matchSubstring ? cid?.includes?.(i) : cid === i)
            : (matchSubstring ? cid?.includes?.(id) : cid === id);
        if (hit) return children;
        let next = child.props?.children;
        if (next) {
            if (!Array.isArray(next)) { next = [next]; child.props.children = next; }
            const found = findGroupChildrenByChildId(id, next, matchSubstring);
            if (found !== null) return found;
        }
    }
    return null;
}
