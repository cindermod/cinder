import type { ReactNode } from "react";
import type { TextProps } from "./Text";

export function Span(props: Omit<TextProps, "tag">): ReactNode;
