// Vencord: src/components/Divider.tsx
const C = globalThis.__cinder;
export function Divider({ style, ...rest }) {
    return C.h("div", { ...rest, style: { height: 1, width: "100%", background: "var(--background-modifier-accent, #3f4147)", ...style } });
}
