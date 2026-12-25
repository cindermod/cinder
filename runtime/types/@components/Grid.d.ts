import type { CSSProperties, HTMLProps, ReactElement } from "react";

/** Puts its children into rows of `columns`. */
export function Grid(props: HTMLProps & { columns?: number; gap?: CSSProperties["gap"]; }): ReactElement;
