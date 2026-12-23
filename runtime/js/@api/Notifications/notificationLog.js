/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/api/Notifications/notificationLog.tsx. The log is a tab of Cinder's settings page.
export { useLogs } from "@api/Notifications";
import { noFunction } from "cinder/missing";
export const openNotificationLogModal = noFunction("openNotificationLogModal", undefined, "see the Notification Log in Cinder's settings");
