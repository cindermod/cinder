/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/api/MemberListDecorators.tsx. On Phoenix a decorator is shown after the name in a
// server member list row: strings, numbers, the text inside returned elements and <svg> icons (no
// tooltips; the text takes the name's colour). A plugin can also define
// renderMemberListDecorator(props) in definePlugin. Phoenix's DM list has no slot yet, so
// onlyIn "dms" decorators are kept but not shown.
const C = globalThis.__cinder;

export const decoratorsFactories = C.memberListDecorators;

export function addMemberListDecorator(identifier, render, onlyIn) {
    decoratorsFactories.set(identifier, { render: C.claim(render), onlyIn });   // drawn under the owner that added it
}

export function removeMemberListDecorator(identifier) {
    decoratorsFactories.delete(identifier);
}
