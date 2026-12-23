import type { Channel, Guild, Message, User } from "@vencord/discord-types";
import type { ReactElement } from "react";

/**
 * Adds items to a right-click menu, or takes Discord's out of `children`. Items are `<Menu.MenuItem>`
 * from @webpack/common.
 */
export type NavContextMenuPatchCallback<Props = any> = (children: (ReactElement | null | undefined | any)[], props: Props, ...args: any[]) => void;

/** The menus Cinder can add to, and what a patch gets. Any other name can be written, and is never asked for. */
export interface NavContextMenus {
    /** `message.deleted` and `message.editHistory` are MessageLogger's. */
    "message"?: NavContextMenuPatchCallback<{ message: Message; channel: Channel }>;
    "message-actions"?: NavContextMenuPatchCallback<{ message: Message; channel: Channel }>;
    "search-result"?: NavContextMenuPatchCallback<{ message: Message; channel: Channel }>;
    "user-context"?: NavContextMenuPatchCallback<{ user: User; guildId?: string; channel?: Channel }>;
    "user-profile-actions"?: NavContextMenuPatchCallback<{ user: User; guildId?: string }>;
    "channel-context"?: NavContextMenuPatchCallback<{ channel: Channel; guild?: Guild }>;
    "thread-context"?: NavContextMenuPatchCallback<{ channel: Channel; guild?: Guild }>;
    "gdm-context"?: NavContextMenuPatchCallback<{ channel: Channel }>;
    "guild-context"?: NavContextMenuPatchCallback<{ guild: Guild }>;
    /** A role: `id` is the role's id. */
    "dev-context"?: NavContextMenuPatchCallback<{ id: string }>;
    "stream-context"?: NavContextMenuPatchCallback;
    /** An emoji or sticker: there is no element, only these fields of one. */
    "expression-picker"?: NavContextMenuPatchCallback<{ target: { dataset: { type: string; id: string; name: string; animated: any }; firstChild: { src: string } } }>;
    [navId: string]: NavContextMenuPatchCallback | undefined;
}

/** In start(): the patch belongs to the plugin that starts. `contextMenus` in definePlugin does it for you. */
export function addContextMenuPatch<Id extends string>(navId: Id | readonly Id[], patch: NonNullable<NavContextMenus[Id]>): void;
export function removeContextMenuPatch(navId: string | readonly string[], patch: NavContextMenuPatchCallback): void;
/** @deprecated Does nothing: name the menus. */
export function addGlobalContextMenuPatch(patch: (navId: string, children: any[], ...args: any[]) => void): void;
/** @deprecated Does nothing. */
export function removeGlobalContextMenuPatch(patch: (navId: string, children: any[], ...args: any[]) => void): void;
/** The group that has the item with this id, to put another beside it; null without one. Server menus and others start empty. */
export function findGroupChildrenByChildId(id: string | readonly string[], children: any[], matchSubstring?: boolean): any[] | null;
/** Whether plugins can add to a server's menu here (Cinder only). */
export function hasServerMenus(): boolean;
