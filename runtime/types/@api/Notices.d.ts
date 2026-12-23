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
    /** Cinder only: the notice has come to the front. */
    onShown?(): void;
    [field: string]: any;
}
/** Discord's bar across the top. One at a time, the others wait. */
export function showNotice(notice: Notice): void;
export function showNotice(message: ReactNode, buttonText: string, onOkClick: NonNullable<Notice["callback"]>): void;
/** Takes the one that shows away. */
export function popNotice(): Promise<void>;
export function nextNotice(): void;
export function dismissNotice(notice?: Notice): void;
export const noticesQueue: Notice[];
export let currentNotice: Notice | undefined;
/** @internal */
export function _renderNotice(): null;
