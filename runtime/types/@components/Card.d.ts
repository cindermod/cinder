import type { HTMLProps, ReactElement } from "react";

/** A box with a background. */
export function Card(props: HTMLProps & {
    /** `"normal"` if you leave it out. */
    variant?: "normal" | "warning" | "danger" | "success" | "brand";
    /** Space around what is in it. */
    defaultPadding?: boolean;
}): ReactElement;
