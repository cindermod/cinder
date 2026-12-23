import type { ReactNode } from "react";
import type { TextProps } from "./Text";

export type HeadingTag = "h1" | "h2" | "h3" | "h4" | "h5" | "h6";
export function Heading(props: Omit<TextProps, "tag"> & { tag?: HeadingTag }): ReactNode;
