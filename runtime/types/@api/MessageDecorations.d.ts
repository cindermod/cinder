/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { Channel, Message } from "@vencord/discord-types";
import type { ReactNode } from "react";

/** The message that is drawn. */
export interface MessageDecorationProps {
    message: Message;
    channel: Channel;
    compact: boolean;
    author: {
        /** The name as people see it here. */
        nick: string;
        [name: string]: any;
    };
    decorations: any;
    [name: string]: any;
}
/** Draws something small after the time of a message. Text and small icons work. Give back `null` for nothing. */
export type MessageDecorationFactory = (props: MessageDecorationProps) => ReactNode;

/** The functions that there are, by their ids. */
export const decorationsFactories: Map<string, MessageDecorationFactory>;
/** Draws something small after the time of every message. A plugin that always does it uses `renderMessageDecoration` instead. */
export function addMessageDecoration(id: string, decoration: MessageDecorationFactory): void;
/** Ends it. */
export function removeMessageDecoration(id: string): void;
