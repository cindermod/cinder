import type { CSSProperties, HTMLAttributes, ReactNode } from "react";

export function Flex(props: HTMLAttributes & Pick<CSSProperties, "flexDirection" | "gap" | "justifyContent" | "alignItems"> & { flexWrap?: string }): ReactNode;
