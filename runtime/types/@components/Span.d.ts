import type { ReactElement } from "react";
import type { TextProps } from "./Text";

/** Small text inside a line. */
export function Span(props: Omit<TextProps, "tag">): ReactElement;
