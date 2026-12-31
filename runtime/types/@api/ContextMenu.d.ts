/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { Channel, Guild, Message, User } from "@vencord/discord-types";
import type { ReactElement } from "react";

/** The entries of a menu. Add yours with `push`, or put them elsewhere with `splice`. */
export type MenuChildren = Array<ReactElement | null>;

/** What each menu tells your function. */
export interface ContextMenuProps {
    /** A right-click on a message. */
    "message": { message: Message; channel: Channel };
    /** The "..." of a message. */
    "message-actions": { message: Message; channel: Channel };
    /** A right-click on a message in the results of the search. */
    "search-result": { message: Message; channel: Channel };
    /** A right-click on a person. In a server you get its `guildId`, and `channel` is the channel on screen. Elsewhere `channel` is your private chat with them, if there is one. */
    "user-context": { user: User; guildId?: string; channel?: Channel };
    /** The "..." in a profile. */
    "user-profile-actions": { user: User; guildId?: string };
    /** A right-click on a channel of a server. */
    "channel-context": { channel: Channel; guild?: Guild };
    /** A right-click on a thread. */
    "thread-context": { channel: Channel; guild?: Guild };
    /** A right-click on a group. */
    "gdm-context": { channel: Channel; guild?: Guild };
    /** A right-click on a server. On Windows; `hasServerMenus()` says whether it is there. */
    "guild-context": { guild: Guild };
    /** A right-click on a role in a profile. It only knows the ID. */
    "dev-context": { id: string };
    /** A right-click on an emoji or a sticker in the picker. */
    "expression-picker": {
        target: {
            dataset: { type: string; id: string; name: string; animated: string };
            firstChild: { src: string };
        };
    };
}

/** A function that changes a menu before it opens. */
export type NavContextMenuPatchCallback = (children: MenuChildren, ...args: any[]) => void;
export type GlobalContextMenuPatchCallback = (navId: string, children: MenuChildren, ...args: any[]) => void;
/** A function for the menu with this name, which knows what the menu tells it. */
export type ContextMenuPatch<Id extends keyof ContextMenuProps> = (children: MenuChildren, props: ContextMenuProps[Id] & { navId: Id }) => void;
/** `contextMenus` of a plugin: a function for each menu, by the name of the menu. */
export type ContextMenuPatches = { [Id in keyof ContextMenuProps]?: ContextMenuPatch<Id> } & { [navId: string]: NavContextMenuPatchCallback };

/**
 * Changes a menu. Call it in `start`. A plugin that always changes the same menus uses `contextMenus` instead.
 * @param navId the name of the menu, or a list of names
 */
export function addContextMenuPatch<Id extends keyof ContextMenuProps>(navId: Id, patch: ContextMenuPatch<Id>): void;
export function addContextMenuPatch(navId: string | string[], patch: NavContextMenuPatchCallback): void;
/** Leaves a menu as it is again. It has to be the same function. */
export function removeContextMenuPatch(navId: string, patch: NavContextMenuPatchCallback): boolean;
export function removeContextMenuPatch(navId: string[], patch: NavContextMenuPatchCallback): boolean[];

/** @deprecated Does nothing in Cinder: name the menus and use `addContextMenuPatch`. */
export function addGlobalContextMenuPatch(patch: GlobalContextMenuPatchCallback): void;
/** @deprecated Does nothing in Cinder. */
export function removeGlobalContextMenuPatch(patch: GlobalContextMenuPatchCallback): boolean;

/** Only in Cinder. Whether the menus of servers can be changed here. Not on macOS yet. */
export function hasServerMenus(): boolean;

/**
 * Finds the part of a menu that has an entry with this id, to put yours next to it.
 * @example
 * const group = findGroupChildrenByChildId("copy-link", children) ?? children;
 * group.push(<Menu.MenuItem id="my-item" label="My item" action={press} />);
 * @param id the id of the entry, or several of which one is enough
 * @param matchSubstring `true`: a part of the id is enough
 */
export function findGroupChildrenByChildId(id: string | string[], children: MenuChildren, matchSubstring?: boolean): MenuChildren | null;
