/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { Channel } from "@vencord/discord-types";
import type { IconComponent } from "@utils/types";
import type { ReactNode } from "react";

/** Draws a button, with `<ChannelToolbarButton>`. Give back `null` for no button. */
export type HeaderBarButtonFactory = (props: {
    /** The open channel. */
    channel: Channel;
}) => ReactNode;
/** A button at the top of a channel, as `headerBarButton` of a plugin. */
export interface HeaderBarButtonData {
    /** Draws the button. */
    render: HeaderBarButtonFactory;
    /** The icon for the list of buttons in the settings. */
    icon: IconComponent;
    /** Buttons with a higher number stand further left. 0 if you leave it out. */
    priority?: number;
}

/** The buttons that there are, by their ids. Use `addChannelToolbarButton` to add one. */
export const ChannelToolbarButtonMap: Map<string, HeaderBarButtonData>;

/** Adds a button at the top of the channel. A plugin that always has one uses `headerBarButton` instead. */
export function addChannelToolbarButton(id: string, render: HeaderBarButtonFactory, priority?: number): void;
/** Takes a button away again. */
export function removeChannelToolbarButton(id: string): void;
/** Whether Cinder can draw these buttons here. If not, use `chatBarButton` or a menu. */
export function channelToolbarWorks(): boolean;

export interface ChannelToolbarButtonProps {
    icon: IconComponent;
    /** What stands under the button when the mouse is over it. */
    tooltip: string;
    /** `true` draws it as switched on. */
    selected?: boolean;
    onClick?(event: MouseEvent): void;
    /** A right-click. */
    onContextMenu?(event: MouseEvent): void;
}
/**
 * The button itself, for `render`.
 * @example <ChannelToolbarButton tooltip="Say hello" icon={MyIcon} onClick={() => showToast("Hello!")} />
 */
export function ChannelToolbarButton(props: ChannelToolbarButtonProps): ReactNode;
export interface HeaderBarButtonProps extends Omit<ChannelToolbarButtonProps, "tooltip"> {
    /** `null` for none. */
    tooltip: ReactNode;
    /** In pixels, 18 if you leave it out. */
    iconSize?: number;
    position?: "top" | "bottom" | "left" | "right";
    "aria-label"?: string;
}
/** From Equicord, where it stands in the title bar. Here it is at the top of the channel too. */
export function HeaderBarButton(props: HeaderBarButtonProps): ReactNode;
