/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/api/ServerList.tsx. Elements in the server list: Above renders right below the
// Home button (where Vencord puts them, above the servers), In at the top of the server icons.
// On Phoenix they are drawn by Cinder's UI slots (cinder/ui.js, ui/ui_inject.cpp).
import { addSlotRenderer, removeSlotRenderer } from "cinder/ui";

export const ServerListRenderPosition = { Above: 0, In: 1 };
const SLOT = ["serverlist-above", "serverlist-in"];

const C = globalThis.__cinder;
// A shared callback can appear in both positions and belong to more than
// one plugin. The UI owns each wrapper, even during a file-level load.
const wrappers = new Set();
export function addServerListElement(position, renderFunction) {
    const slot = SLOT[position] ?? SLOT[0], source = C.registrationSource();
    for (const e of wrappers) {
        if (e.slot === slot && e.render === renderFunction && e.source === source) return;
    }
    const draw = () => typeof renderFunction === "function" ? renderFunction({}) : renderFunction;
    wrappers.add({ slot, render: renderFunction, source, draw });
    addSlotRenderer(slot, draw);
}
export function removeServerListElement(position, renderFunction) {
    const slot = SLOT[position] ?? SLOT[0], source = C.registrationSource();
    for (const e of wrappers) {
        if (e.slot !== slot || e.render !== renderFunction || !C.registeredBy(e.source, source)) continue;
        wrappers.delete(e);
        removeSlotRenderer(slot, e.draw);
    }
}
// cinder/ui removes the renderers. Release the matching references here.
C.removed.add(name => {
    for (const e of wrappers) if (C.registeredBy(e.source, name)) wrappers.delete(e);
});
export const renderAll = position => [];
