import type { CSSProperties, HTMLProps, ReactElement } from "react";

/** Puts its children next to each other, or under each other with `flexDirection="column"`. */
export function Flex(props: HTMLProps & Partial<Pick<CSSProperties, "flexDirection" | "gap" | "justifyContent" | "alignItems" | "flexWrap">>): ReactElement;
