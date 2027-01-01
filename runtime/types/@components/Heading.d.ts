import type { ReactElement } from "react";
import type { TextProps } from "./Text";

/** A heading, `h5` if you leave the tag out. */
export function Heading(props: TextProps & { tag?: "h1" | "h2" | "h3" | "h4" | "h5" | "h6"; }): ReactElement;
/** The title of a page, `h2`. */
export function HeadingPrimary(props: TextProps): ReactElement;
/** The title of a part, `h3`. */
export function HeadingSecondary(props: TextProps): ReactElement;
/** The title of a smaller part, `h4`. */
export function HeadingTertiary(props: TextProps): ReactElement;
