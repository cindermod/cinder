// Vencord: src/components/Card.tsx
const C = globalThis.__cinder;
const BG = { normal: "#2b2d31", warning: "#3b3426", danger: "#3d2629", success: "#263b2c", brand: "#2c2f4d" };
export function Card({ variant = "normal", defaultPadding, children, style, ...rest }) {
    return C.h("div", { ...rest, style: { background: BG[variant] ?? BG.normal, borderRadius: 8, ...(defaultPadding ? { padding: 16 } : {}), ...style } }, children);
}
