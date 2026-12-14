// Vencord: src/api/MemberListDecorators.tsx. On Phoenix a decorator is text shown after the name in a
// server member list row (strings, numbers and the text inside returned elements; no icons or
// tooltips, and the text takes the name's colour). A plugin can also define
// renderMemberListDecorator(props) in definePlugin. Phoenix's DM list has no slot yet, so
// onlyIn "dms" decorators are kept but not shown.
const C = globalThis.__cinder;

export const decoratorsFactories = C.memberListDecorators;

export function addMemberListDecorator(identifier, render, onlyIn) {
    decoratorsFactories.set(identifier, { render, onlyIn });
}

export function removeMemberListDecorator(identifier) {
    decoratorsFactories.delete(identifier);
}
