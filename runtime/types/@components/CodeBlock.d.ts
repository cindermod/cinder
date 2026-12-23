import type { CSSProperties, ReactNode } from "react";

export function CodeBlock(props: { content?: string; lang?: string; className?: string; style?: CSSProperties }): ReactNode;
export function InlineCode(props: { children?: ReactNode; style?: CSSProperties }): ReactNode;
