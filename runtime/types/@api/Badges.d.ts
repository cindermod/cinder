export const BadgePosition: { readonly START: 0; readonly END: 1 };
export type BadgePosition = 0 | 1;
export const BadgeRarity: { readonly COMMON: 1; readonly RARE: 2; readonly EPIC: 3; readonly MYTHIC: 5 };
export interface BadgeUserArgs { userId: string; guildId?: string; }
export interface ProfileBadge {
    description?: string;
    /** An image on cdn.discordapp.com. Phoenix can't show others. */
    iconSrc?: string;
    link?: string;
    position?: number;
    shouldShow?(who: BadgeUserArgs): boolean;
    getBadges?(who: BadgeUserArgs): ProfileBadge[];
    /** In "Your badges", the list that a click on one of your own badges opens. */
    name?: string;
    rarity?: number;
    largeIconSrc?: string;
    [field: string]: any;
}
/** Shows from the next time Discord loads the profile. */
export function addProfileBadge(badge: ProfileBadge): void;
export function removeProfileBadge(badge: ProfileBadge): boolean;
/** What Phoenix takes for an icon, or null for an image that it can't show. */
export function badgeIcon(src: string): string | null;
/** @internal */
export function _getBadges(who: BadgeUserArgs): any[];
