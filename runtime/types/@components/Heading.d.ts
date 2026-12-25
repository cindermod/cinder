import type { ReactElement } from "react";
import type { TextProps } from "./Text";

/** A heading, `h5` if you leave the tag out. */
export function Heading(props: TextProps & { tag?: "h1" | "h2" | "h3" | "h4" | "h5" | "h6"; }): ReactElement;
