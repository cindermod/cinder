import type { ReactElement } from "react";

/** A field for text that only takes what `validate` allows, and says below it what is wrong. */
export function CheckedTextInput(props: {
    /** What is in it at first. */
    initialValue: string;
    /** Only called with a text that `validate` allows. */
    onChange(newValue: string): void;
    /** `true`, or a text that says what is wrong. */
    validate(value: string): true | string;
}): ReactElement;
