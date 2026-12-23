import type { HTMLAttributes, Length, ReactNode } from "react";

/** Rows of so many children. */
export function Grid(props: HTMLAttributes & { columns: number; gap?: Length }): ReactNode;
