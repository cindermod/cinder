/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// See Vencord's src/api/MemberListDecorators.tsx. On supported builds, decorators appear
// after names in server member lists and DM rows. Pass "guilds" or "dms" to limit the list.
// A plugin can also define renderMemberListDecorator(props) in definePlugin. The row
// passes props.type as "guild" or "dm".
const C = globalThis.__cinder;

export const decoratorsFactories = C.memberListDecorators;

// Lists that are on screen show it at once. A phone asks for decorators only while there are some.
const changed = () => { globalThis.__native.decorationsChanged?.(); };

export function addMemberListDecorator(identifier, render, onlyIn) {
    decoratorsFactories.set(identifier, { render: C.claim(render), onlyIn });   // drawn under the owner that added it
    changed();
}

export function removeMemberListDecorator(identifier) {
    decoratorsFactories.delete(identifier);
    changed();
}
