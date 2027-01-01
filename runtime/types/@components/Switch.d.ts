import type { ReactElement } from "react";

/** A switch without a text. `FormSwitch` has one. */
export function Switch(props: { checked: boolean; onChange?(checked: boolean): void; disabled?: boolean; "data-click-revision"?: number; }): ReactElement;
