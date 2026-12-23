import type { ReactNode } from "react";

export interface CheckedTextInputProps {
    initialValue: string;
    /** Only with a text that validate takes. */
    onChange(value: string): void;
    /** true, or what is wrong with it. */
    validate(value: string): true | string;
}
export function CheckedTextInput(props: CheckedTextInputProps): ReactNode;
