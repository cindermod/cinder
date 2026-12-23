import type { Message } from "@vencord/discord-types";

/** Draws a message again, with these fields changed on this computer only. */
export function updateMessage(channelId: string, messageId: string, fields?: Partial<Message>): void;
