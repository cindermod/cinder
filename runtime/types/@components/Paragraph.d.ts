import type { ReactElement } from "react";
import type { TextProps } from "./Text";

/** A paragraph of small text. */
export function Paragraph(props: Omit<TextProps, "tag">): ReactElement;
