import type { ReactNode } from "react";

export interface NotificationData {
    title: string;
    body: string;
    icon?: string;
    image?: string;
    color?: string;
    /** Stays a system notification: a toast can't be clicked. */
    onClick?(): void;
    /** After an in-app one has gone. */
    onClose?(): void;
    /** A system notification also when the user's setting says in-app. */
    permanent?: boolean;
    /** Not in the notification log. */
    noPersist?: boolean;
    /** @deprecated Not drawn: use body. */
    richBody?: ReactNode;
}
/** A system notification or a toast, as the user's "Notification Style" setting says. */
export function showNotification(data: NotificationData): void;
export function requestPermission(): Promise<boolean>;
export interface LoggedNotification { title: string; body: string; timestamp: number; [field: string]: any; }
export function getNotificationLog(): LoggedNotification[];
export function useLogs(): [log: LoggedNotification[], pending: boolean];
