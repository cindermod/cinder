import type { Channel, Message } from "@vencord/discord-types";
import type { ReactNode } from "react";

export interface MessageDecorationProps { message: Message; channel: Channel; compact: boolean; author: { nick: string; [field: string]: any }; [field: string]: any; }
export type MessageDecorationFactory = (props: MessageDecorationProps) => ReactNode;
/** Text or an icon after the time of a message. `renderMessageDecoration` in definePlugin does it for you. */
export function addMessageDecoration(id: string, render: MessageDecorationFactory): void;
export function removeMessageDecoration(id: string): void;
export const decorationsFactories: Map<string, MessageDecorationFactory>;
