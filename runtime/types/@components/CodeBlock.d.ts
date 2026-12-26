import type { CSSProperties, ReactElement, ReactNode } from "react";

/** A block of code. Cinder doesn't colour it, whatever `lang` says. */
export function CodeBlock(props: { content?: string; lang?: string; style?: CSSProperties; className?: string; }): ReactElement;
/** Code in a line of text. */
export function InlineCode(props: { children?: ReactNode; style?: CSSProperties; }): ReactElement;
