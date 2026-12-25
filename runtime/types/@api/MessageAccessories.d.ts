/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { Channel, Message } from "@vencord/discord-types";
import type { ReactNode } from "react";

/** The message that is drawn. */
export interface MessageAccessoryProps {
    message: Message;
    channel: Channel;
    /** `true` if Discord shows messages close together. */
    compact: boolean;
    [name: string]: any;
}
/** Draws something below a message. Give back `null` for nothing. */
export type MessageAccessoryFactory = (props: MessageAccessoryProps) => ReactNode;
export interface MessageAccessory {
    render: MessageAccessoryFactory;
    position?: number;
}

/** The functions that there are, by their ids. */
export const accessories: Map<string, MessageAccessory>;
/**
 * Draws something below every message. A plugin that always does it uses `renderMessageAccessory` instead.
 * @param position where it stands among the others: 0 is the first, -1 the last but one
 * @param options only in Cinder: `top: true` draws it above the text
 */
export function addMessageAccessory(id: string, render: MessageAccessoryFactory, position?: number, options?: { top?: boolean }): void;
/** Ends it. */
export function removeMessageAccessory(id: string): void;
/** Used by Cinder itself. */
export function _modifyAccessories(elements: ReactNode[], props: MessageAccessoryProps): ReactNode[];
