import type { Channel, Message } from "@vencord/discord-types";
import type { ReactNode } from "react";

export interface MessageAccessoryProps { message: Message; channel: Channel; compact: boolean; }
export type MessageAccessoryFactory = (props: MessageAccessoryProps) => ReactNode;
/** Elements under a message, for the newest ones of the open channel. top (Cinder only): above its text. */
export function addMessageAccessory(id: string, render: MessageAccessoryFactory, position?: number, options?: { top?: boolean }): void;
export function removeMessageAccessory(id: string): void;
export const accessories: Map<string, { render: MessageAccessoryFactory; position?: number; top: boolean }>;
/** @internal */
export function _modifyAccessories(elements: ReactNode[], props: MessageAccessoryProps): ReactNode[];
