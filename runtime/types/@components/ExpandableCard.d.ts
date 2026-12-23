import type { ReactNode } from "react";

/** A click on the children shows renderContent under them. */
export function ExpandableSection(props: { children?: ReactNode; renderContent(): ReactNode; initialExpanded?: boolean }): ReactNode;
