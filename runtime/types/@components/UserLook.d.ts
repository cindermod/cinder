import type { DisplayNameStyles, User } from "@vencord/discord-types";
import type { CSSProperties, ReactElement, ReactNode } from "react";

/**
 * Somebody's round picture with its decoration, as Discord shows it. On Windows it moves in the sizes 16, 20, 24, 32, 40, 44,
 * 48, 56, 72, 80, 96, 120 and 152.
 * @example
 * <UserAvatar user={look.user} size={40} />
 */
export function UserAvatar(props: {
    user: User;
    /** 40 if you leave it out. */
    size?: number;
    /** `false` leaves the decoration out. */
    decoration?: boolean;
    /** Shown until the picture is there. Without it that is the first letter of the name. */
    fallback?: ReactNode;
}): ReactElement;
/**
 * Somebody's name in the colours, the font and the effect that they chose. Give it a `fontSize`.
 * @example
 * <StyledName user={look.user} style={{ fontSize: 16 }} />
 */
export function StyledName(props: {
    user: User;
    /** Another text than the name that Discord shows. */
    name?: string;
    style?: CSSProperties;
}): ReactElement;
/** The colours of a name as numbers, an empty list without any. */
export function nameColors(styles: DisplayNameStyles | null | undefined): number[];
