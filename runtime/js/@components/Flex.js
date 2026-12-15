// Vencord: src/components/Flex.tsx
const C = globalThis.__cinder;
export function Flex({ flexDirection, gap = "1em", justifyContent, alignItems, flexWrap, children, style, ...rest }) {
    return C.h("div", { ...rest, style: { display: "flex", flexDirection, gap, justifyContent, alignItems, flexWrap, ...style } }, children);
}
