/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { Channel } from "@vencord/discord-types";
import type { IconComponent } from "@utils/types";
import type { ReactNode } from "react";

/** What the function for a button gets. */
export interface ChatBarProps {
    channel: Channel;
    /** `true` if nobody can write here. */
    disabled: boolean;
    /** `true` while the message box is empty. */
    isEmpty: boolean;
    /** Which message box it is. */
    type: { analyticsName: string; [name: string]: any };
}
/** Draws a button. Give back `null` for no button. */
export type ChatBarButtonFactory = (props: ChatBarProps & {
    /** `true` for the message box of the open channel. */
    isMainChat: boolean;
    /** `true` for that one and for the one of a chat at the side. */
    isAnyChat: boolean;
}) => ReactNode;
/** A button next to the message box, as `chatBarButton` of a plugin. */
export interface ChatBarButtonData {
    /** Draws the button, with `<ChatBarButton>`. */
    render: ChatBarButtonFactory;
    /** The icon for the list of buttons in the settings. */
    icon: IconComponent;
}

/** The buttons that there are, by their ids. Use `addChatBarButton` to add one. */
export const ChatBarButtonMap: Map<string, ChatBarButtonData>;

/** Adds a button next to the message box. A plugin that always has one uses `chatBarButton` instead. */
export function addChatBarButton(id: string, render: ChatBarButtonFactory, icon: IconComponent): void;
/** Takes a button away again. */
export function removeChatBarButton(id: string): void;

export interface ChatBarButtonProps {
    /** The icon. */
    children?: ReactNode;
    /** What stands above the button when the mouse is over it. */
    tooltip: string;
    onClick?(event: MouseEvent): void;
    /** A right-click. */
    onContextMenu?(event: MouseEvent): void;
    /** A click with the middle button. */
    onAuxClick?(event: MouseEvent): void;
    buttonProps?: Record<string, any>;
}
/**
 * The button itself, for `render`.
 * @example <ChatBarButton tooltip="Say hello" onClick={() => insertTextIntoChatInputBox("Hello!")}><MyIcon /></ChatBarButton>
 */
export function ChatBarButton(props: ChatBarButtonProps): ReactNode;
/** Used by Cinder itself. */
export function _injectButtons(buttons: ReactNode[], props: ChatBarProps): void;
