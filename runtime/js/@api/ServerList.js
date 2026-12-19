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

const wrappers = new Map();   // renderFunction -> slot renderer
export function addServerListElement(position, renderFunction) {
    const w = () => typeof renderFunction === "function" ? renderFunction({}) : renderFunction;
    wrappers.set(renderFunction, w);
    addSlotRenderer(SLOT[position] ?? SLOT[0], w);
}
export function removeServerListElement(position, renderFunction) {
    const w = wrappers.get(renderFunction);
    if (!w) return;
    wrappers.delete(renderFunction);
    removeSlotRenderer(SLOT[position] ?? SLOT[0], w);
}
export const renderAll = position => [];
