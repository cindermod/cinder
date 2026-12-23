import type { ReactNode } from "react";

export function FormSwitch(props: { title: ReactNode; description?: ReactNode; value: boolean; onChange(value: boolean): void; disabled?: boolean; hideBorder?: boolean; className?: string }): ReactNode;
