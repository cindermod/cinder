// Vencord: src/api/MessageDecorations.tsx. On Phoenix a decoration is text shown after the time
// in a message's header (strings, numbers, the text inside returned elements and <svg> icons; a
// Tooltip's text goes under the full date in the time's own tooltip). A plugin can also define renderMessageDecoration(props) in definePlugin.
const C = globalThis.__cinder;

export const decorationsFactories = C.decorationsFactories;

export function addMessageDecoration(identifier, decoration) {
    decorationsFactories.set(identifier, decoration);
}

export function removeMessageDecoration(identifier) {
    decorationsFactories.delete(identifier);
}
