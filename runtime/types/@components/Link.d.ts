import type { HTMLProps, ReactElement } from "react";

/** A link. Opens `href`, or runs `onClick` if you give one. */
export function Link(props: HTMLProps & { href?: string; disabled?: boolean; }): ReactElement;
