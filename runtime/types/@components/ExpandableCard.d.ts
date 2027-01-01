import type { ReactElement, ReactNode } from "react";

export interface ExpandableSectionProps {
    /** What always shows, to click on. */
    children?: ReactNode;
    /** What shows when it is open. */
    renderContent: () => ReactNode;
    className?: string;
    /** `true`: open at first. */
    initialExpanded?: boolean;
}
/** A card that opens and closes with a click. */
export function ExpandableSection(props: ExpandableSectionProps): ReactElement;
