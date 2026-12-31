/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { Channel, Message } from "@vencord/discord-types";
import type { IconComponent } from "@utils/types";
import type { ComponentType, ReactNode } from "react";

/** One button in the bar over a message. */
export interface MessagePopoverButtonItem {
    key?: string;
    /** What stands above the button when the mouse is over it. */
    label: string;
    icon: IconComponent;
    /** The message the button is for. Cinder fills it in. */
    message?: Message;
    /** The channel of that message. Cinder fills it in. */
    channel?: Channel;
    onClick?(event: MouseEvent): void;
    /** A right-click. */
    onContextMenu?(event: MouseEvent): void;
}
/** Says which button a message gets. Give back `null` for no button. */
export type MessagePopoverButtonFactory = (message: Message) => MessagePopoverButtonItem | null;
/** A button in the bar over a message, as `messagePopoverButton` of a plugin. */
export interface MessagePopoverButtonData {
    /** Says which button a message gets. */
    render: MessagePopoverButtonFactory;
    /** The icon for the list of buttons in the settings. */
    icon: IconComponent;
}

/** The buttons that there are, by their ids. Use `addMessagePopoverButton` to add one. */
export const MessagePopoverButtonMap: Map<string, MessagePopoverButtonData>;

/** Adds a button to the bar over messages. A plugin that always has one uses `messagePopoverButton` instead. */
export function addMessagePopoverButton(id: string, render: MessagePopoverButtonFactory, icon: IconComponent): void;
/** Takes a button away again. */
export function removeMessagePopoverButton(id: string): void;
/** Whether Cinder can draw these buttons here. If not, offer the same in the message's menu. */
export function messagePopoverWorks(): boolean;
/** Used by Cinder itself. */
export function _buildPopoverElements(Component: ComponentType<any>, message: Message): ReactNode[];
