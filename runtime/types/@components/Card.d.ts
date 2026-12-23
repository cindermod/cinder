import type { HTMLAttributes, ReactNode } from "react";

export function Card(props: HTMLAttributes & { variant?: "normal" | "warning" | "danger" | "success" | "brand"; defaultPadding?: boolean }): ReactNode;
