/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/api/MemberListDecorators.tsx. On Phoenix a decorator is shown after the name in a
// member list row (props.type "guild") or a DM list row (props.type "dm", not for groups): strings,
// numbers, the text inside returned elements and <svg> icons (the text takes the name's colour). A
// plugin can also define renderMemberListDecorator(props) in definePlugin.
const C = globalThis.__cinder;

export const decoratorsFactories = C.memberListDecorators;

// Lists that are on screen show it at once. A phone asks for decorators only while there are some.
const changed = () => { C.tellNames(); globalThis.__native.decorationsChanged?.(); };

export function addMemberListDecorator(identifier, render, onlyIn) {
    decoratorsFactories.set(identifier, { render: C.claim(render), onlyIn });   // drawn under the owner that added it
    changed();
}

export function removeMemberListDecorator(identifier) {
    decoratorsFactories.delete(identifier);
    changed();
}
