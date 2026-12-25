/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { Message } from "@vencord/discord-types";

/**
 * Draws a message again, for example after your plugin has something new to show below it.
 * @param fields what is different about the message, only on this computer
 */
export function updateMessage(channelId: string, messageId: string, fields?: Partial<Message> & Record<string, any>): void;
