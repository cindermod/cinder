import type { ReactElement, ReactNode } from "react";

/** A switch with a title, and a text under it. */
export function FormSwitch(props: {
    title: ReactNode;
    description?: ReactNode;
    value: boolean;
    onChange(value: boolean): void;
    disabled?: boolean;
    /** No line under it. */
    hideBorder?: boolean;
    "data-click-revision"?: number;
}): ReactElement;
