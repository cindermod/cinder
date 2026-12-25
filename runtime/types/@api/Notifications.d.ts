/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/** A message from your plugin, in Discord or as a notification of the system. */
export interface NotificationData {
    title: string;
    body: string;
    /** Runs when somebody clicks it. */
    onClick?(): void;
    /** Runs when it goes away. */
    onClose?(): void;
    /** `true`: stays until somebody closes it. */
    permanent?: boolean;
    /** `true`: doesn't go into the list of old notifications. */
    noPersist?: boolean;
    /** The address of a small picture. */
    icon?: string;
    /** The address of a large picture. */
    image?: string;
    /** "#rrggbb" */
    color?: string;
    /** @deprecated Not in Cinder. Use `body`. */
    richBody?: any;
}

/**
 * Shows a notification. The person at this computer chooses where: in Discord or from the system.
 * @example showNotification({ title: "MyPlugin", body: "Alice is online." });
 */
export function showNotification(notification: NotificationData): Promise<any>;
/** Asks whether notifications are allowed. In Cinder they always are. */
export function requestPermission(): Promise<boolean>;
/** The old notifications, newest first. */
export function getNotificationLog(): any;
/** Used by Cinder itself. */
export function useLogs(): [any[], boolean];
