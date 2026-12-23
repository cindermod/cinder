import type { ReactNode } from "react";
import type { TextProps } from "./Text";

export function Paragraph(props: Omit<TextProps, "tag">): ReactNode;
