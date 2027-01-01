import type { ComponentType, HTMLProps, ReactElement, ReactNode } from "react";

export const NoticeVariants: readonly ["info", "warning", "danger", "positive"];
export type NoticeVariant = (typeof NoticeVariants)[number];
export interface NoticeProps extends HTMLProps {
    children?: ReactNode;
    /** `"info"` if you leave it out. */
    variant?: NoticeVariant;
    /** Your own icon instead of the usual one. */
    icon?: ComponentType<any>;
    /** Stands at the right, for example a button. */
    action?: ReactNode;
    /** `true` draws nothing. */
    hidden?: boolean;
}
/** From Equicord: a coloured box with an icon and a text. `Notice.Info`, `Notice.Warning`, `Notice.Danger` and `Notice.Positive` have their colour already. */
export const Notice: ((props: NoticeProps) => ReactElement) & Record<"Info" | "Warning" | "Danger" | "Positive", (props: Omit<NoticeProps, "variant">) => ReactElement>;
