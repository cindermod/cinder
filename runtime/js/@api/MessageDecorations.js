/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/api/MessageDecorations.tsx. On Phoenix a decoration is text shown after the time
// in a message's header (strings, numbers, the text inside returned elements and <svg> icons; a
// Tooltip's text goes under the full date in the time's own tooltip). A plugin can also define renderMessageDecoration(props) in definePlugin.
const C = globalThis.__cinder;

export const decorationsFactories = C.decorationsFactories;

const changed = () => { C.tellNames(); globalThis.__native.decorationsChanged?.(); };

export function addMessageDecoration(identifier, decoration) {
    decorationsFactories.set(identifier, C.claim(decoration));   // drawn under the owner that added it
    changed();
}

export function removeMessageDecoration(identifier) {
    decorationsFactories.delete(identifier);
    changed();
}
