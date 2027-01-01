import type { HTMLProps, ReactElement, ReactNode } from "react";

/** The looks of a button. */
export type ButtonVariant = "primary" | "secondary" | "dangerPrimary" | "dangerSecondary" | "overlayPrimary" | "positive" | "link" | "none";
/** The looks that Discord's older button had, in `color`. */
export type ButtonColor = "brand" | "red" | "green" | "grey" | "primaryLegacy" | "transparent" | "link" | "overlayPrimary";
export type ButtonSize = "min" | "xs" | "small" | "medium" | "large" | "iconOnly";

export interface ButtonProps extends HTMLProps {
    /** `"primary"` if you leave it out. */
    variant?: ButtonVariant;
    /** The older way to choose a look: `Button.Colors.RED`. */
    color?: ButtonColor | (string & {});
    look?: string;
    /** `"medium"` if you leave it out. */
    size?: ButtonSize;
    disabled?: boolean;
}
/**
 * A button that looks like Discord's.
 * @example
 * <Button variant="secondary" size="small" onClick={() => showToast("Hi")}>Say hi</Button>
 */
export function Button(props: ButtonProps): ReactElement;
export namespace Button {
    const Colors: { BRAND: "brand"; RED: "red"; GREEN: "green"; PRIMARY: "primaryLegacy"; TRANSPARENT: "transparent"; LINK: "link"; WHITE: "overlayPrimary"; };
    const Looks: { FILLED: "filled"; OUTLINED: "outlined"; LINK: "link"; BLANK: "blank"; };
    const Sizes: { NONE: "medium"; TINY: "min"; SMALL: "small"; MEDIUM: "medium"; LARGE: "large"; MIN: "min"; ICON: "iconOnly"; };
}
/** A button that looks like a link and opens `href`. */
export function LinkButton(props: ButtonProps & { href: string; }): ReactElement;
/** A small button without a background. */
export function TextButton(props: Omit<ButtonProps, "variant"> & { variant?: "primary" | "secondary" | "danger"; children?: ReactNode; }): ReactElement;
