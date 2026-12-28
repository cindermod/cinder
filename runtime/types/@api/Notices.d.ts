/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/** The colours of a notice. */
export declare enum NoticeColors {
    DEFAULT = "default",
    NEUTRAL = "neutral",
    BRAND = "brand",
    WARNING = "warning",
    DANGER = "danger",
    INFO = "info",
    STREAMER_MODE = "streamer-mode",
    CUSTOM = "custom",
    SPOTIFY = "spotify",
    PLAYSTATION = "playstation",
    PREMIUM_TIER_0 = "premium-tier-0",
    PREMIUM_TIER_1 = "premium-tier-1",
    PREMIUM_TIER_2 = "premium-tier-2",
}
/** Used by Cinder itself. */
export const VENCORD_NOTICE_TYPE: string;

/** What the button of a notice tells your function. */
export interface NoticeCallbackArgs { event: any; dismiss(): void }
/** A bar at the top of Discord, with a sentence and a button. */
export interface NoticeData {
    /** The sentence. */
    message: string;
    /** The text on the button. Without it there is no button. */
    buttonText?: string;
    color?: NoticeColors | string;
    /** Runs when the button is pressed. `dismiss()` closes the bar. */
    callback?(args: NoticeCallbackArgs): void;
    /** Only in Cinder. Runs when the bar is closed. */
    onClosed?(...args: any[]): void;
    /** Only in Cinder. Runs when the bar shows. */
    onShown?(...args: any[]): void;
    /** Only in Cinder. For systems that show a small message instead of the bar. */
    onToast?(...args: any[]): void;
    /** Only in Cinder. */
    onNotificationClick?(...args: any[]): void;
    /** Only in Cinder. What the notification says that a click does. */
    notificationButton?: any;
    /** Only in Cinder. What the notification says instead of `message`. */
    notificationMessage?: string;
    /** Only in Cinder. */
    toast?: any;
    /** Only in Cinder. Also shown when another account signs in. */
    everyAccount?: boolean;
    /** Only in Cinder. Shown only to this account. */
    forAccount?: string;
    [name: string]: any;
}

/** The notices that wait for their turn. */
export const noticesQueue: any[];
/** The notice that shows now. */
export let currentNotice: any;
/** Closes a notice of yours. */
export function dismissNotice(notice?: any): void;
/** Closes the notice that shows now. */
export function popNotice(): Promise<void>;
/** Takes away every notice that your function says `true` to. */
export function removeNotices(matches: (notice: any) => boolean): void;
/** Only in Cinder. The account that is signed in now. */
export function noticeAccountNow(): string;
/** Used by Cinder itself. */
export function noticeAccount(id?: string): any;
/** Shows the next notice that waits. */
export function nextNotice(): void;
/**
 * Shows a bar at the top of Discord. One at a time: the next one waits.
 * @example showNotice("There is a new version.", "Open", () => { open("https://example.com"); popNotice(); });
 */
export function showNotice(message: string, buttonText?: string, onOkClick?: () => void): any;
export function showNotice(notice: NoticeData): any;
/** Used by Cinder itself. */
export function _renderNotice(...args: any[]): any;
