import type { HTMLAttributes, ReactNode } from "react";

export interface ButtonProps extends HTMLAttributes {
    variant?: "primary" | "secondary" | "dangerPrimary" | "dangerSecondary" | "overlayPrimary" | "positive" | "link" | "none";
    size?: "min" | "xs" | "small" | "medium" | "large" | "iconOnly" | (string & {});
    disabled?: boolean;
    /** Discord's older names: Button.Colors, Button.Looks. */
    color?: string;
    look?: string;
}
export function Button(props: ButtonProps): ReactNode;
export namespace Button {
    const Colors: Readonly<Record<"BRAND" | "RED" | "GREEN" | "PRIMARY" | "TRANSPARENT" | "LINK" | "WHITE", string>>;
    const Looks: Readonly<Record<"FILLED" | "OUTLINED" | "LINK" | "BLANK", string>>;
    const Sizes: Readonly<Record<"NONE" | "TINY" | "SMALL" | "MEDIUM" | "LARGE" | "MIN" | "ICON", string>>;
}
export function LinkButton(props: ButtonProps & { href: string }): ReactNode;
export function TextButton(props: Omit<ButtonProps, "variant"> & { variant?: "primary" | "secondary" | "danger" | "link" }): ReactNode;
