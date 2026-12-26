/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/** On which side of the badges yours stands. */
export declare enum BadgePosition { START = 0, END = 1 }
/** What Discord writes at a badge in the list of all badges. */
export declare enum BadgeRarity {
    /** Without a word. */
    COMMON = 1,
    RARE = 2,
    EPIC = 3,
    MYTHIC = 5,
}

/** Whose profile is open, and in which server. */
export interface BadgeUserArgs {
    userId: string;
    /** Not there in a profile outside of a server. */
    guildId?: string;
    [name: string]: any;
}

/** A badge on people's profiles. */
export interface ProfileBadge {
    id?: string;
    key?: string;
    /** The title in the list of all badges. */
    name?: string;
    /** The text that shows when the mouse is over the badge. */
    description?: string;
    /** The picture: an https address, or a "data:" text. */
    iconSrc?: string;
    /** The same as `iconSrc`, with its older name. */
    image?: string;
    /** A larger picture for the list of all badges. */
    largeIconSrc?: string;
    /** What a click opens. */
    link?: string;
    /** At the start or at the end of the row. */
    position?: BadgePosition;
    rarity?: BadgeRarity;
    directory?: any;
    /** Whether this person has the badge. Without it, everybody has it. */
    shouldShow?(who: BadgeUserArgs): boolean;
    /** Several badges, made for this person. */
    getBadges?(who: BadgeUserArgs): ProfileBadge[];
    /** @deprecated Not in Cinder: a badge is a picture. Use `iconSrc`. */
    component?: any;
    /** @deprecated Not in Cinder. Use `link`. */
    onClick?: any;
    /** @deprecated Not in Cinder. */
    onContextMenu?: any;
    /** @deprecated Not in Cinder. */
    props?: any;
}

/**
 * Adds a badge to profiles.
 * @example
 * const badge = { description: "Made this plugin", iconSrc: "https://example.com/badge.png", shouldShow: ({ userId }) => userId === "100000000000000001" };
 * // in start(): addProfileBadge(badge);   in stop(): removeProfileBadge(badge);
 */
export function addProfileBadge(badge: ProfileBadge): void;
/** Takes a badge away again. It has to be the same object. */
export function removeProfileBadge(badge: ProfileBadge): boolean;
/** An address for the picture of a badge, or `null` if Cinder can't use it. */
export function badgeIcon(src: any): string | null;
/** Used by Cinder itself. */
export function _getBadges(who: BadgeUserArgs): ProfileBadge[];
