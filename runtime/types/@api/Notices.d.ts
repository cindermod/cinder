import type { ReactNode } from "react";

export const NoticeColors: Readonly<Record<string, string>>;
export const VENCORD_NOTICE_TYPE: string;
export interface Notice {
    message: ReactNode;
    buttonText?: string;
    /** One of NoticeColors. */
    color?: string;
    /** The notice's button. `dismiss()` takes the notice away. */
    callback?(context: { dismiss(): void; [field: string]: any }): void;
    /** Cinder only: a click on the notification that stands in where there is no notice bar. */
    onNotificationClick?(): void;
    /** Cinder only: the notice was handed to Discord. Remember it as seen in onClosed and callback, not here. */
    onShown?(): void;
    /** Cinder only: the user closed it. */
    onClosed?(): void;
    /** Cinder only: a toast where there is no notice bar, instead of a notification. */
    toast?: boolean;
    /** Cinder only: it became a toast, which nobody can click or close. */
    onToast?(): void;
    /** Cinder only: what a click does, as that notification says it. Else buttonText. */
    notificationButton?: string;
    /** Cinder only: nothing about an account is in it, so it stays for the next one that signs in. */
    everyAccount?: boolean;
    /** Cinder only: what noticeAccountNow() gave. With another account by now, it isn't shown. */
    forAccount?: string;
    [field: string]: any;
}
/** Discord's bar across the top. One at a time, the others wait. */
export function showNotice(notice: Notice): void;
export function showNotice(message: ReactNode, buttonText: string, onOkClick: NonNullable<Notice["callback"]>): void;
/** Takes the one that shows away. */
export function popNotice(): Promise<void>;
export function nextNotice(): void;
export function dismissNotice(notice?: Notice): void;
/** Cinder only: takes back the ones that match, also those that still wait. */
export function removeNotices(match: (notice: Notice) => unknown): void;
/** Cinder only: the account a notice is for, asked before you wait for something. For `forAccount`. */
export const noticeAccountNow: () => string;
/** @internal */
export function noticeAccount(id: string | null): void;
export const noticesQueue: Notice[];
export let currentNotice: Notice | undefined;
/** @internal */
export function _renderNotice(): null;
