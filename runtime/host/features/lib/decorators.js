// Whether a running plugin adds something to the names in a list: "guilds" (the member list) or "dms".
export const decorates = (plugins, list) => plugins.some(p => typeof p.renderMemberListDecorator === "function")
    || [...globalThis.__cinder.memberListDecorators.values()].some(d => !d.onlyIn || d.onlyIn === list);
