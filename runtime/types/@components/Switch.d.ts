import type { ReactNode } from "react";

export function Switch(props: { checked: boolean; onChange?(checked: boolean): void; disabled?: boolean }): ReactNode;
