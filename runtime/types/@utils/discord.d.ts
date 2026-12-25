import type { Channel, Guild, Message, MessageJSON, UserJSON } from "@vencord/discord-types";
import type { ReactNode } from "react";

export const Theme: { Dark: 1; Light: 2; };
/** Always `Theme.Dark`: Cinder doesn't know which theme Discord has. */
export function getTheme(): 1 | 2;
/** The channel that is open. */
export function getCurrentChannel(): Channel | undefined;
/** The server that is open; `undefined` among your DMs. */
export function getCurrentGuild(): Guild | undefined;
/** The username, with `#1234` behind it for a bot. */
export function getUniqueUsername(user: Pick<UserJSON, "username" | "discriminator">): string;
/** The letters that Discord shows for a server without a picture. */
export function getGuildAcronym(guild: Pick<Guild, "name">): string;
/** Did Discord switch this on for the server? For example `"COMMUNITY"`. */
export function hasGuildFeature(guild: Pick<Guild, "features"> | null | undefined, feature: string): boolean;
/** @deprecated Not on Cinder: gives back the name you asked for. Write the text yourself. */
export function getIntlMessage(key: string, values?: Record<string, unknown>): string;
/** Puts a text on the clipboard and says so. */
export function copyWithToast(text: string, toastMessage?: string): Promise<void>;
/** Opens somebody's profile, from where you can write to them. */
export function openPrivateChannel(userId: string): void;
/** Opens somebody's profile, in Discord where that is possible, else in the browser. */
export function openUserProfile(userId: string): Promise<void>;
/** Opens an invite in the browser. */
export function openInviteModal(code: string): Promise<void>;
/** Adds a text at the end of the message box. Where that isn't possible it goes to the clipboard. */
export function insertTextIntoChatInputBox(text: string): void;
/** @deprecated Not on Cinder: always `undefined`. */
export function fetchUserProfile(...args: unknown[]): Promise<undefined>;

/** What `confirmAction()` asks. */
export interface ConfirmActionOptions {
    title: ReactNode;
    subtitle?: ReactNode;
    confirmText: string;
    cancelText?: string;
    /** `"critical"` (red) if you leave it out. */
    variant?: "critical" | "primary" | "secondary" | (string & {});
    onConfirm?(...args: any[]): unknown;
    onCancel?(): unknown;
    onCloseCallback?(): unknown;
}
/**
 * Asks in a window and waits for the answer. Where Cinder can't open a window the answer is no.
 * @example
 * if (await confirmAction({ title: "Delete it?", confirmText: "Delete" })) remove();
 */
export function confirmAction(options: ConfirmActionOptions): Promise<boolean>;

/** A picture for `openImageModal()`. */
export interface ImageItem {
    url: string;
    /** What "Open in Browser" opens. */
    original?: string;
    width?: number | null;
    height?: number | null;
    [name: string]: unknown;
}
/** Shows a picture large. Gives the window's key for `closeModal()`. */
export function openImageModal(item: string | ImageItem): string | undefined;

/** A message to send. */
export interface MessageToSend {
    content?: string;
    tts?: boolean;
    messageReference?: { channel_id?: string; message_id: string; guild_id?: string; } | null;
    allowedMentions?: { parse?: string[]; users?: string[]; roles?: string[]; replied_user?: boolean; };
    [field: string]: unknown;
}
/**
 * Sends a message in your name. Only do that when the person asked for it.
 * @example
 * await sendMessage(channelId, { content: "Hi" });
 */
export function sendMessage(channelId: string, data?: MessageToSend, waitForChannelReady?: boolean, extra?: Record<string, any>): Promise<MessageJSON>;
