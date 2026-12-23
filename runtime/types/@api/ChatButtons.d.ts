import type { Channel } from "@vencord/discord-types";
import type { HTMLAttributes, MouseEvent, ReactNode } from "react";

export interface ChatBarProps { channel: Channel; type: any; isEmpty?: boolean; disabled?: boolean; [field: string]: any; }
/** Draws the button: a `<ChatBarButton>`, or null for none. isMainChat is always true here. */
export type ChatBarButtonFactory = (props: ChatBarProps & { isMainChat: boolean; isAnyChat: boolean }) => ReactNode;
export interface ChatBarButtonData { icon?: ReactNode | ((props: any) => ReactNode); render: ChatBarButtonFactory; }

export function addChatBarButton(id: string, render: ChatBarButtonFactory, icon?: ChatBarButtonData["icon"]): void;
export function removeChatBarButton(id: string): void;
export interface ChatBarButtonProps {
    /** The icon. */
    children: ReactNode;
    tooltip: ReactNode;
    onClick?(event: MouseEvent): void;
    /** The right button. */
    onContextMenu?(event: MouseEvent): void;
    onAuxClick?(event: MouseEvent): void;
    buttonProps?: HTMLAttributes;
}
export function ChatBarButton(props: ChatBarButtonProps): ReactNode;
export const ChatBarButtonMap: Map<string, ChatBarButtonData>;
/** @internal */
export function _injectButtons(buttons: any[], props: any): void;
