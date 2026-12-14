// Vencord: src/api/MessageDecorations.tsx. On Phoenix a decoration is text shown after the time
// in a message's header (strings, numbers and the text inside returned elements; no icons or
// tooltips). A plugin can also define renderMessageDecoration(props) in definePlugin.
const C = globalThis.__cinder;

export const decorationsFactories = C.decorationsFactories;

export function addMessageDecoration(identifier, decoration) {
    decorationsFactories.set(identifier, decoration);
}

export function removeMessageDecoration(identifier) {
    decorationsFactories.delete(identifier);
}
