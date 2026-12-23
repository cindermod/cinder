import type { Channel, Guild, User } from "@vencord/discord-types";
import type { ReactNode } from "react";

export const Theme: { readonly Dark: 1; readonly Light: 2 };
export function getTheme(): 1 | 2;
export function getCurrentChannel(): Channel | undefined;
export function getCurrentGuild(): Guild | undefined;
/** "name", or "name#1234" for an account that still has a number. */
export function getUniqueUsername(user: Pick<User, "username" | "discriminator">): string;
export function getGuildAcronym(guild: Pick<Guild, "name">): string;
export function hasGuildFeature(guild: Guild | null | undefined, feature: string): boolean;
/** @deprecated Cinder doesn't have Discord's texts: gives the key back. */
export function getIntlMessage(key: string, values?: Record<string, any>): string;
/** Copies, and says so in a toast. */
export function copyWithToast(text: string, toastMessage?: string): Promise<void>;
export function openPrivateChannel(userId: string): void;
export function openUserProfile(userId: string): Promise<any>;
export function openInviteModal(code: string): Promise<any>;
/** Adds the text at the end of the message box. */
export function insertTextIntoChatInputBox(text: string): void;
/** @deprecated Gives undefined: Cinder can't ask for a profile. */
export function fetchUserProfile(userId: string, options?: any): Promise<undefined>;
export interface ConfirmOptions {
    title: ReactNode;
    subtitle?: ReactNode;
    confirmText: string;
    cancelText?: string;
    /** "critical" for what can't be undone. */
    variant?: "critical" | "primary" | (string & {});
    onConfirm?(...args: any[]): unknown;
    onCancel?(): unknown;
    onCloseCallback?(): unknown;
}
/** Asks in a window. false when it was closed or refused. */
export function confirmAction(options: ConfirmOptions): Promise<boolean>;
export interface ModalImage { url: string; original?: string; width?: number; height?: number; [field: string]: any; }
/** The picture in a window. Gives the window's key. */
export function openImageModal(image: string | ModalImage): string | undefined;
export interface MessageData {
    content?: string;
    tts?: boolean;
    messageReference?: { guild_id?: string; channel_id: string; message_id: string; [field: string]: any };
    allowedMentions?: { parse?: string[]; replied_user?: boolean; [field: string]: any };
    [field: string]: any;
}
/** Sends a message. extra goes into the request's body. Gives the message as Discord sends it. */
export function sendMessage(channelId: string, data: MessageData, waitForChannelReady?: boolean, extra?: Record<string, any>): Promise<any>;
