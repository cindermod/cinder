import type { HTMLAttributes, ReactNode } from "react";

export function Link(props: HTMLAttributes & { href: string; disabled?: boolean }): ReactNode;
